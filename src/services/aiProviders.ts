import { harnessRegistry, isProviderKind } from '../domain/harnessRegistry'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { codingAgentChatProvider } from './codingAgentClient'
import { registerChatProvider } from './chatProvider'
import { streamSandboxAgent } from './aiAgent'
import type { AiRequestOptions, AiResponse } from './aiCore'
import { modelRequest, modelRequestStream } from './modelRequest'

/**
 * Loaded on the first model call through ai.ts. Coding agents and the sandbox
 * agent stay here. Every other desktop provider call goes through modelRequest.
 */

export async function* streamModel(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey?: string,
  signal?: AbortSignal,
  requestOptions: AiRequestOptions = {},
): AsyncGenerator<AiResponse, AiResponse, void> {
  if (config.provider === 'agent') {
    // The Electron main process spawns the sandboxed Python sidecar. The renderer reads its stream-json.
    return yield* streamSandboxAgent(messages, signal)
  }
  return yield* modelRequestStream(config, messages, apiKey, signal, requestOptions)
}

export async function runModel(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey?: string,
  signal?: AbortSignal,
  requestOptions: AiRequestOptions = {},
): Promise<AiResponse> {
  // chatOnly (harnessRegistry): a coding agent works in the chat, which streams it (streamModel). A routine, Learn, an
  // extraction or an eval asking for it here would start an agent with no vault root and nobody watching.
  const harness = isProviderKind(config.provider) ? harnessRegistry[config.provider] : undefined
  if (harness?.chatOnly) throw new Error(`${config.provider} works in chat only. Choose another model for this task in Settings.`)

  if (config.provider === 'agent') {
    const generator = streamSandboxAgent(messages, signal)
    while (true) {
      const next = await generator.next()
      if (next.done) return next.value
    }
  }

  return modelRequest(config, messages, apiKey, signal, requestOptions)
}

registerChatProvider(codingAgentChatProvider)
