import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { defaultMobileMlxModelIdForDeviceClass } from '../app/defaultModelPolicy'
import { knownDeviceClass } from '../app/deviceClass'
import { readDeviceMemory } from '../app/deviceMemory'
import { platformRuntimePolicy } from '../app/platformPolicy'
import { mlxModelCatalog } from '../config/appConfig'
import { errorMessageOr } from '../domain/errors'
import { pairedOllamaDeviceId } from '../domain/pairedOllama'
import { mlxModelStateView } from '../domain/mlxModelState'
import { noteDeviceModelStates } from '../domain/deviceEditorModel'
import { noteDesktopMlxLmProbe, setMlxCatalogStatus, type MlxModelEntry } from '../domain/modelAvailability'
import { waitUntilOnline } from '../domain/networkReachability'
import type { ModelConfig } from '../domain/types'
import { poutineRuntimeLogger } from '../services/logger'

/** A native `notInstalled` event keeps the failure text. A list that says the
 *  model is installed, or an event with no failure for a downloaded state, clears it. */
export function applyMlxModelStateEvent(
  model: MlxModelEntry,
  event: { state: string; errorMessage?: string },
): MlxModelEntry {
  const incoming = event.errorMessage?.trim()
  if (event.state === 'downloading' || event.state === 'loading') {
    return { ...model, state: event.state, statusDetail: undefined }
  }
  if (event.state === 'notInstalled') {
    const detail = incoming || model.statusDetail
    return detail ? { ...model, state: event.state, statusDetail: detail } : { ...model, state: event.state, statusDetail: undefined }
  }
  if (incoming) return { ...model, state: event.state, statusDetail: incoming }
  if (mlxModelStateView(event.state).downloaded) return { ...model, state: event.state, statusDetail: undefined }
  return { ...model, state: event.state }
}

/**
 * Mobile MLX plugin calls require both the mobile MLX runtime policy and the
 * host's local-inference capability (absent on the Android read-mostly MVP).
 */
function mobileMlxRuntimeActive(): boolean {
  const policy = platformRuntimePolicy()
  return policy.shouldUseMobileMlxRuntime && policy.capabilities.localInference
}

export interface UseMlxModelsDeps {
  selectedModel: ModelConfig
  setSelectedModel: Dispatch<SetStateAction<ModelConfig>>
  selectedModelChangedBeforeSettingsLoadRef: MutableRefObject<boolean>
}

function catalogMlxEntries(state: string, ready: ReadonlySet<string> = new Set()): MlxModelEntry[] {
  return mlxModelCatalog.map((model) => ready.has(model.id)
    ? { id: model.id, displayName: model.displayName, state: 'installed', runtimeReady: true }
    : { id: model.id, displayName: model.displayName, state })
}

/**
 * Initial on-device selection once the native list loads. A current MLX
 * selection the device knows about is kept (it is the saved choice, or the
 * device default the settings boot resolved); otherwise prefer a model that is
 * ready, then THIS device's default, then the first catalog entry — so the
 * user sees MLX guidance ("download in Settings") rather than Ollama errors.
 */
function initialMobileMlxSelection(current: ModelConfig, mlxList: MlxModelEntry[], deviceDefaultId: string): ModelConfig {
  if (current.provider === 'ollama' && pairedOllamaDeviceId(current.baseUrl)) return current
  if (current.provider === 'mlx' && mlxList.some((m) => m.id === current.model)) return current
  const ready = mlxList.find((m) => mlxModelStateView(m.state).state === 'loaded') ?? mlxList.find((m) => mlxModelStateView(m.state).state === 'installed')
  const pick = ready ?? mlxList.find((m) => m.id === deviceDefaultId) ?? mlxList[0]
  return pick ? { provider: 'mlx', model: pick.id } : current
}

async function currentDeviceDefaultMlxId(): Promise<string> {
  const availableBytes = (await readDeviceMemory('ios')).availableBytes ?? null
  return defaultMobileMlxModelIdForDeviceClass(await knownDeviceClass(), availableBytes)
}

export function useMlxModels({ selectedModel, setSelectedModel, selectedModelChangedBeforeSettingsLoadRef }: UseMlxModelsDeps) {
  const initialMlxModels = platformRuntimePolicy().shouldUseMobileMlxRuntime ? [] : catalogMlxEntries('notInstalled')
  const [mlxModels, setMlxModels] = useState<MlxModelEntry[]>(() => initialMlxModels)
  const mlxModelsRef = useRef<MlxModelEntry[]>(initialMlxModels)
  const previousSelectedMobileMlxModelRef = useRef<string | null>(null)

  function setTrackedMlxModels(models: MlxModelEntry[]) {
    mlxModelsRef.current = models
    noteDeviceModelStates(models)
    setMlxModels(models)
  }

  // The first download may become the selection only while it is already selected,
  // or the selection is still this device's unset MLX default. A chosen Ollama model stays.
  async function selectDownloadedModelIfFirst(modelId: string, hadDownloadedBefore: boolean) {
    if (hadDownloadedBefore) return
    const deviceDefaultId = await currentDeviceDefaultMlxId()
    setSelectedModel((current) => {
      if (current.provider !== 'mlx') return current
      if (current.model === modelId) return current
      if (current.model === deviceDefaultId) return { provider: 'mlx', model: modelId }
      return current
    })
  }

  // iOS: load available MLX models from the native plugin and set the initial selectedModel.
  useEffect(() => {
    if (!platformRuntimePolicy().shouldUseMobileMlxRuntime) return
    if (!mobileMlxRuntimeActive()) {
      setMlxCatalogStatus('unavailable')
      return
    }
    let disposed = false
    setMlxCatalogStatus('loading')
    async function loadMlxModels() {
      try {
        const { PoutineMLX } = await import('../platform/capacitorPlatformApi')
        const { models: mlxList } = await PoutineMLX.listModels()
        if (disposed) return
        setMlxCatalogStatus(mlxList.length === 0 ? 'unavailable' : 'ready')
        setTrackedMlxModels(mlxList)
        if (!selectedModelChangedBeforeSettingsLoadRef.current) {
          // The fallback default is per device class, so wait until it is authoritative.
          const availableBytes = (await readDeviceMemory('ios')).availableBytes ?? null
          const deviceDefaultId = defaultMobileMlxModelIdForDeviceClass(await knownDeviceClass(), availableBytes)
          if (disposed || selectedModelChangedBeforeSettingsLoadRef.current) return
          setSelectedModel((current) => initialMobileMlxSelection(current, mlxList, deviceDefaultId))
        }
      } catch (error) {
        if (!disposed) setMlxCatalogStatus('unavailable')
        poutineRuntimeLogger.exception('mlx.models_list_failed', error)
      }
    }
    void loadMlxModels()
    return () => { disposed = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Desktop catalog rows stay not-installed until the owner installed mlx-lm and the model's weights. The probe does not start the server.
  useEffect(() => {
    if (!platformRuntimePolicy().shouldUseDesktopMlxBridge) return
    const probe = platformRuntimePolicy().desktopMlx?.probe
    if (!probe) return
    let disposed = false
    void (async () => {
      try {
        const result = await probe()
        if (disposed) return
        // A model is ready when the owner installed mlx-lm and that model's pinned weights.
        const ready = new Set(result.installed ? result.models ?? [] : [])
        noteDesktopMlxLmProbe(false, result.detail ?? 'The weights of this MLX model are not installed. Install them in Settings → Components.')
        setTrackedMlxModels(catalogMlxEntries('notInstalled', ready))
      } catch (error) {
        if (disposed) return
        noteDesktopMlxLmProbe(false)
        poutineRuntimeLogger.exception('mlx.runtime_probe_failed', error)
      }
    })()
    return () => { disposed = true }
  }, [])

  // iOS: release the previous loaded MLX container when switching away from it.
  // Selection is still cheap; weights are loaded only on first generation.
  useEffect(() => {
    if (!mobileMlxRuntimeActive()) return
    const previous = previousSelectedMobileMlxModelRef.current
    const current = selectedModel.provider === 'mlx' ? selectedModel.model : null
    if (previous && previous !== current) {
      void import('../platform/capacitorPlatformApi')
        .then(({ PoutineMLX }) => PoutineMLX.unloadModel({ modelId: previous }))
        .catch((error) => poutineRuntimeLogger.exception('mlx.model_unload_failed', error, { modelId: previous }))
    }
    previousSelectedMobileMlxModelRef.current = current
  }, [selectedModel])

  // iOS: keep mlxModels state in sync with native model state changes (downloads, loads, errors).
  useEffect(() => {
    if (!mobileMlxRuntimeActive()) return
    let sub: { remove(): void } | null = null
    async function setupMlxStateListener() {
      const { PoutineMLX } = await import('../platform/capacitorPlatformApi')
      sub = await PoutineMLX.addListener('modelStateChanged', (data) => {
        const previous = mlxModelsRef.current
        const hadDownloadedBefore = previous.some((m) => mlxModelStateView(m.state).downloaded)
        const next = previous.map((m) => m.id === data.modelId ? applyMlxModelStateEvent(m, data) : m)
        setTrackedMlxModels(next)
        if (mlxModelStateView(data.state).downloaded) void selectDownloadedModelIfFirst(data.modelId, hadDownloadedBefore)
      })
    }
    void setupMlxStateListener().catch((e) => poutineRuntimeLogger.exception('mlx.state_listener_failed', e))
    return () => { sub?.remove() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // A thrown plugin call stays on the row unless a later list shows the action landed.
  async function syncListedModels(
    modelId: string,
    failure: string | null,
    listAccepts: (entry: MlxModelEntry) => boolean,
    afterAccepted?: (models: MlxModelEntry[]) => void | Promise<void>,
  ) {
    const { PoutineMLX } = await import('../platform/capacitorPlatformApi')
    try {
      const { models } = await PoutineMLX.listModels()
      const listed = models.find((model) => model.id === modelId)
      if (failure && (!listed || !listAccepts(listed))) {
        const failed = listed ?? mlxModelsRef.current.find((model) => model.id === modelId) ?? { id: modelId, displayName: modelId, state: 'error' }
        const withError: MlxModelEntry = { ...failed, state: 'error', statusDetail: failure }
        setTrackedMlxModels(listed
          ? models.map((model) => model.id === modelId ? withError : model)
          : [...models, withError])
        return
      }
      setTrackedMlxModels(models)
      if (afterAccepted) await afterAccepted(models)
    } catch {
      setTrackedMlxModels(mlxModelsRef.current.map((model) => (
        model.id === modelId ? { ...model, state: 'error', ...(failure ? { statusDetail: failure } : {}) } : model
      )))
    }
  }

  // iOS: MLX model management — download, delete, cancel
  async function downloadMlxModel(modelId: string) {
    if (!mobileMlxRuntimeActive()) return
    const { PoutineMLX } = await import('../platform/capacitorPlatformApi')
    const hadDownloadedBefore = mlxModelsRef.current.some((m) => mlxModelStateView(m.state).downloaded)
    setTrackedMlxModels(mlxModelsRef.current.map((m) => m.id === modelId ? { ...m, state: 'downloading', statusDetail: undefined } : m))
    let failure: string | null = null
    try {
      // Offline: the model shows "downloading" and the download starts when the connection is back.
      await waitUntilOnline()
      await PoutineMLX.downloadModel({ modelId })
    } catch (e) {
      failure = errorMessageOr(e, 'The model could not be downloaded.')
      poutineRuntimeLogger.exception('mlx.model_download_failed', e, { modelId })
    }
    await syncListedModels(
      modelId,
      failure,
      (entry) => mlxModelStateView(entry.state).downloaded,
      async (models) => {
        if (models.some((m) => m.id === modelId && mlxModelStateView(m.state).downloaded)) {
          await selectDownloadedModelIfFirst(modelId, hadDownloadedBefore)
        }
      },
    )
  }

  async function deleteMlxModel(modelId: string) {
    if (!mobileMlxRuntimeActive()) return
    const { PoutineMLX } = await import('../platform/capacitorPlatformApi')
    let failure: string | null = null
    try {
      await PoutineMLX.deleteModel({ modelId })
    } catch (e) {
      failure = errorMessageOr(e, 'The model could not be deleted.')
      poutineRuntimeLogger.exception('mlx.model_delete_failed', e, { modelId })
    }
    await syncListedModels(
      modelId,
      failure,
      (entry) => !mlxModelStateView(entry.state).downloaded,
      (models) => {
        setSelectedModel((current) => current.provider === 'mlx' && current.model === modelId ? models[0] ? { provider: 'mlx', model: models[0].id } : current : current)
      },
    )
  }

  async function cancelMlxDownload(modelId: string) {
    if (!mobileMlxRuntimeActive()) return
    const { PoutineMLX } = await import('../platform/capacitorPlatformApi')
    let failure: string | null = null
    try {
      await PoutineMLX.cancelDownload({ modelId })
    } catch (e) {
      failure = errorMessageOr(e, 'The download could not be cancelled.')
      poutineRuntimeLogger.exception('mlx.model_download_cancel_failed', e, { modelId })
    }
    await syncListedModels(
      modelId,
      failure,
      (entry) => mlxModelStateView(entry.state).state !== 'downloading',
    )
  }

  return { mlxModels, setMlxModels: setTrackedMlxModels, downloadMlxModel, deleteMlxModel, cancelMlxDownload }
}
