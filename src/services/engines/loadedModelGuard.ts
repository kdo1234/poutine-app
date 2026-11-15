import type { EnginePrepareOptions, LlmEngine } from './engineTypes'
import { serialChain } from '../../domain/keyedSerial'

/**
 * One-model-loaded guardrail across on-device LLM engines (report §5.5: keep
 * one resident LLM per process, unload on switch). Engines that are not
 * `local` (a paired Mac's Ollama, cloud) are passed through untracked.
 * Loads are serialized so two concurrent switches cannot both stay resident.
 */
export type LoadedModelGuard = {
  load(engine: LlmEngine, modelId: string, options?: EnginePrepareOptions): Promise<void>
  unloadAll(): Promise<void>
  current(): { engineId: string; modelId: string } | null
}

export function createLoadedModelGuard(): LoadedModelGuard {
  let resident: { engine: LlmEngine; modelId: string } | null = null
  const queue = serialChain()
  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    return queue.run(task)
  }
  return {
    load: (engine, modelId, options) => serialize(async () => {
      if (!engine.local) {
        await engine.prepare(modelId, options)
        return
      }
      if (resident && resident.engine === engine && resident.modelId === modelId) return
      if (resident) {
        const previous = resident
        resident = null
        await previous.engine.unload(previous.modelId)
      }
      await engine.prepare(modelId, options)
      resident = { engine, modelId }
    }),
    unloadAll: () => serialize(async () => {
      if (!resident) return
      const previous = resident
      resident = null
      await previous.engine.unload(previous.modelId)
    }),
    current: () => (resident ? { engineId: resident.engine.id, modelId: resident.modelId } : null),
  }
}
