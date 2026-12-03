import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { getDeviceClass } from './deviceClass'
import { platformCapabilities, platformRuntimePolicy } from './platformPolicy'
import { modelSelectKey } from '../services/ai'
import type { ModelConfig } from '../domain/types'

export interface ComputeAvailableModelsInput {
  selectedModel: ModelConfig
  configuredOllamaModels: ModelConfig[]
  /** Remote API models (anthropic, openai, openaiCompatible) from appConfig. Desktop only — mobile has no secure key storage yet. */
  configuredRemoteModels?: ModelConfig[]
  mlxModels: Array<{ id: string }>
  ollamaInventory: { baseUrl: string; installed: Array<{ name: string }> } | undefined | null
  /**
   * Mobile only: models served by a PAIRED Mac's Ollama over the LAN
   * (provider 'ollama' with the Mac's base URL). See useRemoteOllamaModels.
   */
  remoteOllamaModels?: ModelConfig[]
}

export function computeAvailableModels(input: ComputeAvailableModelsInput): ModelConfig[] {
  const { selectedModel, configuredOllamaModels, configuredRemoteModels = [], mlxModels, ollamaInventory, remoteOllamaModels = [] } = input
  const byKey = new Map<string, ModelConfig>()
  const add = (model: ModelConfig) => { byKey.set(modelSelectKey(model), model) }
  // On iOS: use MLX models from the native plugin plus any paired Mac's
  // remote Ollama; skip local Ollama entirely. Mobile hosts without the
  // local-inference capability (Android read-mostly MVP) hide MLX entries so
  // the picker offers only remote endpoints — the manually configured remote
  // Ollama base URL remains the fallback.
  if (platformRuntimePolicy().shouldUseMobileMlxRuntime) {
    if (platformCapabilities().localInference) {
      for (const m of mlxModels) add({ provider: 'mlx', model: m.id })
      if (selectedModel.provider === 'mlx') add(selectedModel)
    }
    for (const model of remoteOllamaModels) add(model)
    if (selectedModel.provider === 'ollama' && selectedModel.baseUrl) add(selectedModel)
    return Array.from(byKey.values())
  }
  // Desktop: Ollama models from the configured list + /api/tags inventory.
  // MLX and Apple Foundation Models are offered only where the capability row says so,
  // so a Windows picker does not list models this PC cannot run.
  const capabilities = generatedPlatformCapabilities(getDeviceClass())
  if (capabilities.mlx) {
    for (const m of mlxModels) add({ provider: 'mlx', model: m.id })
    if (selectedModel.provider === 'mlx') add(selectedModel)
  }
  for (const model of configuredOllamaModels) add(model)
  if (selectedModel.provider === 'ollama') add(selectedModel)
  if (ollamaInventory) {
    for (const model of ollamaInventory.installed) add({ provider: 'ollama', model: model.name, baseUrl: ollamaInventory.baseUrl })
  }
  for (const model of configuredRemoteModels) {
    if (model.provider === 'apple-fm' && !capabilities.appleFoundationModels) continue
    add(model)
  }
  if (selectedModel.provider !== 'ollama' && selectedModel.provider !== 'mlx') {
    if (!(selectedModel.provider === 'apple-fm' && !capabilities.appleFoundationModels)) add(selectedModel)
  }
  return Array.from(byKey.values())
}
