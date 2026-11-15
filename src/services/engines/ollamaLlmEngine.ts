/**
 * `LlmEngine` (E1, engineTypes.ts) for this Mac's local Ollama — report
 * reports/tech-stt-local-models.md §4.2: "Primary: Ollama (now MLX-backed on
 * Apple Silicon)". This wraps the existing Ollama plumbing in ai.ts
 * (streamModel/warmOllamaModel/unloadOllamaModel/listOllamaModels) rather
 * than talking to Ollama directly, so residency (ollamaResidency), retries
 * (httpRetry) and keep_alive policy stay in one place. No Python
 * `mlx_lm.server` is spawned here or anywhere in this engine — Ollama itself
 * runs MLX on Apple Silicon (v0.34+); the separate `mlx_lm.server` path
 * (electron/mlxServer.ts) stays opt-in only, behind an explicit `mlx`
 * provider selection, never a default.
 */
import { isLoopbackHostname } from '../../domain/loopbackUrl'
import { catalogMemoryEstimate, ollamaModelKey, onDeviceModelCatalog } from '../../domain/onDeviceModels'
import type { ChatMessage, ModelConfig } from '../../domain/types'
import {
  defaultOllamaBaseUrl,
  listOllamaModels,
  streamModel,
  unloadOllamaModel,
  warmOllamaModel,
} from '../ai'
import type { ChatStreamEvent } from '../chatProvider'
import { modelFromResolve } from '../resolveModel'
import type { EngineAvailability, EngineMemoryEstimate, LlmEngine, LlmMessage, LlmStreamOptions } from './engineTypes'
import { errorMessage } from '../../domain/errors.ts'

export type OllamaLlmEngineOptions = {
  /** Defaults to `defaultOllamaBaseUrl` (loopback); a paired Mac's URL makes this engine non-local. */
  baseUrl?: () => string
}

function toChatMessages(messages: LlmMessage[]): ChatMessage[] {
  return messages.map((message, index) => ({
    id: `msg_${index}`,
    role: message.role,
    content: message.content,
    createdAt: new Date(0).toISOString(),
  }))
}

function catalogEstimate(modelId: string, contextTokens: number): EngineMemoryEstimate | null {
  const entry = onDeviceModelCatalog().find((candidate) => candidate.id === modelId && candidate.kind === 'llm')
  return entry ? catalogMemoryEstimate(entry, contextTokens) : null
}

/** `id`/`label` are fixed ("ollama"); `local` follows the base URL like the rest of the Ollama path. */
export function createOllamaLlmEngine(options: OllamaLlmEngineOptions = {}): LlmEngine {
  const resolveBaseUrl = () => options.baseUrl?.() ?? defaultOllamaBaseUrl
  const isLoopback = () => {
    try {
      return isLoopbackHostname(new URL(resolveBaseUrl()).hostname)
    } catch {
      // best-effort: a base URL that does not parse is treated as loopback
      return true
    }
  }

  return {
    id: 'ollama',
    label: 'Ollama',
    get local() {
      return isLoopback()
    },

    async availability(modelId): Promise<EngineAvailability> {
      try {
        const inventory = await listOllamaModels(resolveBaseUrl())
        if (!modelId) return { state: 'ready' }
        const installed = inventory.installed.some((model) => ollamaModelKey(model.name) === ollamaModelKey(modelId))
        return installed ? { state: 'ready' } : { state: 'needsDownload' }
      } catch (error) {
        return { state: 'unavailable', reason: errorMessage(error) }
      }
    },

    async prepare(modelId): Promise<void> {
      await warmOllamaModel({ provider: 'ollama', model: modelId, baseUrl: resolveBaseUrl() })
    },

    async *stream(messages: LlmMessage[], streamOptions: LlmStreamOptions): AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void> {
      const config: ModelConfig = modelFromResolve({
        kind: 'global',
        selected: { provider: 'ollama', model: streamOptions.modelId, baseUrl: resolveBaseUrl() },
      })
      return yield* streamModel(config, toChatMessages(messages), undefined, streamOptions.signal, {
        ollamaOptions: {
          ...(streamOptions.temperature !== undefined ? { temperature: streamOptions.temperature } : {}),
          ...(streamOptions.maxTokens !== undefined ? { num_predict: streamOptions.maxTokens } : {}),
          ...(streamOptions.contextTokens !== undefined ? { num_ctx: streamOptions.contextTokens } : {}),
        },
      })
    },

    async unload(modelId): Promise<void> {
      const baseUrl = resolveBaseUrl()
      if (modelId) {
        await unloadOllamaModel({ provider: 'ollama', model: modelId, baseUrl })
        return
      }
      const inventory = await listOllamaModels(baseUrl)
      for (const loaded of inventory.loaded) {
        await unloadOllamaModel({ provider: 'ollama', model: loaded.name, baseUrl })
      }
    },

    estimateMemory(modelId, contextTokens): EngineMemoryEstimate | null {
      return catalogEstimate(modelId, contextTokens)
    },
  }
}
