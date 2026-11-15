import { normalizeBaseUrl } from '../domain/baseUrl'
import type { ChatProvider } from './chatProvider'
import { readSseEvents } from '../domain/streamReaders'
import { chatToolRoundLimitLine } from '../domain/chatToolResults'
import { defaultAnthropicModel } from '../config/appConfig'
import { providerRelayAvailable } from './providerRelayClient'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { anthropicCacheTokens } from './anthropicTokenUsage'
import { attachmentParts } from './attachmentParts'
import { aiIncompleteStreamError, aiStreamError, contentWithTextAttachments, errorMessage, estimateTokens, type AiRequestOptions, type AiResponse, type AnthropicToolDefinition, maxToolCallsPerRound, tooManyToolCallsError } from './aiCore'
import { fetchKeyedProvider, parseResponse, providerEndpoint, providerResponseError } from './modelRequestHttp'

// --- Anthropic (Messages API) ---------------------------------------------
// Direct fetch against https://api.anthropic.com/v1/messages, matching the
// dependency-free style of the OpenAI-compatible branch. Supports streaming
// (SSE), non-streaming, and a native tool_use/tool_result loop.

const defaultAnthropicBaseUrl = 'https://api.anthropic.com'
const anthropicVersion = '2023-06-01'
export const defaultAnthropicMaxTokens = 8192
export const maxAnthropicToolIterations = 8

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }

type AnthropicMessage = { role: 'user' | 'assistant'; content: AnthropicContentBlock[] }

type AnthropicUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

type AnthropicResponseBlock = {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: unknown
}

type AnthropicResponse = {
  content?: AnthropicResponseBlock[]
  stop_reason?: string
  usage?: AnthropicUsage
}

type AnthropicSseFrame = {
  type?: string
  index?: number
  message?: { usage?: AnthropicUsage }
  content_block?: { type?: string; id?: string; name?: string }
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string }
  usage?: AnthropicUsage
  error?: { type?: string; message?: string }
}

function anthropicImageBlock(dataUrl: string): AnthropicContentBlock | null {
  const match = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(dataUrl)
  if (!match) return null
  return { type: 'image', source: { type: 'base64', media_type: match[1] ?? '', data: match[2] ?? '' } }
}

/**
 * Converts chat history into the Anthropic Messages API shape: system
 * messages are extracted into the top-level `system` string; user/assistant
 * turns become content-block arrays with base64 image blocks for image
 * attachments. Exported for unit tests.
 */
export function anthropicConversation(messages: ChatMessage[]): { system: string; messages: AnthropicMessage[] } {
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => contentWithTextAttachments(message))
    .filter(Boolean)
    .join('\n\n')
  const converted: AnthropicMessage[] = messages
    .filter((message): message is ChatMessage & { role: 'user' | 'assistant' } => message.role === 'user' || message.role === 'assistant')
    .map((message) => {
      const blocks: AnthropicContentBlock[] = []
      const { text, images } = attachmentParts(message)
      if (text) blocks.push({ type: 'text', text })
      for (const image of images) {
        const block = anthropicImageBlock(image)
        if (block) blocks.push(block)
      }
      return {
        role: message.role,
        content: blocks.length > 0 ? blocks : [{ type: 'text' as const, text: '' }],
      }
    })
    .filter((message) => message.content.some((block) => block.type !== 'text' || block.text))
  return { system, messages: converted }
}

/** Builds the /v1/messages request body. Exported for unit tests. */
export function anthropicRequestBody(
  model: string,
  conversation: { system: string; messages: AnthropicMessage[] },
  options: { stream: boolean; tools?: AnthropicToolDefinition[]; maxTokens?: number },
) {
  return {
    model: model || defaultAnthropicModel,
    max_tokens: options.maxTokens ?? defaultAnthropicMaxTokens,
    stream: options.stream,
    ...(conversation.system ? { system: conversation.system } : {}),
    messages: conversation.messages,
    ...(options.tools?.length
      ? { tools: options.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })) }
      : {}),
  }
}

export async function fetchAnthropic(config: ModelConfig, body: unknown, apiKey: string | undefined, signal: AbortSignal | undefined) {
  const relayed = providerRelayAvailable()
  if (!relayed && !apiKey) throw new Error('Anthropic API key is not set. Add it in Settings under API Keys.')
  const baseUrl = normalizeBaseUrl(config.baseUrl?.trim() || defaultAnthropicBaseUrl)
  return fetchKeyedProvider('anthropic', providerEndpoint(baseUrl, 'v1/messages'), {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'anthropic-version': anthropicVersion,
      ...(!relayed && apiKey ? { 'x-api-key': apiKey } : {}),
    },
    body: JSON.stringify(body),
  }, 'Anthropic API', baseUrl)
}

function mergeAnthropicUsage(total: { input: number; output: number; cached: number }, usage?: AnthropicUsage) {
  if (!usage) return
  if (typeof usage.input_tokens === 'number') total.input += usage.input_tokens
  if (typeof usage.output_tokens === 'number') total.output = total.output ? total.output + usage.output_tokens : usage.output_tokens
  total.cached += anthropicCacheTokens(usage)
}

function anthropicAiResponse(
  content: string,
  usage: { input: number; output: number; cached: number },
  prompt: string,
  started: number,
  modelName: string,
  stopReason: string | undefined,
): AiResponse {
  const inputTokens = usage.input || estimateTokens(prompt)
  const outputTokens = usage.output || estimateTokens(content)
  return {
    content,
    inputTokens,
    outputTokens,
    ...(usage.cached > 0 ? { cachedTokens: usage.cached } : {}),
    latencyMs: Math.round(performance.now() - started),
    contextWindow: {
      modelName,
      inputTokens,
      outputTokens,
      ...(stopReason ? { finishReason: stopReason } : {}),
      reportedTruncation: stopReason === 'max_tokens',
      reportedOverflow: false,
      contextExhausted: false,
      contextTooLarge: false,
    },
  }
}

function anthropicAssistantBlocks(blocks: AnthropicResponseBlock[]): AnthropicContentBlock[] {
  const converted: AnthropicContentBlock[] = []
  for (const block of blocks) {
    if (block.type === 'text' && block.text) converted.push({ type: 'text', text: block.text })
    if (block.type === 'tool_use' && block.id && block.name) converted.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} })
  }
  return converted
}

async function runAnthropicToolCalls(
  blocks: AnthropicResponseBlock[],
  tools: AnthropicToolDefinition[],
  signal?: AbortSignal,
): Promise<AnthropicContentBlock[]> {
  const results: AnthropicContentBlock[] = []
  let called = 0
  for (const block of blocks) {
    if (block.type !== 'tool_use' || !block.id || !block.name) continue
    called += 1
    if (called > maxToolCallsPerRound) {
      results.push({ type: 'tool_result', tool_use_id: block.id, content: tooManyToolCallsError, is_error: true })
      continue
    }
    const tool = tools.find((candidate) => candidate.name === block.name)
    if (!tool) {
      results.push({ type: 'tool_result', tool_use_id: block.id, content: `Unknown tool: ${block.name}`, is_error: true })
      continue
    }
    try {
      const input = block.input && typeof block.input === 'object' ? block.input as Record<string, unknown> : {}
      const output = await tool.run(input, signal)
      const refused = refusedToolError(output)
      results.push({ type: 'tool_result', tool_use_id: block.id, content: output, ...(refused === undefined ? {} : { is_error: true }) })
    } catch (error) {
      results.push({ type: 'tool_result', tool_use_id: block.id, content: errorMessage(error), is_error: true })
    }
  }
  return results
}

async function runAnthropic(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey: string | undefined,
  signal: AbortSignal | undefined,
  requestOptions: AiRequestOptions = {},
): Promise<AiResponse> {
  const started = performance.now()
  const prompt = messages.map((message) => `${message.role}: ${contentWithTextAttachments(message)}`).join('\n')
  const tools = requestOptions.anthropicTools
  const conversation = anthropicConversation(messages)
  const usage = { input: 0, output: 0, cached: 0 }
  let content = ''
  let stopReason: string | undefined

  for (let iteration = 0; iteration < maxAnthropicToolIterations; iteration += 1) {
    const body = anthropicRequestBody(config.model, conversation, { stream: false, tools, maxTokens: requestOptions.anthropicMaxTokens })
    const response = await fetchAnthropic(config, body, apiKey, signal)
    const json = (await parseResponse(response, 'Anthropic', { modelName: config.model })) as AnthropicResponse
    mergeAnthropicUsage(usage, json.usage)
    const blocks = json.content ?? []
    const text = blocks.filter((block) => block.type === 'text' && block.text).map((block) => block.text).join('')
    content = content ? `${content}\n\n${text}` : text
    stopReason = json.stop_reason
    if (stopReason === 'tool_use' && tools?.length) {
      const toolResults = await runAnthropicToolCalls(blocks, tools, signal)
      if (toolResults.length === 0) break
      content = appendRefusedToolText(content, toolResults)
      const limited = iteration === maxAnthropicToolIterations - 1
      pushAnthropicToolResults(conversation, blocks, toolResults, limited)
      if (limited) {
        const finalText = await anthropicClosingText(config, conversation, apiKey, signal, requestOptions.anthropicMaxTokens, usage)
        content = content ? `${content}\n\n${finalText}` : finalText
        stopReason = 'tool_round_limit'
        break
      }
      continue
    }
    break
  }
  return anthropicAiResponse(content, usage, prompt, started, config.model, stopReason)
}

async function* streamAnthropic(
  config: ModelConfig,
  messages: ChatMessage[],
  apiKey: string | undefined,
  signal: AbortSignal | undefined,
  requestOptions: AiRequestOptions = {},
): AsyncGenerator<AiResponse, AiResponse, void> {
  const started = performance.now()
  const prompt = messages.map((message) => `${message.role}: ${contentWithTextAttachments(message)}`).join('\n')
  const tools = requestOptions.anthropicTools
  const conversation = anthropicConversation(messages)
  const usage = { input: 0, output: 0, cached: 0 }
  let content = ''
  let stopReason: string | undefined
  let firstYielded = false

  for (let iteration = 0; iteration < maxAnthropicToolIterations; iteration += 1) {
    const body = anthropicRequestBody(config.model, conversation, { stream: true, tools, maxTokens: requestOptions.anthropicMaxTokens })
    const response = await fetchAnthropic(config, body, apiKey, signal)
    if (!response.ok) throw await providerResponseError(response, 'Anthropic', { modelName: config.model })
    if (!response.body) {
      const fallback = await runAnthropic(config, messages, apiKey, signal, requestOptions)
      yield fallback
      return fallback
    }

    // Per-iteration assistant blocks (text + tool_use with accumulated JSON).
    const blocks = new Map<number, { type: string; id?: string; name?: string; text: string; partialJson: string }>()
    let iterationStopReason: string | undefined
    let textPrefixApplied = false

    for await (const parsed of readSseEvents(response)) {
      if (parsed.type === 'error') throw aiStreamError('Anthropic', parsed.message)
      if (parsed.type !== 'json') continue
      const event = parsed.value as AnthropicSseFrame
      if (!event || typeof event !== 'object') throw aiStreamError('Anthropic', 'The stream sent a chunk that is not JSON.')
      if (event.type === 'error') throw aiStreamError('Anthropic', event.error?.message ?? '')
      if (event.type === 'message_start') mergeAnthropicUsage(usage, event.message?.usage)
      if (event.type === 'message_delta') {
        mergeAnthropicUsage(usage, event.usage)
        if (event.delta?.stop_reason) iterationStopReason = event.delta.stop_reason
      }
      if (event.type === 'content_block_start' && typeof event.index === 'number') {
        blocks.set(event.index, {
          type: event.content_block?.type ?? 'text',
          ...(event.content_block?.id ? { id: event.content_block.id } : {}),
          ...(event.content_block?.name ? { name: event.content_block.name } : {}),
          text: '',
          partialJson: '',
        })
      }
      if (event.type === 'content_block_delta' && typeof event.index === 'number') {
        const block = blocks.get(event.index)
        const delta = event.delta
        if (!block || !delta) continue
        if (delta.type === 'text_delta' && delta.text) {
          if (!textPrefixApplied) {
            if (content) content += '\n\n'
            textPrefixApplied = true
          }
          block.text += delta.text
          content += delta.text
          firstYielded = true
          yield anthropicAiResponse(content, usage, prompt, started, config.model, undefined)
        }
        if (delta.type === 'input_json_delta' && delta.partial_json) block.partialJson += delta.partial_json
      }
    }

    // A stream that ends before message_delta carried its stop_reason was cut off (AI2's Anthropic twin).
    if (!iterationStopReason) throw aiIncompleteStreamError('Anthropic')
    stopReason = iterationStopReason
    if (stopReason === 'tool_use' && tools?.length) {
      const responseBlocks: AnthropicResponseBlock[] = Array.from(blocks.entries())
        .sort(([left], [right]) => left - right)
        .map(([, block]) => block.type === 'tool_use'
          ? { type: 'tool_use', id: block.id, name: block.name, input: parseAnthropicToolInput(block.partialJson) }
          : { type: 'text', text: block.text })
      const toolResults = await runAnthropicToolCalls(responseBlocks, tools, signal)
      if (toolResults.length === 0) break
      const previousContent = content
      content = appendRefusedToolText(content, toolResults)
      if (content !== previousContent) {
        firstYielded = true
        yield anthropicAiResponse(content, usage, prompt, started, config.model, undefined)
      }
      const limited = iteration === maxAnthropicToolIterations - 1
      pushAnthropicToolResults(conversation, responseBlocks, toolResults, limited)
      if (limited) {
        const finalText = await anthropicClosingText(config, conversation, apiKey, signal, requestOptions.anthropicMaxTokens, usage)
        if (finalText) {
          content = content ? `${content}\n\n${finalText}` : finalText
          firstYielded = true
          yield anthropicAiResponse(content, usage, prompt, started, config.model, 'tool_round_limit')
        }
        stopReason = 'tool_round_limit'
        break
      }
      continue
    }
    break
  }

  const finalResponse = anthropicAiResponse(content, usage, prompt, started, config.model, stopReason)
  if (!firstYielded) yield finalResponse
  return finalResponse
}

/** A tool payload of `{ ok: false, error }` is a refusal. The error string is what the transcript shows. */
function refusedToolError(output: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    // best-effort: model text that is not JSON is not a refused-tool error
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as { ok?: unknown; error?: unknown }
  if (record.ok !== false) return undefined
  return typeof record.error === 'string' ? record.error : ''
}

function appendRefusedToolText(content: string, results: AnthropicContentBlock[]): string {
  const lines = results.flatMap((block) => {
    if (block.type !== 'tool_result' || !block.is_error) return []
    const error = refusedToolError(block.content)
    return error ? [error] : []
  })
  if (lines.length === 0) return content
  const extra = lines.join('\n\n')
  return content ? `${content}\n\n${extra}` : extra
}

function limitToolResults(results: AnthropicContentBlock[], limited: boolean): AnthropicContentBlock[] {
  if (!limited) return results
  return [...results, { type: 'text', text: chatToolRoundLimitLine }]
}

function pushAnthropicToolResults(
  conversation: { messages: AnthropicMessage[] },
  blocks: AnthropicResponseBlock[],
  toolResults: AnthropicContentBlock[],
  limited: boolean,
) {
  conversation.messages.push(
    { role: 'assistant', content: anthropicAssistantBlocks(blocks) },
    { role: 'user', content: limitToolResults(toolResults, limited) },
  )
}

/** One non-streaming reply after the tool-round cap, with no tools attached. */
async function anthropicClosingText(
  config: ModelConfig,
  conversation: { system: string; messages: AnthropicMessage[] },
  apiKey: string | undefined,
  signal: AbortSignal | undefined,
  maxTokens: number | undefined,
  usage: { input: number; output: number; cached: number },
): Promise<string> {
  const body = anthropicRequestBody(config.model, conversation, { stream: false, maxTokens })
  const response = await fetchAnthropic(config, body, apiKey, signal)
  const json = (await parseResponse(response, 'Anthropic', { modelName: config.model })) as AnthropicResponse
  mergeAnthropicUsage(usage, json.usage)
  return (json.content ?? []).filter((block) => block.type === 'text' && block.text).map((block) => block.text).join('')
}

function parseAnthropicToolInput(partialJson: string): Record<string, unknown> {
  if (!partialJson.trim()) return {}
  try {
    const parsed = JSON.parse(partialJson) as unknown
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    // best-effort: partial model text that is not JSON is not a tool input
    return {}
  }
}

export const anthropicChatProvider: ChatProvider = {
  kinds: ['anthropic'],
  local: false,
  stream: ({ config, messages, apiKey, signal, options }) => streamAnthropic(config, messages, apiKey, signal, options ?? {}),
  complete: ({ config, messages, apiKey, signal, options }) => runAnthropic(config, messages, apiKey, signal, options ?? {}),
}
