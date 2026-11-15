/**
 * `LlmEngine` (E1, engineTypes.ts) for Apple's on-device Foundation Models —
 * the plan's default LLM (reports/tech-stt-local-models.md §4.1-4.2:
 * "Apple Foundation Models `SystemLanguageModel` as the default on
 * Apple-Intelligence devices"). One engine, two bridges, both over
 * FoundationModelsEngine.swift (ios/PoutineSpeechCore, target
 * PoutineFoundationModels):
 * - iOS: the `PoutineFoundationModels` Capacitor plugin (single-shot respond).
 * - macOS 26: the preload `appleFoundationModels` bridge to the long-running
 *   speech helper (electron/appleFoundationModelsClient.ts), which streams
 *   tokens (`generate`) and can abort (`cancel`).
 * The bridges are thin on purpose — the native-reason → EngineAvailabilityState
 * mapping lives here so it is testable with a fake bridge, without real
 * Apple Intelligence hardware. The caller passes the bridge, so this module
 * never pulls the Capacitor platform into the desktop renderer.
 */
import type {
  EngineAvailability,
  EnginePrepareOptions,
  EngineMemoryEstimate,
  LlmEngine,
  LlmMessage,
  LlmStreamOptions,
} from './engineTypes'
import { engineReply } from './engineTypes'
import type { ChatStreamEvent } from '../chatProvider'
import { errorMessage, asError } from '../../domain/errors'
import { isAppleFoundationModelsUnavailableReason, type AppleFoundationModelsUnavailableReason } from '../../domain/appleFoundationModelsReason'
import { nowMs } from '../../domain/dateKeys'

const reasonMessages: Record<AppleFoundationModelsUnavailableReason, string> = {
  deviceNotEligible: 'Apple Intelligence is not supported on this device.',
  appleIntelligenceNotEnabled: 'Turn on Apple Intelligence in Settings to use the on-device model.',
  modelNotReady: 'The on-device model is still downloading. Try again shortly.',
}

/**
 * `deviceNotEligible` / `appleIntelligenceNotEnabled` both fall under
 * engineTypes.ts's 'unsupported' ("hardware, OS version, Apple Intelligence
 * off, …"); `modelNotReady` is the OS still provisioning the model, which
 * matches 'unavailable' ("Temporarily unavailable … low memory, …").
 */
export function appleFoundationModelsAvailability(result: { available: boolean; reason?: string }): EngineAvailability {
  if (result.available) return { state: 'ready', managedBySystem: true }
  if (!isAppleFoundationModelsUnavailableReason(result.reason)) {
    return { state: 'unavailable', managedBySystem: true, reason: result.reason ?? 'Apple Intelligence is unavailable.' }
  }
  const state = result.reason === 'modelNotReady' ? 'unavailable' : 'unsupported'
  return { state, managedBySystem: true, reason: reasonMessages[result.reason] }
}

export type AppleFoundationModelsGenerateRequest = {
  id: string
  prompt: string
  instructions?: string
  temperature?: number
  maxTokens?: number
}

export type AppleFoundationModelsBridge = {
  availability(): Promise<{ available: boolean; reason?: string }>
  respond(options: { prompt: string }): Promise<{ text: string }>
  /** Streaming generation (macOS speech helper); resolves with the full text. */
  generate?: (options: AppleFoundationModelsGenerateRequest, onToken: (text: string) => void) => Promise<{ text: string; cancelled?: boolean }>
  /** Aborts generation `id`; its `generate` then resolves as cancelled. */
  cancel?(id: string): Promise<unknown>
}

function promptFromMessages(messages: LlmMessage[]): string {
  return messages.map((message) => `${message.role}: ${message.content}`).join('\n')
}

function abortError() {
  return Object.assign(new Error('The on-device generation was cancelled.'), { name: 'AbortError' })
}

let generationCounter = 0

async function* streamFromBridge(
  bridge: AppleFoundationModelsBridge & Required<Pick<AppleFoundationModelsBridge, 'generate'>>,
  messages: LlmMessage[],
  options: LlmStreamOptions,
): AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void> {
  const started = performance.now()
  let reply = ''
  const { signal } = options
  if (signal?.aborted) throw abortError()
  const id = `apple-fm-${nowMs().toString(36)}-${++generationCounter}`
  const instructions = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
  const request: AppleFoundationModelsGenerateRequest = {
    id,
    prompt: promptFromMessages(messages.filter((message) => message.role !== 'system')),
    ...(instructions ? { instructions } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
  }
  // Tokens arrive by callback; hand them to the consumer as they come.
  const queue: string[] = []
  let wake: (() => void) | null = null
  const notify = () => { wake?.(); wake = null }
  const state: { settled: { text: string } | { error: unknown } | null } = { settled: null }
  const onAbort = () => {
    void bridge.cancel?.(id)
    notify()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  const generation = bridge.generate(request, (text) => { queue.push(text); notify() })
  void (async () => {
    try {
      let result: Awaited<typeof generation>
      try {
        result = await generation
      } catch (error) {
        state.settled = { error }
        return
      }
      state.settled = { text: result.text }
    } finally {
      notify()
    }
  })()
  try {
    while (true) {
      if (signal?.aborted) {
        // Wait for the helper to wind the generation down, then stop.
        while (!state.settled) await new Promise<void>((resolve) => { wake = resolve })
        throw abortError()
      }
      const text = queue.shift()
      if (text !== undefined) {
        reply += text
        yield engineReply(reply, started)
        continue
      }
      const outcome = state.settled
      if (outcome) {
        if ('error' in outcome) throw asError(outcome.error)
        const final = engineReply(outcome.text, started)
        yield final
        return final
      }
      await new Promise<void>((resolve) => { wake = resolve })
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

export function createAppleFoundationModelsLlmEngine(bridge: AppleFoundationModelsBridge): LlmEngine {
  return {
    id: 'apple-fm',
    label: 'Apple Foundation Models',
    local: true,

    async availability(_modelId?: string): Promise<EngineAvailability> {
      try {
        return appleFoundationModelsAvailability(await bridge.availability())
      } catch (error) {
        return { state: 'unavailable', managedBySystem: true, reason: errorMessage(error) }
      }
    },

    async prepare(_modelId: string, _options?: EnginePrepareOptions): Promise<void> {
      // OS-managed, zero-download model — nothing for the app to fetch or load.
    },

    async *stream(messages: LlmMessage[], options: LlmStreamOptions): AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void> {
      const { generate } = bridge
      if (generate) {
        return yield* streamFromBridge({ ...bridge, generate }, messages, options)
      }
      // iOS plugin: single-shot respond(), one done chunk.
      const started = performance.now()
      const { text } = await bridge.respond({ prompt: promptFromMessages(messages) })
      const final = engineReply(text, started)
      yield final
      return final
    },

    async unload(_modelId?: string): Promise<void> {
      // Apple owns model residency; nothing for the app to unload.
    },

    estimateMemory(_modelId: string, _contextTokens: number): EngineMemoryEstimate | null {
      // OS-managed; the app has no resident-memory figure to report.
      return null
    },
  }
}
