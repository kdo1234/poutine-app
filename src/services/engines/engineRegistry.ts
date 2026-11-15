import { createExternalStore } from '../../domain/externalStore'
import type { LlmEngine, SpeechEngine } from './engineTypes'

/**
 * Engines available on this host, registered by the platform code that
 * implements them (e.g. SpeechAnalyzer / Foundation Models bridges). The
 * On-device models screen reads availability from here; a catalog entry
 * whose engine is not registered shows "Not available in this build".
 */
const speech = new Map<string, SpeechEngine>()
const llm = new Map<string, LlmEngine>()
/** The number of registry changes so far (the snapshot a hook reads). */
const changes = createExternalStore(0)

function notify() {
  changes.update((count) => count + 1)
}

export function registerSpeechEngine(engine: SpeechEngine): () => void {
  speech.set(engine.id, engine)
  notify()
  return () => {
    if (speech.get(engine.id) === engine) {
      speech.delete(engine.id)
      notify()
    }
  }
}

export function registerLlmEngine(engine: LlmEngine): () => void {
  llm.set(engine.id, engine)
  notify()
  return () => {
    if (llm.get(engine.id) === engine) {
      llm.delete(engine.id)
      notify()
    }
  }
}

export function speechEngine(id: string): SpeechEngine | undefined {
  return speech.get(id)
}

export function llmEngine(id: string): LlmEngine | undefined {
  return llm.get(id)
}

export function speechEngines(): SpeechEngine[] {
  return [...speech.values()]
}

export function llmEngines(): LlmEngine[] {
  return [...llm.values()]
}

export const subscribeEngineRegistry = changes.subscribe

/** For useSyncExternalStore: the number of registry changes so far. */
export const engineRegistryVersion = changes.get

export function clearEngineRegistryForTests() {
  speech.clear()
  llm.clear()
  changes.clear()
}
