import { effectiveOllamaModelSource, type OllamaModelSourceChoice } from '../domain/ollamaModelSource'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { urlHost } from '../domain/loopbackUrl'
import {
  onDeviceModelCatalog,
  onDeviceModelRows,
  ollamaModelKey,
  type DeviceMemory,
  type OnDeviceModelRow,
  type OnDevicePlatform,
} from '../domain/onDeviceModels'
import type { ModelConfig } from '../domain/types'
import { normalizedOllamaBaseUrl, type OllamaModelInventory } from '../services/ai'
import { llmEngine, engineRegistryVersion, speechEngine, subscribeEngineRegistry } from '../services/engines/engineRegistry'
import { allowAppleSpeechModelDownload } from '../services/engines/speechEngines'
import type { EngineAvailability, EnginePrepareProgress } from '../services/engines/engineTypes'
import { deleteOllamaModel, pullOllamaModel } from '../services/ollamaModelManager'
import { readDeviceMemory } from './deviceMemory'
import { errorMessage, isAbortError } from '../domain/errors'
import { reportUiPromiseFailure } from './appNoticeStore'
import { deviceStorage, deviceStorageKeys } from '../services/deviceStore'

export type UseOnDeviceModelsInput = {
  platform: OnDevicePlatform
  ollamaBaseUrl: string
  ollamaInventory: OllamaModelInventory | null
  onRefreshOllama: () => void
  mlxModels?: Array<{ id: string; state: string }>
  selectedModel: Pick<ModelConfig, 'provider' | 'model'> & { baseUrl?: string }
  embeddingModel: string
  /** The download-source choice; sizes and fit follow each tag's route. */
  ollamaModelSource?: OllamaModelSourceChoice
}

function isAbort(error: unknown) {
  return isAbortError(error)
}

function systemEngine(engineId: string, kind: string) {
  return kind === 'speech' ? speechEngine(engineId) : llmEngine(engineId)
}

/** The digests Keep was chosen for, kept on this device so a relaunch does not flag the same build again. */
function readKeptOllamaDigests(): Record<string, string> {
  try {
    const parsed = JSON.parse(deviceStorage()?.getItem(deviceStorageKeys.keptOllamaDigests.name) ?? '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    // best-effort: a stored map that does not parse starts empty, so the row flags again
    return {}
  }
}

/**
 * State + actions behind Settings → On-device models: device memory, Ollama
 * pulls with progress, OS-managed availability from registered engines, and
 * the rows from onDeviceModelRows. MLX download/delete stay with the existing
 * useMlxModels callbacks (the caller passes its states in).
 */
export function useOnDeviceModels(input: UseOnDeviceModelsInput) {
  const { platform, ollamaBaseUrl, onRefreshOllama } = input
  const catalog = onDeviceModelCatalog()
  const [memory, setMemory] = useState<DeviceMemory>({ platform })
  const [pulling, setPulling] = useState<Record<string, number | null>>({})
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [kept, setKept] = useState<Record<string, string>>(readKeptOllamaDigests)
  const [system, setSystem] = useState<Record<string, EngineAvailability>>({})
  const registryVersion = useSyncExternalStore(subscribeEngineRegistry, engineRegistryVersion)
  const [message, setMessage] = useState('')
  const controllers = useRef(new Map<string, AbortController>())

  useEffect(() => {
    let disposed = false
    const pending = readDeviceMemory(platform)
    void (async () => {
      let value: Awaited<typeof pending>
      try {
        value = await pending
      } catch (error) {
        // SE7: the rows keep the platform-only estimate and say why the memory is unknown.
        if (!disposed) setMessage(`Couldn't read this device's memory: ${errorMessage(error)}`)
        return
      }
      if (!disposed) setMemory(value)
    })()
    return () => { disposed = true }
  }, [platform])

  const refreshSystem = useCallback(async () => {
    const next: Record<string, EngineAvailability> = {}
    await Promise.all(catalog
      .filter((entry) => entry.runtime === 'system' && entry.platforms.includes(platform))
      .map(async (entry) => {
        const engine = systemEngine(entry.engine, entry.kind)
        if (!engine) return
        try {
          next[entry.id] = await engine.availability()
        } catch (error) {
          next[entry.id] = { state: 'unavailable', reason: errorMessage(error) }
        }
      }))
    setSystem(next)
  }, [catalog, platform])

  useEffect(() => {
    void refreshSystem()
  }, [refreshSystem, registryVersion])

  useEffect(() => () => {
    for (const controller of controllers.current.values()) controller.abort()
  }, [])

  const target = urlHost(ollamaBaseUrl)
  const inventoryMatchesHost = Boolean(input.ollamaInventory)
    && normalizedOllamaBaseUrl(input.ollamaInventory?.baseUrl) === normalizedOllamaBaseUrl(ollamaBaseUrl)
  const rows: OnDeviceModelRow[] = useMemo(() => onDeviceModelRows({
    catalog,
    memory,
    ollama: {
      local: target.loopback,
      baseUrl: ollamaBaseUrl,
      installedDigests: inventoryMatchesHost ? Object.fromEntries((input.ollamaInventory?.installed ?? []).flatMap((model) => (model.digest ? [[ollamaModelKey(model.model || model.name), model.digest]] : []))) : {},
      keptDigests: kept,
      installed: inventoryMatchesHost ? (input.ollamaInventory?.installed ?? []).map((model) => model.model || model.name) : [],
      loaded: inventoryMatchesHost ? (input.ollamaInventory?.loaded ?? []).map((model) => model.model || model.name) : [],
      ...(inventoryMatchesHost || !input.ollamaInventory ? {} : { checkedBaseUrl: normalizedOllamaBaseUrl(input.ollamaInventory.baseUrl) }),
      pulling,
      failed,
    },
    mlx: input.mlxModels,
    system,
    selected: input.selectedModel,
    embeddingModel: input.embeddingModel,
    ...(input.ollamaModelSource ? { ollamaRoute: (tag: string) => effectiveOllamaModelSource(input.ollamaModelSource!, tag) } : {}),
  }), [catalog, input.ollamaModelSource, memory, target.loopback, ollamaBaseUrl, inventoryMatchesHost, input.ollamaInventory, pulling, failed, kept, input.mlxModels, system, input.selectedModel, input.embeddingModel])

  const downloadOllama = useCallback(async (row: OnDeviceModelRow) => {
    const key = ollamaModelKey(row.entry.id)
    const controller = new AbortController()
    controllers.current.set(key, controller)
    setFailed(({ [key]: _dropped, ...rest }) => rest)
    setPulling((current) => ({ ...current, [key]: null }))
    try {
      await pullOllamaModel(row.entry.id, ollamaBaseUrl, {
        signal: controller.signal,
        onProgress: (progress: EnginePrepareProgress) => setPulling((current) => (key in current ? { ...current, [key]: progress.fraction } : current)),
      })
    } catch (error) {
      if (!isAbort(error)) setFailed((current) => ({ ...current, [key]: errorMessage(error) }))
    } finally {
      controllers.current.delete(key)
      setPulling(({ [key]: _done, ...rest }) => rest)
      onRefreshOllama()
    }
  }, [ollamaBaseUrl, onRefreshOllama])

  /** Keep: stop flagging the installed build of this tag (until its digest changes again). */
  const keepOllamaBuild = useCallback((row: OnDeviceModelRow) => {
    const key = ollamaModelKey(row.entry.id)
    const digest = input.ollamaInventory?.installed.find((model) => ollamaModelKey(model.model || model.name) === key)?.digest
    if (!digest) return
    setKept((current) => {
      const next = { ...current, [key]: digest.startsWith('sha256:') ? digest : `sha256:${digest}` }
      deviceStorage()?.setItem(deviceStorageKeys.keptOllamaDigests.name, JSON.stringify(next))
      return next
    })
  }, [input.ollamaInventory])

  const cancelOllama = useCallback((row: OnDeviceModelRow) => {
    controllers.current.get(ollamaModelKey(row.entry.id))?.abort()
  }, [])

  const deleteOllama = useCallback(async (row: OnDeviceModelRow) => {
    try {
      await deleteOllamaModel(row.entry.id, ollamaBaseUrl)
      setMessage('')
    } catch (error) {
      setMessage(errorMessage(error))
    } finally {
      onRefreshOllama()
    }
  }, [ollamaBaseUrl, onRefreshOllama])

  /** Only call after the user consented to the OS download. */
  const downloadSystemAsset = useCallback(async (row: OnDeviceModelRow) => {
    const speech = row.entry.kind === 'speech' ? speechEngine(row.entry.engine) : undefined
    const llm = row.entry.kind === 'llm' ? llmEngine(row.entry.engine) : undefined
    if (!speech && !llm) return
    setSystem((current) => ({ ...current, [row.entry.id]: { ...current[row.entry.id], state: 'downloading' } }))
    try {
      if (speech) await speech.prepare({ consentToSystemDownload: true })
      else await llm!.prepare(row.entry.id, { consentToSystemDownload: true })
      setMessage('')
    } catch (error) {
      setMessage(errorMessage(error))
    } finally {
      await refreshSystem()
    }
  }, [refreshSystem])

  return { rows, memory, ollamaHost: target, message, downloadOllama, cancelOllama, deleteOllama, keepOllamaBuild, downloadSystemAsset }
}

/**
 * iOS Models section: catalog details (size, RAM, licence, recommended) for
 * the MLX rows SettingsPanel already renders. `mlxModels` null = not mobile.
 */
export function useMobileOnDeviceModelRows(
  mlxModels: Array<{ id: string; state: string }> | null,
  selectedModel: Pick<ModelConfig, 'provider' | 'model'> & { baseUrl?: string },
): Map<string, OnDeviceModelRow> {
  const active = mlxModels !== null
  const [memory, setMemory] = useState<DeviceMemory>({ platform: 'ios' })
  useEffect(() => {
    if (!active) return
    let disposed = false
    void (async () => {
      try {
        const value = await readDeviceMemory('ios')
        if (!disposed) setMemory(value)
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    return () => { disposed = true }
  }, [active])
  return useMemo(() => {
    if (!mlxModels) return new Map<string, OnDeviceModelRow>()
    const rows = onDeviceModelRows({ catalog: onDeviceModelCatalog(), memory, mlx: mlxModels, selected: selectedModel })
    return new Map(rows.map((row) => [row.entry.id, row]))
  }, [mlxModels, memory, selectedModel])
}

const appleSpeechModelId = 'apple-speechanalyzer'

/**
 * Apple's speech model on iPhone and iPad (Settings → Components).
 * Allow download is the only tap that calls `consentToSystemDownload`.
 * Null when that engine is not registered, so a build without it shows no row.
 */
export function useMobileAppleSpeechRow(): { row: OnDeviceModelRow; allowDownload: () => Promise<void>; message: string; busy: boolean } | null {
  const [availability, setAvailability] = useState<EngineAvailability | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const registryVersion = useSyncExternalStore(subscribeEngineRegistry, engineRegistryVersion)
  const [downloadVersion, setVersion] = useState(0)
  useEffect(() => {
    const engine = speechEngine(appleSpeechModelId)
    if (!engine) return
    let disposed = false
    void (async () => {
      try {
        const value = await engine.availability()
        if (!disposed) setAvailability(value)
      } catch (error: unknown) {
        if (!disposed) reportUiPromiseFailure(error)
      }
    })()
    return () => { disposed = true }
  }, [registryVersion, downloadVersion])
  const row = useMemo(() => {
    if (!availability) return null
    const [match] = onDeviceModelRows({
      catalog: onDeviceModelCatalog().filter((entry) => entry.id === appleSpeechModelId),
      memory: { platform: 'ios' },
      system: { [appleSpeechModelId]: availability },
    })
    return match ?? null
  }, [availability])
  const allowDownload = useCallback(async () => {
    setBusy(true)
    setMessage('')
    try {
      await allowAppleSpeechModelDownload()
    } catch {
      setMessage("Unable to download Apple's speech model.")
    } finally {
      setBusy(false)
      setVersion((current) => current + 1)
    }
  }, [])
  if (!row) return null
  return { row, allowDownload, message, busy }
}
