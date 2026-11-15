/**
 * `LlmEngine` (E1, engineTypes.ts) for in-app MLX Swift models on iOS/iPadOS
 * (report reports/tech-stt-local-models.md §4.1: "MLX Swift for bring-your-own
 * models"). Bridges the existing `PoutineMLX` Capacitor plugin — the same one
 * ai.ts's mobile `runModel`/`streamModel` path already uses — reusing its
 * prompt bounding (`mobileMlxPrompt`) and per-model memory preflight
 * (`assertMobileMlxMemoryAvailable`, backed by the on-device model catalog)
 * rather than reimplementing them.
 */
import type { ChatStreamEvent } from '../chatProvider'
import { mlxModelStateView } from '../../domain/mlxModelState'
import { catalogMemoryEstimate, onDeviceModelCatalog } from '../../domain/onDeviceModels'
import { PoutineDiagnostics, PoutineMLX } from '../../platform/capacitorPlatformApi'
import {
  assertMobileMlxMemoryAvailable,
  mobileMlxGenerationOptions,
  mobileMlxPrompt,
} from '../ai'
import type {
  EngineAvailability,
  EngineMemoryEstimate,
  EnginePrepareOptions,
  LlmEngine,
  LlmMessage,
  LlmStreamOptions,
} from './engineTypes'
import { engineReply } from './engineTypes'

export type MlxLlmEngineBridge = {
  getModelState: typeof PoutineMLX.getModelState
  downloadModel: typeof PoutineMLX.downloadModel
  warmModel: typeof PoutineMLX.warmModel
  unloadModel: typeof PoutineMLX.unloadModel
  runPrompt: typeof PoutineMLX.runPrompt
}

export type MlxLlmEngineDiagnosticsBridge = {
  snapshotMemory: typeof PoutineDiagnostics.snapshotMemory
}

/** Mirrors ModelStateManager's states in PoutineMLXPlugin.swift. */
function availabilityForState(state: string): EngineAvailability {
  const view = mlxModelStateView(state)
  if (view.downloaded) return { state: 'ready' }
  switch (view.state) {
    case 'downloading':
      return { state: 'downloading' }
    case 'error':
      return { state: 'unavailable', reason: 'The last download or load attempt failed.' }
    case 'notInstalled':
    default:
      return { state: 'needsDownload' }
  }
}

export function createMlxLlmEngine(
  bridge: MlxLlmEngineBridge = PoutineMLX,
  diagnostics: MlxLlmEngineDiagnosticsBridge = PoutineDiagnostics,
): LlmEngine {
  return {
    id: 'mlx-swift',
    label: 'MLX (on this device)',
    local: true,

    async availability(modelId?: string): Promise<EngineAvailability> {
      if (!modelId) return { state: 'ready' }
      const { state } = await bridge.getModelState({ modelId })
      return availabilityForState(state)
    },

    async prepare(modelId: string, _options?: EnginePrepareOptions): Promise<void> {
      await assertMobileMlxMemoryAvailable(diagnostics, 'mlx_llm_engine_prepare', modelId)
      const { state } = await bridge.getModelState({ modelId })
      if (state === 'notInstalled' || state === 'error') {
        await bridge.downloadModel({ modelId })
      }
      await bridge.warmModel({ modelId })
    },

    async *stream(messages: LlmMessage[], options: LlmStreamOptions): AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void> {
      const started = performance.now()
      const chatMessages = messages.map((message, index) => ({
        id: `msg_${index}`,
        role: message.role,
        content: message.content,
        createdAt: new Date(0).toISOString(),
      }))
      const generationOptions = mobileMlxGenerationOptions(chatMessages, {
        ...(options.contextTokens !== undefined ? { mobileMlxContextTokenLimit: options.contextTokens } : {}),
        ...(options.maxTokens !== undefined ? { mobileMlxMaxNewTokens: options.maxTokens } : {}),
      })
      const prompt = mobileMlxPrompt(chatMessages, generationOptions)
      await assertMobileMlxMemoryAvailable(diagnostics, 'mlx_llm_engine_preflight', options.modelId)
      const response = await bridge.runPrompt({
        modelId: options.modelId,
        prompt: prompt.prompt,
        instructions: prompt.instructions,
        history: prompt.history,
        maxNewTokens: generationOptions.maxNewTokens,
        contextTokenLimit: generationOptions.contextTokenLimit,
      })
      const final = engineReply(response.text, started)
      yield final
      return final
    },

    async unload(modelId?: string): Promise<void> {
      await bridge.unloadModel(modelId ? { modelId } : {})
    },

    estimateMemory(modelId: string, contextTokens: number): EngineMemoryEstimate | null {
      const entry = onDeviceModelCatalog().find((candidate) => candidate.id === modelId && candidate.kind === 'llm')
      return entry ? catalogMemoryEstimate(entry, contextTokens) : null
    },
  }
}
