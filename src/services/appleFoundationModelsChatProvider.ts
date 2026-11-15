import type { ChatProvider, ChatRequest, ChatStreamEvent } from './chatProvider'
import { drainChatStream } from './chatProvider'
import { contentWithTextAttachments } from './aiCore'
import { llmEngine } from './engines/engineRegistry'
import type { LlmEngine } from './engines/engineTypes'

/** The registry id of the engine that main.tsx registers when the device has the Apple bridge. */
const engineId = 'apple-fm'

/** Why the `apple-fm` engine cannot run now (no bridge, or the engine's own reason), or '' when it is ready. The send and the model picker read this one answer. */
export async function appleFoundationModelsUnavailableReason(): Promise<string> {
  const engine = llmEngine(engineId)
  if (!engine) return 'Apple Foundation Models is not available on this device. Pick another model in the model picker.'
  const availability = await engine.availability()
  if (availability.state === 'ready') return ''
  return `${availability.reason ?? 'Apple Foundation Models is unavailable.'} Pick another model in the model picker.`
}

/** The engine, or the reason this build or device has none; never a silent fallback to another model. */
async function readyEngine(): Promise<LlmEngine> {
  const reason = await appleFoundationModelsUnavailableReason()
  const engine = llmEngine(engineId)
  if (reason || !engine) throw new Error(reason)
  return engine
}

/** Apple's system model through the registered `apple-fm` engine (iOS plugin or the macOS speech helper). */
async function* streamAppleFoundationModels({ config, messages, signal, options }: ChatRequest): AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void> {
  const engine = await readyEngine()
  const temperature = options?.ollamaOptions?.temperature
  return yield* engine.stream(
    messages.map((message) => ({ role: message.role, content: contentWithTextAttachments(message) })),
    { modelId: config.model, signal, ...(temperature !== undefined ? { temperature } : {}) },
  )
}

export const appleFoundationModelsChatProvider: ChatProvider = {
  kinds: ['apple-fm'],
  local: true,
  stream: streamAppleFoundationModels,
  complete: (request) => drainChatStream(streamAppleFoundationModels(request)),
}
