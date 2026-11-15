import { followAbort, isAbortError, withTimeout } from '../domain/errors'
import type { ChatProvider } from './chatProvider'
import { mapConcurrent } from '../domain/concurrentMap'
import { providerErrorCause } from '../domain/errorText/model'
import { readNdjson } from '../domain/streamReaders'
import { isMobileBuild } from '../domain/mobileBuild'
import { assertCatalogModelFits } from '../domain/onDeviceModels'
import { hostSystemMemoryBytes } from '../platform/hostBridge'
import { createOllamaResidencyGuard, currentOllamaKeepAlive, ollamaResidencyGuardEnabled, type OllamaResidencyGuard } from './ollamaResidency'
import { isLanRemoteOllamaModel } from '../domain/modelAvailability'
import { pairedOllamaDeviceId } from '../domain/pairedOllama'
import type { ChatMessage, ModelConfig } from '../domain/types'
import { attachmentParts, base64OfDataUrl } from './attachmentParts'
import { aiIncompleteStreamError, aiResponse, aiStreamError, contentWithTextAttachments, errorMessage, estimateTokens, flatPromptMessage, ollamaOptionPresets, normalizedOllamaBaseUrl, taskEvalModelRequestTimeoutMs, type AiContextWindowMetadata, type AiRequestOptions, type AiResponse, type OllamaInstalledModel, type OllamaLoadedModel, type OllamaModelInventory, type OllamaOptions } from './aiCore'
import { compareText } from '../domain/appLocale'
import { fetchServer, localModelAnswerTimeoutMs, modelName, parseResponse, providerEndpoint, providerResponseError } from './modelRequestHttp'
import { nowDate } from '../domain/dateKeys'

type OllamaMessage = Pick<ChatMessage, 'role'> & { content: string; images?: string[] }

function ollamaMessages(messages: ChatMessage[]): OllamaMessage[] {
  return messages
    .filter((message) => ['system', 'user', 'assistant'].includes(message.role))
    .map((message) => {
      const { text, images } = attachmentParts(message)
      return {
        role: message.role,
        content: text,
        ...(images.length ? { images: images.map(base64OfDataUrl) } : {}),
      }
    })
}

function durationMs(value?: number) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value / 1_000_000) : undefined
}

type OllamaChatChunk = {
  message?: { content?: string; thinking?: string }
  done?: boolean
  error?: unknown
  done_reason?: string
  total_duration?: number
  load_duration?: number
  prompt_eval_count?: number
  prompt_eval_duration?: number
  eval_count?: number
  eval_duration?: number
}

export function reasoningSummaryFromOllamaThinking(thinking: string) {
  const length = thinking.trim().length
  if (length === 0) return undefined
  return [
    'The model produced a private reasoning stream while preparing this response.',
    'Poutine saved this summary instead of the raw reasoning.',
    `Private reasoning length: ${length.toLocaleString()} characters.`,
  ].join(' ')
}

function aiResponseFromOllamaJson(json: OllamaChatChunk, content: string, prompt: string, started: number, thinking = '', options: OllamaOptions = {}, modelName?: string): AiResponse {
  const reasoningSummary = reasoningSummaryFromOllamaThinking(thinking)
  const inputTokens = json.prompt_eval_count ?? estimateTokens(prompt)
  const outputTokens = json.eval_count ?? estimateTokens(content)
  const finishReason = json.done_reason
  const numCtx = options.num_ctx
  const contextWindow: AiContextWindowMetadata = {
    ...(modelName ? { modelName } : {}),
    ...(typeof numCtx === 'number' ? { numCtx } : {}),
    inputTokens,
    outputTokens,
    ...(finishReason ? { finishReason } : {}),
    reportedTruncation: finishReason === 'length',
    reportedOverflow: Boolean(finishReason && /context|overflow|exceed/i.test(finishReason)),
    contextExhausted: Boolean(typeof numCtx === 'number' && inputTokens >= numCtx || finishReason && /context|overflow|exceed/i.test(finishReason)),
    contextTooLarge: false,
  }
  return aiResponse(content, inputTokens, outputTokens, durationMs(json.total_duration) ?? Math.round(performance.now() - started), {
    ...(durationMs(json.load_duration) !== undefined ? { loadDurationMs: durationMs(json.load_duration) } : {}),
    ...(durationMs(json.prompt_eval_duration) !== undefined ? { promptEvalDurationMs: durationMs(json.prompt_eval_duration) } : {}),
    ...(durationMs(json.eval_duration) !== undefined ? { evalDurationMs: durationMs(json.eval_duration) } : {}),
    ...(reasoningSummary ? { reasoningSummary } : {}),
    contextWindow,
  })
}


export function normalizeOllamaBaseUrl(baseUrl?: string) {
  return normalizedOllamaBaseUrl(baseUrl)
}

export async function listOllamaModels(baseUrl?: string, signal?: AbortSignal): Promise<OllamaModelInventory> {
  const normalizedBaseUrl = normalizeOllamaBaseUrl(baseUrl)
  const tagsPromise = (async () => {
    return parseResponse(await fetchServer(providerEndpoint(normalizedBaseUrl, 'api/tags'), { signal }, 'Ollama', normalizedBaseUrl))
  })()
  const loadedPromise = (async () => {
    return parseResponse(await fetchServer(providerEndpoint(normalizedBaseUrl, 'api/ps'), { signal }, 'Ollama', normalizedBaseUrl))
  })()
  const [tagsResult, loadedResult] = await Promise.allSettled([tagsPromise, loadedPromise])

  if (tagsResult.status === 'rejected') {
    throw new Error(`Unable to list Ollama models at ${normalizedBaseUrl}: ${errorMessage(tagsResult.reason)}`)
  }

  const tags = tagsResult.value as { models?: Array<Record<string, unknown>> }
  const loadedJson = loadedResult.status === 'fulfilled'
    ? loadedResult.value as { models?: Array<Record<string, unknown>> }
    : { models: [] }
  const installed = (tags.models ?? [])
    .map((item) => {
      const model = ollamaInventoryModelBase(item)
      return model ? {
        ...model,
        ...(typeof item.modified_at === 'string' ? { modifiedAt: item.modified_at } : {}),
      } : null
    })
    .filter((item): item is OllamaInstalledModel => Boolean(item))
    .sort((left, right) => compareText(left.name, right.name))
  const loaded = (loadedJson.models ?? [])
    .map((item) => {
      const model = ollamaInventoryModelBase(item)
      return model ? {
        ...model,
        ...(typeof item.size_vram === 'number' && Number.isFinite(item.size_vram) ? { sizeVram: item.size_vram } : {}),
        ...(typeof item.expires_at === 'string' ? { expiresAt: item.expires_at } : {}),
      } : null
    })
    .filter((item): item is OllamaLoadedModel => Boolean(item))
    .sort((left, right) => compareText(left.name, right.name))

  return {
    baseUrl: normalizedBaseUrl,
    installed,
    loaded,
    checkedAt: nowDate().toISOString(),
    ...(loadedResult.status === 'rejected' ? { loadError: errorMessage(loadedResult.reason) } : {}),
  }
}

/**
 * J6-3: which of `names` the Ollama server at `baseUrl` says can embed: `/api/show` lists a
 * model's `capabilities`, and an embedding model has `embedding` (a chat model does not). A
 * model the server says nothing about (an older Ollama with no capabilities, or a failed show)
 * is kept, because the server cannot tell. Four shows at a time.
 */
export async function ollamaEmbeddingModelNames(names: readonly string[], baseUrl?: string, signal?: AbortSignal): Promise<string[]> {
  const embeds = await mapConcurrent(names, 4, async (name) => {
    const capabilities = await ollamaShowCapabilities(name, baseUrl, signal)
    return !capabilities || capabilities.includes('embedding')
  })
  return names.filter((_, index) => embeds[index])
}

/** `/api/show`'s `capabilities` for `name`, or null when the server can't say (an older Ollama, a failed show). */
async function ollamaShowCapabilities(name: string, baseUrl?: string, signal?: AbortSignal): Promise<unknown[] | null> {
  const normalizedBaseUrl = normalizeOllamaBaseUrl(baseUrl)
  try {
    const response = await fetchServer(providerEndpoint(normalizedBaseUrl, 'api/show'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name }),
      signal,
    }, 'Ollama', normalizedBaseUrl)
    const json = (await parseResponse(response, 'Ollama')) as { capabilities?: unknown }
    return Array.isArray(json.capabilities) ? json.capabilities : null
  } catch (error) {
    if (isAbortError(error)) throw error
    return null
  }
}

/**
 * Whether the Ollama server says `name` takes images (`/api/show` lists `vision` in its
 * `capabilities`; slice B `capabilities.input`), or null when it can't say: the caller then
 * treats the model as text only and says so.
 */
export async function ollamaModelTakesImages(name: string, baseUrl?: string, signal?: AbortSignal): Promise<boolean | null> {
  const capabilities = await ollamaShowCapabilities(name, baseUrl, signal)
  return capabilities ? capabilities.includes('vision') : null
}

/**
 * Ollama embeddings via POST /api/embed (raw fetch, same conventions as the
 * other Ollama endpoints). Returns one vector per input text, in order.
 */
export async function embedOllamaTexts(model: string, texts: readonly string[], baseUrl?: string, signal?: AbortSignal): Promise<number[][]> {
  if (!texts.length) return []
  assertOllamaBaseUrlReachableHere(baseUrl, isMobileBuild(),
    'Semantic search on iPhone or iPad embeds only through a paired Mac\'s shared Ollama, never a plain-HTTP Ollama address.')
  const normalizedBaseUrl = normalizeOllamaBaseUrl(baseUrl)
  const response = await fetchServer(providerEndpoint(normalizedBaseUrl, 'api/embed'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: texts, keep_alive: currentOllamaKeepAlive() }),
    signal,
  }, 'Ollama', normalizedBaseUrl)
  const json = (await parseResponse(response, 'Ollama')) as { embeddings?: unknown }
  const embeddings = Array.isArray(json.embeddings)
    ? json.embeddings.filter((vector): vector is number[] => Array.isArray(vector) && vector.every((value) => typeof value === 'number'))
    : []
  if (embeddings.length !== texts.length) {
    throw new Error(`Ollama embed returned ${embeddings.length} vectors for ${texts.length} inputs (model ${model}).`)
  }
  return embeddings
}

function ollamaInventoryModelBase(item: Record<string, unknown>) {
  const name = modelName(item)
  return name ? {
    name,
    model: name,
    ...(typeof item.digest === 'string' ? { digest: item.digest } : {}),
    ...(typeof item.size === 'number' && Number.isFinite(item.size) ? { size: item.size } : {}),
  } : null
}

// Hybrid-thinking Qwen3 models (qwen3, qwen3.6, qwen3.8…) on Ollama 0.34 answer "[]" in two
// tokens to the structured extraction prompt when think is false. They answer correctly with
// low thinking, which needs ~2.7k tokens per extraction, so the output cap is raised with it.
const hybridThinkingOllamaModel = /^qwen3(?::|\.|$)/i
const hybridThinkingMinPredict = 4096

function ollamaThinkingRequest(config: ModelConfig, requestOptions: AiRequestOptions) {
  const options = requestOptions.ollamaOptions
  if (requestOptions.ollamaThink !== false || !hybridThinkingOllamaModel.test(config.model)) {
    return { think: requestOptions.ollamaThink, options }
  }
  const numPredict = Math.max(options?.num_predict ?? 0, hybridThinkingMinPredict)
  return { think: 'low' as const, options: { ...options, num_predict: numPredict } }
}

function ollamaRequestBody(config: ModelConfig, messages: OllamaMessage[], stream: boolean, requestOptions: AiRequestOptions = {}) {
  const { think, options } = ollamaThinkingRequest(config, requestOptions)
  return {
    model: config.model,
    messages,
    stream,
    keep_alive: currentOllamaKeepAlive(),
    ...(think !== undefined ? { think } : {}),
    ...(options && Object.keys(options).length > 0 ? { options } : {}),
  }
}

let ollamaResidencyGuardInstance: OllamaResidencyGuard | null = null

/** Local Ollama loads weights on this Mac. A paired Mac's Ollama is the other machine's memory. */
export function assertLocalOllamaModelFits(config: ModelConfig) {
  if (isLanRemoteOllamaModel(config)) return
  assertCatalogModelFits(config.model, { platform: 'mac', totalBytes: hostSystemMemoryBytes() })
}

/**
 * Local Ollama never runs on iPhone/iPad; there only a paired Mac's shared Ollama is
 * reached, over the encrypted LAN relay (decision 8) — never a plain-HTTP Ollama address,
 * for chat or for semantic-search embeddings (which follow the same iPhone direct path).
 */
function assertOllamaBaseUrlReachableHere(baseUrl: string | undefined, isMobileBuild: boolean, refusal: string) {
  if (isMobileBuild && pairedOllamaDeviceId(baseUrl) === null) throw new Error(refusal)
}

export function assertOllamaReachableHere(config: ModelConfig, isMobileBuild: boolean) {
  if (config.provider !== 'ollama') return
  assertOllamaBaseUrlReachableHere(config.baseUrl, isMobileBuild, 'Ollama is not available on iPhone or iPad. Select an on-device MLX model in Settings.')
}

/** One chat model resident on this device's Ollama (ollamaResidency); off unless desktop enabled it. */
export async function ensureSingleResidentOllamaModel(model: string, baseUrl: string) {
  if (!ollamaResidencyGuardEnabled()) return
  ollamaResidencyGuardInstance ??= createOllamaResidencyGuard({
    listLoaded: async (url) => (await listOllamaModels(url)).loaded.map((entry) => entry.model || entry.name).filter(Boolean),
    unload: (loaded, url) => unloadOllamaModel({ provider: 'ollama', model: loaded, baseUrl: url }),
  })
  await ollamaResidencyGuardInstance.beforeRequest(model, baseUrl)
}

async function* streamOllama(config: ModelConfig, messages: ChatMessage[], signal: AbortSignal | undefined, requestOptions: AiRequestOptions): AsyncGenerator<AiResponse, AiResponse, void> {
  const started = performance.now()
  const prompt = messages.map((message) => `${message.role}: ${contentWithTextAttachments(message)}`).join('\n')
  const cleanMessages = ollamaMessages(messages)
  const baseUrl = normalizeOllamaBaseUrl(config.baseUrl)
  const effectiveOllamaOptions = requestOptions.ollamaOptions ?? ollamaOptionPresets.chat
  assertLocalOllamaModelFits(config)
  await ensureSingleResidentOllamaModel(config.model, baseUrl)
  const response = await fetchServer(providerEndpoint(baseUrl, 'api/chat'), {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ollamaRequestBody(config, cleanMessages, true, {
      ...requestOptions,
      ollamaOptions: effectiveOllamaOptions,
    })),
  }, 'Ollama', baseUrl, { answerTimeoutMs: localModelAnswerTimeoutMs })
  if (!response.ok) throw await providerResponseError(response, 'Ollama', { modelName: config.model, numCtx: effectiveOllamaOptions.num_ctx })
  if (!response.body) {
    const fallback = await requestOllama(config, messages, signal, requestOptions)
    yield fallback
    return fallback
  }

  let content = ''
  let thinking = ''
  let firstYielded = false

  for await (const event of readNdjson(response)) {
    if (event.type === 'error') throw aiStreamError('Ollama', event.message)
    if (event.type !== 'json') continue
    const chunk = event.value as OllamaChatChunk
    if (!chunk || typeof chunk !== 'object') throw aiStreamError('Ollama', 'The stream sent a chunk that is not JSON.')
    // An error line after the stream started (AI2, the Ollama twin of M1): never a finished reply.
    if (chunk.error) {
      throw aiStreamError('Ollama', providerErrorCause(JSON.stringify({ error: chunk.error }), 0))
    }
    const thinkingDelta = chunk.message?.thinking ?? ''
    if (thinkingDelta) thinking += thinkingDelta
    const delta = chunk.message?.content ?? ''
    if (delta || thinkingDelta) {
      content += delta
      firstYielded = true
      yield aiResponseFromOllamaJson(chunk, content, prompt, started, thinking, effectiveOllamaOptions, config.model)
    }
    if (chunk.done) {
      const finalResponse = aiResponseFromOllamaJson(chunk, content, prompt, started, thinking, effectiveOllamaOptions, config.model)
      if (!firstYielded) yield finalResponse
      return finalResponse
    }
  }

  // The stream ended without a `done` line: cut off, never a complete reply (AI2).
  throw aiIncompleteStreamError('Ollama')
}

export async function warmOllamaModel(config: ModelConfig, options: { timeoutMs?: number } = {}): Promise<void> {
  if (config.provider !== 'ollama') return
  assertLocalOllamaModelFits(config)
  await postOllamaJson(config, '/api/chat', {
    model: config.model,
    messages: [{ role: 'user', content: 'ping' }],
    stream: false,
    keep_alive: currentOllamaKeepAlive(),
    options: ollamaOptionPresets.warmup,
  }, options.timeoutMs ?? taskEvalModelRequestTimeoutMs)
}

export async function unloadOllamaModel(config: ModelConfig, options: { timeoutMs?: number } = {}): Promise<void> {
  if (config.provider !== 'ollama') return
  await postOllamaJson(config, '/api/generate', {
    model: config.model,
    stream: false,
    keep_alive: 0,
  }, options.timeoutMs ?? 30_000)
}

async function postOllamaJson(config: ModelConfig, path: string, body: Record<string, unknown>, timeoutMs: number): Promise<void> {
  const baseUrl = normalizeOllamaBaseUrl(config.baseUrl)
  const controller = new AbortController()
  // Stop listening when the request settles, so a later time limit does not abort a finished call.
  const followed = followAbort(withTimeout(undefined, timeoutMs), () => controller.abort())
  try {
    const response = await fetchServer(providerEndpoint(baseUrl, path), {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, 'Ollama', baseUrl)
    if (!response.ok) throw await providerResponseError(response, 'Ollama', { modelName: config.model })
  } finally {
    followed.stop()
  }
}

async function requestOllama(config: ModelConfig, messages: ChatMessage[], signal: AbortSignal | undefined, requestOptions: AiRequestOptions): Promise<AiResponse> {
  const started = performance.now()
  const prompt = messages.map(flatPromptMessage).join('\n')
  const cleanMessages = ollamaMessages(messages)
  const baseUrl = normalizeOllamaBaseUrl(config.baseUrl)
  const effectiveOllamaOptions = requestOptions.ollamaOptions ?? ollamaOptionPresets.chat
  assertLocalOllamaModelFits(config)
  await ensureSingleResidentOllamaModel(config.model, baseUrl)
  const response = await fetchServer(providerEndpoint(baseUrl, 'api/chat'), {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ollamaRequestBody(config, cleanMessages, false, {
      ...requestOptions,
      ollamaOptions: effectiveOllamaOptions,
    })),
  }, 'Ollama', baseUrl, { answerTimeoutMs: localModelAnswerTimeoutMs })
  const json = (await parseResponse(response, 'Ollama', { modelName: config.model, numCtx: effectiveOllamaOptions.num_ctx })) as OllamaChatChunk
  return aiResponseFromOllamaJson(json, json.message?.content ?? '', prompt, started, json.message?.thinking ?? '', effectiveOllamaOptions, config.model)
}

export const ollamaChatProvider: ChatProvider = {
  kinds: ['ollama'],
  local: true,
  stream: ({ config, messages, signal, options }) => streamOllama(config, messages, signal, options ?? {}),
  complete: ({ config, messages, signal, options }) => requestOllama(config, messages, signal, options ?? {}),
}
