import type { AiResponse } from '../domain/aiResponse'
import type { ChatMessage, ModelConfig, ProviderKind } from '../domain/types'
import type { AiRequestOptions } from './aiCore'

/**
 * The one chat provider contract (docs/technical-guide.md, "Chat providers").
 * Every backend that answers a chat (OpenAI-compatible, Ollama, Anthropic, MLX,
 * Apple Foundation Models, the coding agents) is a `ChatProvider` and yields
 * `ChatStreamEvent`s. Callers reach a backend only through `chatProviderFor`.
 */

/**
 * One event of a chat stream: the reply so far (cumulative text, reasoning,
 * tool trace, usage and finish metadata). Each event replaces the previous one;
 * the last event is also the stream's return value.
 */
export type ChatStreamEvent = AiResponse

/** Everything one chat call needs. A backend reads only the options it understands. */
export type ChatRequest = {
  config: ModelConfig
  messages: ChatMessage[]
  apiKey?: string
  /** Aborting ends the backend call; the stream then throws the backend's abort error. */
  signal?: AbortSignal
  options?: AiRequestOptions
}

export interface ChatProvider {
  /** The provider kinds this adapter answers for. */
  readonly kinds: readonly ProviderKind[]
  /** Inference happens on this device (a paired Mac over the LAN is not local). */
  readonly local: boolean
  /** The reply as it arrives: cumulative events, the last one returned. */
  stream(request: ChatRequest): AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void>
  /** One non-streaming call for eval and batch callers; the reply is the same shape as the final stream event. */
  complete(request: ChatRequest): Promise<ChatStreamEvent>
}

const providers = new Map<ProviderKind, ChatProvider>()

/** Registers an adapter for each of its kinds; returns the function that removes it. */
export function registerChatProvider(provider: ChatProvider): () => void {
  for (const kind of provider.kinds) providers.set(kind, provider)
  return () => {
    for (const kind of provider.kinds) if (providers.get(kind) === provider) providers.delete(kind)
  }
}

export function chatProviderFor(kind: ProviderKind): ChatProvider {
  const provider = providers.get(kind)
  if (!provider) throw new Error(`No chat provider is registered for ${kind}.`)
  return provider
}

/** Reads a chat stream to its end and returns the final event. */
export async function drainChatStream(stream: AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void>): Promise<ChatStreamEvent> {
  while (true) {
    const next = await stream.next()
    if (next.done) return next.value
  }
}
