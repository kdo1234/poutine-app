import { normalizeBaseUrl } from '../domain/baseUrl'
import type { ChatProvider } from './chatProvider'
import { providerErrorCause } from '../domain/errorText/model'
import { readSseEvents } from '../domain/streamReaders'
import { providerRelayAvailable } from './providerRelayClient'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { attachmentParts } from './attachmentParts'
import { aiIncompleteStreamError, aiResponse, aiStreamError, contentWithTextAttachments, estimateTokens, flatPromptMessage, type AiResponse } from './aiCore'
import { fetchKeyedProvider, fetchServer, parseResponse, providerEndpoint, providerResponseError } from './modelRequestHttp'

type OpenAiMessageContent = string | Array<
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
>
type OpenAiMessage = Pick<ChatMessage, 'role'> & { content: OpenAiMessageContent }

export function openAiMessages(messages: ChatMessage[]): OpenAiMessage[] {
  return messages
    .filter((message) => ['system', 'user', 'assistant'].includes(message.role))
    .map((message) => {
      const { text, images } = attachmentParts(message)
      if (images.length > 0) {
        return {
          role: message.role,
          content: [
            { type: 'text', text },
            ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
          ],
        }
      }
      return { role: message.role, content: text }
    })
}

type OpenAiStreamChunk = {
  choices?: Array<{
    delta?: { content?: string; role?: string }
    finish_reason?: string | null
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  error?: unknown
}

/**
 * Stream chat completions from an OpenAI-compatible endpoint (mlx_lm.server,
 * LM Studio, vLLM, llama.cpp, etc.). Yields an {@link AiResponse} per delta
 * with the accumulated content so far, and returns the final response when
 * the stream completes.
 */
export async function* streamOpenAiCompatible(
  baseUrl: string,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal | undefined,
  serverLabel: string,
): AsyncGenerator<AiResponse, AiResponse, void> {
  const started = performance.now()
  const prompt = messages.map((message) => `${message.role}: ${contentWithTextAttachments(message)}`).join('\n')
  const cleanMessages = openAiMessages(messages)
  const response = await fetchServer(providerEndpoint(baseUrl, 'v1/chat/completions'), {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: cleanMessages, stream: true }),
  }, serverLabel, baseUrl)
  return yield* streamOpenAiSseResponse(response, model, prompt, started, serverLabel)
}

/**
 * Parses an OpenAI chat-completions SSE response (or a JSON body when the server did not stream).
 * An `error` event after the stream started throws with the text so far (M1); `finish_reason`
 * reaches contextWindow, so a length-cut reply is reported as truncated (M2); a stream that ends
 * with neither `[DONE]` nor a finish_reason is incomplete, never a finished reply.
 */
async function* streamOpenAiSseResponse(
  response: Response,
  model: string,
  prompt: string,
  started: number,
  provider: string,
): AsyncGenerator<AiResponse, AiResponse, void> {
  if (!response.ok) throw await providerResponseError(response, provider, { modelName: model })
  if (!response.body) {
    // No stream — fall back to non-streaming parse
    const json = (await parseResponse(response, provider, { modelName: model })) as { choices?: Array<{ message?: { content?: string }; finish_reason?: string | null }>; usage?: { prompt_tokens?: number; completion_tokens?: number } }
    const content = json.choices?.[0]?.message?.content ?? ''
    const finishReason = json.choices?.[0]?.finish_reason ?? undefined
    const final = aiResponse(
      content,
      json.usage?.prompt_tokens ?? estimateTokens(prompt),
      json.usage?.completion_tokens ?? estimateTokens(content),
      Math.round(performance.now() - started),
      openAiFinishMetadata(model, finishReason),
    )
    yield final
    return final
  }
  let content = ''
  let lastUsage: OpenAiStreamChunk['usage']
  let finishReason: string | undefined
  let sawDone = false
  const current = () => aiResponse(
    content,
    lastUsage?.prompt_tokens ?? estimateTokens(prompt),
    lastUsage?.completion_tokens ?? estimateTokens(content),
    Math.round(performance.now() - started),
    openAiFinishMetadata(model, finishReason),
  )
  for await (const event of readSseEvents(response)) {
    if (event.type === 'error') throw aiStreamError(provider, event.message)
    if (event.type === 'done') {
      sawDone = true
      continue
    }
    const chunk = event.value as OpenAiStreamChunk
    if (!chunk || typeof chunk !== 'object') throw aiStreamError(provider, 'The stream sent a chunk that is not JSON.')
    if (chunk.error) throw aiStreamError(provider, openAiStreamErrorText(chunk.error))
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason) finishReason = choice.finish_reason
    const delta = choice?.delta?.content ?? ''
    if (chunk.usage) lastUsage = chunk.usage
    if (delta) {
      content += delta
      yield current()
    }
  }
  if (!sawDone && !finishReason) throw aiIncompleteStreamError(provider)
  return current()
}

/** An SSE `error` field (a string or `{ message }`), through the one provider-error mapper. */
function openAiStreamErrorText(error: unknown): string {
  return providerErrorCause(JSON.stringify({ error }), 0)
}

function openAiFinishMetadata(model: string, finishReason: string | null | undefined): Partial<AiResponse> {
  if (!finishReason) return {}
  return {
    contextWindow: {
      modelName: model,
      finishReason,
      reportedTruncation: finishReason === 'length',
      reportedOverflow: false,
      contextExhausted: false,
      contextTooLarge: false,
    },
  }
}

const openAiCompatibleProviderLabels: Record<string, string> = { openai: 'OpenAI', azure: 'Azure OpenAI', openaiCompatible: 'OpenAI-compatible' }
export const azureOpenAiApiVersion = '2024-10-21'

async function* streamOpenAiCompatibleProvider(config: ModelConfig, messages: ChatMessage[], apiKey: string | undefined, signal: AbortSignal | undefined): AsyncGenerator<AiResponse, AiResponse, void> {
  const started = performance.now()
  const { response } = await openAiCompatibleRequest(config, messages, apiKey, signal, true)
  return yield* streamOpenAiSseResponse(response, config.model, messages.map(flatPromptMessage).join('\n'), started, openAiCompatibleProviderLabels[config.provider] ?? 'The model provider')
}

export const openAiCompatibleEndpointLabel = 'OpenAI-compatible endpoint'

/**
 * OpenAI chat-completions request for the `openai`, `azure` and `openaiCompatible`
 * providers. `openaiCompatible` is the stored id of the generic "OpenAI-compatible
 * endpoint" (any server speaking /chat/completions: vLLM, LM Studio,
 * llama.cpp…). Azure OpenAI
 * is an endpoint/auth variant: baseUrl points at
 * .../openai/deployments/<deployment>, auth uses the `api-key` header, and
 * requests carry an api-version query parameter.
 */
async function openAiCompatibleRequest(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey: string | undefined,
  signal: AbortSignal | undefined,
  stream: boolean,
) {
  const isAzure = config.provider === 'azure'
  const baseUrl = config.provider === 'openai' ? 'https://api.openai.com/v1' : config.baseUrl
  if (!baseUrl) throw new Error(isAzure ? 'Azure OpenAI base URL is required' : `${openAiCompatibleEndpointLabel} base URL is required`)
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl)
  const server = config.provider === 'openai' ? 'OpenAI API' : isAzure ? 'Azure OpenAI' : openAiCompatibleEndpointLabel
  const cleanMessages = openAiMessages(messages)
  const requestUrl = providerEndpoint(normalizedBaseUrl, 'chat/completions', isAzure ? { 'api-version': azureOpenAiApiVersion } : undefined)
  const relayed = providerRelayAvailable()
  const response = await fetchKeyedProvider(config.provider === 'openai' ? 'openai' : isAzure ? 'azure' : 'openaiCompatible', requestUrl, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      ...(!relayed && apiKey ? (isAzure ? { 'api-key': apiKey } : { authorization: `Bearer ${apiKey}` }) : {}),
    },
    body: JSON.stringify({
      model: config.model,
      messages: cleanMessages,
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
    }),
  }, server, normalizedBaseUrl)
  return { response, server }
}

async function requestOpenAiCompatible(config: ModelConfig, messages: ChatMessage[], apiKey: string | undefined, signal: AbortSignal | undefined): Promise<AiResponse> {
  const started = performance.now()
  const prompt = messages.map(flatPromptMessage).join('\n')
  const { response } = await openAiCompatibleRequest(config, messages, apiKey, signal, false)
  const json = (await parseResponse(response, openAiCompatibleProviderLabels[config.provider] ?? 'The model provider', { modelName: config.model })) as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
    usage?: {
      prompt_tokens?: number
      completion_tokens?: number
      prompt_tokens_details?: { cached_tokens?: number }
    }
  }
  const content = json.choices?.[0]?.message?.content ?? ''
  const cachedTokens = json.usage?.prompt_tokens_details?.cached_tokens
  const finishReason = json.choices?.[0]?.finish_reason
  const inputTokens = json.usage?.prompt_tokens ?? estimateTokens(prompt)
  const outputTokens = json.usage?.completion_tokens ?? estimateTokens(content)
  return aiResponse(content, inputTokens, outputTokens, Math.round(performance.now() - started), {
    ...(typeof cachedTokens === 'number' && Number.isFinite(cachedTokens) ? { cachedTokens } : {}),
    contextWindow: {
      modelName: config.model,
      inputTokens,
      outputTokens,
      ...(finishReason ? { finishReason } : {}),
      reportedTruncation: finishReason === 'length',
      reportedOverflow: false,
      contextExhausted: false,
      contextTooLarge: false,
    },
  })
}

/** OpenAI, Azure OpenAI and any OpenAI-compatible endpoint. */
export const openAiChatProvider: ChatProvider = {
  kinds: ['openai', 'azure', 'openaiCompatible'],
  local: false,
  stream: ({ config, messages, apiKey, signal }) => streamOpenAiCompatibleProvider(config, messages, apiKey, signal),
  complete: ({ config, messages, apiKey, signal }) => requestOpenAiCompatible(config, messages, apiKey, signal),
}
