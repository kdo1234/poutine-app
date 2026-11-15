import { useInsertionEffect, useCallback, useEffect, useRef, useState } from 'react'
import { isMobileBuild } from '../app/deviceClass'
import { isAbortError } from '../domain/errors'
import type { ModelConfig } from '../domain/types'
import { setSandboxOllamaAvailabilityResolver, type ModelAvailability } from '../domain/modelAvailability'
import { listOllamaModels, modelSelectKey, modelWithEffectiveOllamaBaseUrl, normalizedOllamaBaseUrl, ollamaEmbeddingModelNames, type OllamaModelInventory } from '../services/ai'
import { useLatestAsync } from '../app/useLatestAsync'
import { setWindowOllamaState } from '../app/windowComponentStates'
import { ollamaRunningState } from '../domain/componentStatus'

export interface UseOllamaInventoryDeps {
  selectedModel: ModelConfig
  configuredOllamaModels: ModelConfig[]
  ollamaBaseUrl: string
  showServerConnectionError: (error: unknown) => void
}

/** Open chat panels are `chat:<id>`. Any other panel id is not a chat. */
function chatIdFromWorkspacePanelId(panelId: string): string {
  const prefix = 'chat:'
  return panelId.startsWith(prefix) ? panelId.slice(prefix.length) : ''
}

/**
 * The Ollama model the active chat saved, for the inventory mounted above chat
 * context. A host that is not in the picker yet is still the one to ask.
 * Updating it restarts the render, and `useLatestAsync` drops the previous host.
 */
export function useNoteActiveChatOllamaModel(
  focusedPanelId: string,
  activeTabId: string,
  savedModelForChat: (chatId: string) => ModelConfig | null,
  current: ModelConfig | null,
  note: (model: ModelConfig | null) => void,
) {
  const chatId = chatIdFromWorkspacePanelId(focusedPanelId) || chatIdFromWorkspacePanelId(activeTabId)
  const saved = chatId ? savedModelForChat(chatId) : null
  const reported = saved?.provider === 'ollama' ? saved : null
  const key = reported ? modelSelectKey(reported) : ''
  const currentKey = current?.provider === 'ollama' ? modelSelectKey(current) : ''
  if (key !== currentKey) note(reported)
}

export function useOllamaInventory({ selectedModel, configuredOllamaModels, ollamaBaseUrl, showServerConnectionError }: UseOllamaInventoryDeps) {
  const [chatOllamaModel, setChatOllamaModel] = useState<ModelConfig | null>(null)
  const rememberSavedOllamaModel = useCallback((model: ModelConfig | null) => {
    setChatOllamaModel((current) => {
      const next = model?.provider === 'ollama' ? model : null
      if (!next && !current) return current
      if (next && current && modelSelectKey(next) === modelSelectKey(current)) return current
      return next
    })
  }, [])
  // The chat's saved host wins over the global model. A non-Ollama pin leaves the global host.
  const inventoryModel = chatOllamaModel ?? selectedModel
  const ollamaInventoryBaseUrl = inventoryModel.provider === 'ollama'
    ? normalizedOllamaBaseUrl(modelWithEffectiveOllamaBaseUrl(inventoryModel, ollamaBaseUrl).baseUrl)
    : normalizedOllamaBaseUrl(ollamaBaseUrl || configuredOllamaModels[0]?.baseUrl)
  const mobile = isMobileBuild()
  // One load for the mount effect and Refresh. A slower answer for the previous host is dropped.
  const inventoryLoad = useLatestAsync(
    mobile ? null : async (signal) => {
      try {
        return await listOllamaModels(ollamaInventoryBaseUrl, signal)
      } catch (error) {
        if (isAbortError(error)) throw error
        showServerConnectionError(error)
        throw new Error(error instanceof Error && error.message ? error.message : 'Unable to inspect Ollama models.', { cause: error })
      }
    },
    [mobile, ollamaInventoryBaseUrl],
  )
  const { retry: retryInventoryLoad } = inventoryLoad
  const refreshOllamaInventory = useCallback((signal?: AbortSignal) => {
    retryInventoryLoad(signal)
    return Promise.resolve()
  }, [retryInventoryLoad])
  // The last inventory answered stays shown while the next check loads (state, set while rendering).
  const [previousInventory, setPreviousInventory] = useState<OllamaModelInventory | null>(null)
  if (inventoryLoad.state.phase === 'ready' && previousInventory !== inventoryLoad.state.value) setPreviousInventory(inventoryLoad.state.value)
  const ollamaInventory = mobile || inventoryLoad.state.phase === 'unavailable'
    ? null
    : inventoryLoad.state.phase === 'ready' ? inventoryLoad.state.value : previousInventory
  const ollamaInventoryStatus = mobile ? 'idle' : inventoryLoad.state.phase === 'loading' ? 'checking' : inventoryLoad.state.phase === 'unavailable' ? 'error' : 'ready'
  const ollamaInventoryError = inventoryLoad.state.phase === 'unavailable'
    ? inventoryLoad.state.reason
    : inventoryLoad.state.phase === 'ready' ? (inventoryLoad.state.value.loadError ?? '') : ''
  // Copy Diagnostics reads the check from outside React (windowComponentStates).
  useEffect(() => { setWindowOllamaState(ollamaRunningState(ollamaInventory)) }, [ollamaInventory])
  const ollamaFailureBaseUrl = inventoryLoad.state.phase === 'unavailable' ? ollamaInventoryBaseUrl : ''

  // Stable while the check's answer is: the model menu and every readiness reason are built over it, so a new
  // function per shell render rebuilt them all.
  const ollamaModelAvailability = useCallback((model: ModelConfig): ModelAvailability => {
    if (model.provider !== 'ollama') return { kind: 'remote', label: 'Remote API', detail: 'Cloud or OpenAI-compatible API model.' }
    const modelBaseUrl = normalizedOllamaBaseUrl(modelWithEffectiveOllamaBaseUrl(model, ollamaBaseUrl).baseUrl)
    if (ollamaInventoryStatus === 'checking') return { kind: 'checking', label: 'Checking', detail: `Checking ${modelBaseUrl}.` }
    if (ollamaInventoryStatus === 'error' && normalizedOllamaBaseUrl(ollamaFailureBaseUrl) === modelBaseUrl) {
      return { kind: 'unavailable', label: 'Unavailable', detail: ollamaInventoryError || `Unable to reach ${modelBaseUrl}.` }
    }
    if (!ollamaInventory || normalizedOllamaBaseUrl(ollamaInventory.baseUrl) !== modelBaseUrl) return { kind: 'unknown', label: 'Not checked', detail: `Refresh Ollama models at ${modelBaseUrl}.` }
    const installed = ollamaInventory.installed.find((item) => item.name === model.model || item.model === model.model)
    const loaded = ollamaInventory.loaded.find((item) => item.name === model.model || item.model === model.model)
    if (loaded) return { kind: 'loaded', label: 'Loaded', detail: `${model.model} is installed and currently loaded in Ollama.` }
    if (installed) return { kind: 'installed', label: 'Installed', detail: `${model.model} is installed but not currently loaded.` }
    return { kind: 'missing', label: 'Missing', detail: `${model.model} is not installed in Ollama.` }
  }, [ollamaBaseUrl, ollamaInventoryStatus, ollamaFailureBaseUrl, ollamaInventoryError, ollamaInventory])

  const ollamaAvailabilityRef = useRef(ollamaModelAvailability)
  useInsertionEffect(() => { ollamaAvailabilityRef.current = ollamaModelAvailability })
  useEffect(() => {
    setSandboxOllamaAvailabilityResolver((model) => ollamaAvailabilityRef.current(model))
    return () => setSandboxOllamaAvailabilityResolver(null)
    // The ref reads the latest inventory check; the effect only publishes the resolver.
  }, [])

  return {
    ollamaInventory,
    ollamaInventoryStatus,
    ollamaInventoryError,
    refreshOllamaInventory,
    ollamaModelAvailability,
    chatOllamaModel,
    rememberSavedOllamaModel,
  }
}

/**
 * The installed Ollama models that can embed (J6-3), for the semantic-search model picker: the
 * server's `/api/show` capabilities, asked again for each new inventory. Nothing is listed until
 * the server has answered; if it cannot be asked, every installed model is listed.
 */
export function useOllamaEmbeddingModels(inventory: OllamaModelInventory | null): string[] {
  const load = useLatestAsync(
    inventory ? () => ollamaEmbeddingModelNames(inventory.installed.map((model) => model.name), inventory.baseUrl) : null,
    [inventory],
  )
  if (!inventory) return []
  if (load.state.phase === 'ready') return load.state.value
  return load.state.phase === 'unavailable' ? inventory.installed.map((model) => model.name) : []
}
