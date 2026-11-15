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
  // On iOS: use MLX models from the native plugin plus any paired Mac's
  // remote Ollama; skip local Ollama entirely. Mobile hosts without the
  // local-inference capability (Android read-mostly MVP) hide MLX entries so
  // the picker offers only remote endpoints — the manually configured remote
  // Ollama base URL remains the fallback.
  if (platformRuntimePolicy().shouldUseMobileMlxRuntime) {
    if (platformCapabilities().localInference) {
      for (const m of mlxModels) {
        const config: ModelConfig = { provider: 'mlx', model: m.id }
        byKey.set(modelSelectKey(config), config)
      }
      if (selectedModel.provider === 'mlx') byKey.set(modelSelectKey(selectedModel), selectedModel)
    }
    for (const model of remoteOllamaModels) byKey.set(modelSelectKey(model), model)
    if (selectedModel.provider === 'ollama' && selectedModel.baseUrl) byKey.set(modelSelectKey(selectedModel), selectedModel)
    return Array.from(byKey.values())
  }
  // macOS: Ollama models from the configured list + /api/tags inventory.
  // MLX models are also exposed — routed through the bundled mlx_lm.server
  // child process (electron/mlxServer.ts), reachable via the same OpenAI-
  // compatible streaming path as any other server endpoint.
  for (const m of mlxModels) {
    const config: ModelConfig = { provider: 'mlx', model: m.id }
    byKey.set(modelSelectKey(config), config)
  }
  if (selectedModel.provider === 'mlx') byKey.set(modelSelectKey(selectedModel), selectedModel)
  for (const model of configuredOllamaModels) byKey.set(modelSelectKey(model), model)
  if (selectedModel.provider === 'ollama') {
    byKey.set(modelSelectKey(selectedModel), selectedModel)
  }
  if (ollamaInventory) {
    for (const model of ollamaInventory.installed) {
      const config: ModelConfig = { provider: 'ollama', model: model.name, baseUrl: ollamaInventory.baseUrl }
      byKey.set(modelSelectKey(config), config)
    }
  }
  for (const model of configuredRemoteModels) byKey.set(modelSelectKey(model), model)
  if (selectedModel.provider !== 'ollama' && selectedModel.provider !== 'mlx') {
    byKey.set(modelSelectKey(selectedModel), selectedModel)
  }
  return Array.from(byKey.values())
}
