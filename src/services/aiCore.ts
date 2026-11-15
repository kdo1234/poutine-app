import type { AiContextWindowMetadata, AiResponse } from '../domain/aiResponse'
import type { CodingAgentRunChoice } from '../domain/codingAgentModels'
import { redactSecrets } from '../domain/httpClient'
import { errorMessage } from '../domain/errors'
import { ollamaChatNumCtx } from '../domain/ollamaContextBudget'
import { recordRuntimeBreadcrumb } from './runtimeDiagnostics'
import { catalogMemoryEstimate, onDeviceModelCatalog } from '../domain/onDeviceModels'
import { engineMemoryMarginBytes } from '../domain/limits'
import type { ChatAttachment, ChatMessage, ModelConfig } from '../domain/types'
import { catalogModelRoles, defaultOllamaBaseUrl, normalizedOllamaBaseUrl } from '../config/appConfig'
import { modelIncompleteText, modelNotFoundText, modelNotInstalledText, modelStreamErrorText } from '../domain/errorText/model'
import type { PoutineAppCommandId } from '../platform/appCommandTypes'
import { CodedError } from '../domain/errorText/errorCore'
import { serverUnreachableMessage } from '../domain/errorText/http'
import { isOfflineFor } from '../domain/networkReachability'

/**
 * The always-loaded half of the model client (src/services/ai.ts): request/response
 * types, errors, model-key and base-URL helpers, option presets and the mobile MLX
 * prompt/memory helpers. Direct provider calls live in modelRequest.ts. Coding
 * agents and the sandbox agent stay in aiProviders.ts, which ai.ts loads on the
 * first model call (startup bundle budget,
 * tests/perf/bundleBudget.perf.test.ts).
 */
export type AnthropicToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run: (input: Record<string, unknown>, signal?: AbortSignal) => Promise<string> | string
}

/** At most this many tool calls run in one model round (AI11). */
export const maxToolCallsPerRound = 16
export const tooManyToolCallsError = 'too many tool calls'

export { errorMessage }
export type { AiContextWindowMetadata, AiResponse }

export function aiResponse(
  content: string,
  inputTokens: number,
  outputTokens: number,
  latencyMs: number,
  extra: Omit<Partial<AiResponse>, 'content' | 'inputTokens' | 'outputTokens' | 'latencyMs'> = {},
): AiResponse {
  return {
    content,
    inputTokens,
    outputTokens,
    latencyMs,
    ...extra,
  }
}

/** Rough token count for text a provider did not meter: one token per 4 characters, rounded up. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export class AiContextWindowError extends Error {
  contextWindow: AiContextWindowMetadata

  constructor(message: string, contextWindow: AiContextWindowMetadata = {}) {
    super(message)
    this.name = 'AiContextWindowError'
    this.contextWindow = { ...contextWindow, contextTooLarge: true, reportedOverflow: true, contextExhausted: true }
  }
}

/**
 * A provider call that failed (M1, M2, AI2). `stream-error`: the stream carried an error after it
 * started; `incomplete`: the stream ended without its end marker; `request-failed`: a non-OK
 * response, its body mapped by providerErrorCause. The text that had arrived is not on the error: the
 * chat keeps it from the yielded chunks and marks the stored message interrupted.
 */
export type AiProviderErrorCode = 'stream-error' | 'incomplete' | 'request-failed' | 'model-not-installed' | 'model-not-found'

export class AiProviderError extends Error {
  readonly code: AiProviderErrorCode
  readonly provider: string
  readonly status?: number

  constructor(code: AiProviderErrorCode, message: string, options: { provider: string; status?: number }) {
    super(message)
    this.name = 'AiProviderError'
    this.code = code
    this.provider = options.provider
    if (options.status !== undefined) this.status = options.status
  }
}

/** Ollama answered that the model is not pulled (AI2); the Install offer belongs to the model availability owner (slot 71). */
export class ModelNotInstalledError extends AiProviderError {
  readonly model: string

  constructor(model: string, options: { provider: string; status?: number }) {
    super('model-not-installed', modelNotInstalledText(model, options.provider), options)
    this.name = 'ModelNotInstalledError'
    this.model = model
  }
}

/** The app command a typed model error offers as its fix (R14); the chat shows it as a button under the error. */
export type AiErrorAction = Extract<PoutineAppCommandId, 'chat.chooseModel'>

/** A saved reply's `error_action`, or null when it is not one the chat offers. */
export function aiErrorAction(value: unknown): AiErrorAction | null {
  return value === 'chat.chooseModel' ? value : null
}

/**
 * The provider has no model with this id (R14: `model_not_found`), say a stale or mistyped remote id. An
 * expected outcome, so it is typed and carries its fix: "Choose Model…" (`chat.chooseModel`).
 */
export class ModelNotFoundError extends AiProviderError {
  readonly model: string
  readonly action: AiErrorAction = 'chat.chooseModel'

  constructor(model: string, options: { provider: string; status?: number }) {
    super('model-not-found', modelNotFoundText(model, options.provider), options)
    this.name = 'ModelNotFoundError'
    this.model = model
  }
}

/** The error for a stream that carried `cause` after some text may have arrived. */
export function aiStreamError(provider: string, cause: string): AiProviderError {
  const text = cause.trim() || 'an unknown error'
  const causeText = /[.!?]$/u.test(text) ? text : `${text}.`
  return new AiProviderError('stream-error', modelStreamErrorText(provider, causeText), { provider })
}

/** The error for a stream that ended without its end marker (the connection or the server cut it off). */
export function aiIncompleteStreamError(provider: string): AiProviderError {
  return new AiProviderError('incomplete', modelIncompleteText(provider), { provider })
}

export { defaultOllamaBaseUrl }
export const defaultOllamaEmbeddingModel = catalogModelRoles.embedding
export const defaultTaskEvalModelRequestTimeoutMs = 300_000

/**
 * Per-request timeout for task-eval model calls. The product default is five minutes; a run
 * on a loaded machine or with a reasoning model can set VITE_POUTINE_EVAL_REQUEST_TIMEOUT_MS
 * (milliseconds) on the dev server that serves the eval harness. Invalid values are ignored.
 */
export function resolveTaskEvalModelRequestTimeoutMs(override: unknown): number {
  const value = typeof override === 'string' && override.trim() ? Number(override) : override
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : defaultTaskEvalModelRequestTimeoutMs
}

export const taskEvalModelRequestTimeoutMs = resolveTaskEvalModelRequestTimeoutMs(import.meta.env?.VITE_POUTINE_EVAL_REQUEST_TIMEOUT_MS)

export function modelSelectKey(model: Pick<ModelConfig, 'provider' | 'model'> & { baseUrl?: string }) {
  if (model.provider !== 'ollama') return `${model.provider}:${model.model}`
  return `ollama:${model.model}@${normalizedOllamaBaseUrl(model.baseUrl)}`
}

// `contextWindowKey` for an MLX chat is `mlx:${modelId}:${ctx}` (see `modelSelectKey`
// above); strip the leading provider tag and trailing context size to
// recover the model id for a per-model memory preflight.
export function mobileMlxModelIdFromContextWindowKey(contextWindowKey: string | undefined) {
  if (!contextWindowKey?.startsWith('mlx:')) return undefined
  const rest = contextWindowKey.slice('mlx:'.length)
  const lastColon = rest.lastIndexOf(':')
  return lastColon === -1 ? rest : rest.slice(0, lastColon)
}

// Lives in src/config/appConfig.ts next to defaultOllamaBaseUrl so domain modules
// (onDeviceModels) can normalize without importing a service (CH15 cycle break).
export { normalizedOllamaBaseUrl }

type ModelConfigBaseUrlInput = Pick<ModelConfig, 'provider' | 'model'> & { baseUrl?: string }

export function modelWithEffectiveOllamaBaseUrl<T extends ModelConfigBaseUrlInput>(model: T, ollamaBaseUrl?: string): T & { baseUrl?: string } {
  if (model.provider !== 'ollama') return model
  const inheritedBaseUrl = normalizedOllamaBaseUrl(ollamaBaseUrl)
  const explicitBaseUrl = typeof model.baseUrl === 'string' && model.baseUrl.trim() ? normalizedOllamaBaseUrl(model.baseUrl) : ''
  return {
    ...model,
    baseUrl: explicitBaseUrl || inheritedBaseUrl,
  }
}

export function modelForLocalSettings(model: ModelConfigBaseUrlInput, ollamaBaseUrl?: string): ModelConfig {
  if (model.provider !== 'ollama') return { provider: model.provider, model: model.model, ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}) }
  const inheritedBaseUrl = normalizedOllamaBaseUrl(ollamaBaseUrl)
  const explicitBaseUrl = typeof model.baseUrl === 'string' && model.baseUrl.trim() ? normalizedOllamaBaseUrl(model.baseUrl) : ''
  return {
    provider: 'ollama',
    model: model.model,
    ...(explicitBaseUrl && explicitBaseUrl !== inheritedBaseUrl ? { baseUrl: explicitBaseUrl } : {}),
  }
}

export type OllamaOptions = Partial<{
  temperature: number
  top_p: number
  top_k: number
  repeat_penalty: number
  num_ctx: number
  num_predict: number
  seed: number
  stop: string[]
}>
export type AiRequestOptions = {
  ollamaOptions?: OllamaOptions
  ollamaThink?: boolean
  mobileMlxMaxNewTokens?: number
  mobileMlxContextTokenLimit?: number
  /**
   * Native tool definitions for providers with first-class tool calling
   * (currently Anthropic). Ignored by other providers — Ollama keeps the
   * XML prompt-injection path.
   */
  anthropicTools?: AnthropicToolDefinition[]
  anthropicMaxTokens?: number
  /**
   * The coding agent's vault: the asking chat's (main runs it there, only when
   * this window has it mounted). Unset: the window's vault.
   */
  codingAgentVaultRoot?: string
  /** The asking chat's model and thinking level for this agent; '' each is the agent's default. */
  codingAgentRun?: CodingAgentRunChoice
  /** The asking chat: the agent's write approvals are drawn in that chat's panel. */
  codingAgentChatId?: string
}

export type OllamaInstalledModel = {
  name: string
  model: string
  digest?: string
  size?: number
  modifiedAt?: string
}

export type OllamaLoadedModel = {
  name: string
  model: string
  digest?: string
  size?: number
  sizeVram?: number
  expiresAt?: string
}

export type OllamaModelInventory = {
  baseUrl: string
  installed: OllamaInstalledModel[]
  loaded: OllamaLoadedModel[]
  checkedAt: string
  loadError?: string
}

/** A request that never got an answer (code `http.network-unreachable`, V9). Offline, the text says so. */
export class ServerConnectionError extends CodedError {
  server: string
  url: string

  constructor(server: string, url: string, cause: unknown) {
    super('http.network-unreachable', redactSecrets(serverUnreachableMessage({ server, url, cause: errorMessage(cause), offline: isOfflineFor(url) })), { cause })
    this.name = 'ServerConnectionError'
    this.server = server
    this.url = url
  }
}

export class MobileMlxOutOfMemoryError extends Error {
  memory: Record<string, unknown>

  constructor(memory: Record<string, unknown>) {
    super('Out of memory.')
    this.name = 'MobileMlxOutOfMemoryError'
    this.memory = memory
  }
}

export const mobileMlxMinimumAvailableMemoryBytes = 800 * 1024 * 1024

// Per-model floor: weights + KV(ctx) + overhead + margin, read from the same
// on-device model catalog (src/config/onDeviceModelCatalog.json, E1) the
// Settings → On-device models screen shows RAM estimates from — one source
// of truth instead of a second hardcoded table. Replaces a single fixed
// floor that under-protects larger models and over-protects smaller ones.
// A model id missing from the catalog (or missing a size) falls back to
// `mobileMlxMinimumAvailableMemoryBytes`.
export function mobileMlxMinimumAvailableMemoryBytesFor(modelId: string | undefined) {
  if (!modelId) return mobileMlxMinimumAvailableMemoryBytes
  const entry = onDeviceModelCatalog().find((candidate) => candidate.id === modelId && candidate.kind === 'llm')
  const estimate = entry ? catalogMemoryEstimate(entry) : null
  if (!estimate) return mobileMlxMinimumAvailableMemoryBytes
  return estimate.totalBytes + engineMemoryMarginBytes
}

export const ollamaOptionPresets = {
  // The chat's num_ctx is the one number its per-turn context budget derives from (AI3).
  chat: { temperature: 0.25, top_p: 0.9, top_k: 40, repeat_penalty: 1.05, num_ctx: ollamaChatNumCtx },
  structuredYaml: { temperature: 0.2, top_p: 0.85, top_k: 30, repeat_penalty: 1.05, num_ctx: 8192 },
  naturalText: { temperature: 0.65, top_p: 0.9, top_k: 50, repeat_penalty: 1.08, num_ctx: 8192 },
  promptWriting: { temperature: 0.6, top_p: 0.9, top_k: 60, repeat_penalty: 1.08, num_ctx: 12288 },
  deterministic: { temperature: 0, top_p: 1, top_k: 1, repeat_penalty: 1.02, num_ctx: 8192, num_predict: 1024 },
  warmup: { temperature: 0, top_p: 1, top_k: 1, repeat_penalty: 1, num_ctx: 2048, num_predict: 1 },
} satisfies Record<string, OllamaOptions>

function textFromAttachment(attachment: ChatAttachment) {
  if (attachment.text) return attachment.text
  if (attachment.image) return `[Attached image: ${attachment.name}${attachment.contentType ? ` (${attachment.contentType})` : ''}]`
  return `[Attached file: ${attachment.name}${attachment.contentType ? ` (${attachment.contentType})` : ''}]`
}

export function contentWithTextAttachments(message: ChatMessage) {
  const attachmentText = message.attachments?.map(textFromAttachment).filter(Boolean).join('\n\n') ?? ''
  return [message.content.trim(), attachmentText].filter(Boolean).join('\n\n')
}

export const mobileMlxGenerationDefaults = {
  contextTokenLimit: 2048,
  maxNewTokens: 256,
  chatMaxNewTokens: 512,
} as const

const estimatedCharactersPerToken = 4

export function flatPromptMessage(message: ChatMessage) {
  return `${message.role}: ${contentWithTextAttachments(message)}`
}

function isChatLikeMobileMlxRequest(messages: ChatMessage[], requestOptions: AiRequestOptions) {
  if (requestOptions.ollamaOptions === ollamaOptionPresets.chat) return true
  return messages.some((message) => message.role === 'assistant') || messages.length > 2
}

export function mobileMlxGenerationOptions(messages: ChatMessage[], requestOptions: AiRequestOptions = {}) {
  const contextTokenLimit = requestOptions.mobileMlxContextTokenLimit ?? mobileMlxGenerationDefaults.contextTokenLimit
  const maxNewTokens = requestOptions.mobileMlxMaxNewTokens
    ?? (isChatLikeMobileMlxRequest(messages, requestOptions)
      ? mobileMlxGenerationDefaults.chatMaxNewTokens
      : mobileMlxGenerationDefaults.maxNewTokens)
  return { contextTokenLimit, maxNewTokens }
}

/** One turn of the history the on-device model reads before the newest user message (AI1). */
export type MobileMlxChatMessage = { role: 'user' | 'assistant'; content: string }

/**
 * What the iOS MLX runtime is sent (AI1): the system text as the chat template's instructions,
 * the earlier turns as structured history, and the newest user message as the prompt, all
 * inside one token budget. `newestTruncated` is set when the newest message alone did not fit
 * and was cut with a visible marker; the chat then tells the user.
 */
export type MobileMlxPrompt = {
  instructions: string
  history: MobileMlxChatMessage[]
  prompt: string
  newestTruncated: boolean
  omittedMessages: number
  budgetCharacters: number
}

/** Chat-template tokens around the turns: a fixed part plus each message's role markers. */
export const mobileMlxTemplateOverhead = { baseTokens: 32, perMessageTokens: 8 } as const

/** The prompt budget in tokens: the context window less the reply reservation and the template overhead. */
export function mobileMlxPromptBudgetTokens(contextTokenLimit: number, maxNewTokens: number): number {
  return Math.max(64, contextTokenLimit - maxNewTokens - mobileMlxTemplateOverhead.baseTokens)
}

export function mobileMlxNewestTruncatedMarker(keptCharacters: number) {
  return `\n[Message shortened: the on-device model read only the first ${keptCharacters.toLocaleString('en-US')} characters.]`
}

const mobileMlxInstructionsTruncatedMarker = '\n[Instructions shortened to fit the on-device model.]'

function cutWithMarker(text: string, limit: number, marker: (kept: number) => string): string {
  if (text.length <= limit) return text
  let kept = Math.max(0, limit - marker(limit).length)
  kept = Math.max(0, limit - marker(kept).length)
  return `${text.slice(0, kept).trimEnd()}${marker(kept)}`
}

const MOBILE_MLX_CHAT_GENERATION: { contextTokenLimit: number; maxNewTokens: number } = { contextTokenLimit: mobileMlxGenerationDefaults.contextTokenLimit, maxNewTokens: mobileMlxGenerationDefaults.chatMaxNewTokens }

/**
 * Bounds the iOS MLX prompt (AI1): always keeps the system text and the newest user message,
 * reserving room for the reply. The newest message comes first: a long system prompt is cut to
 * what is left (keeping at least an eighth of the budget), so it can never push the question out;
 * a newest message over the rest of the budget is cut with a marker.
 * History is added newest-first while it fits.
 */
export function mobileMlxPrompt(
  messages: ChatMessage[],
  generation: { contextTokenLimit: number; maxNewTokens: number } = MOBILE_MLX_CHAT_GENERATION,
): MobileMlxPrompt {
  const budget = mobileMlxPromptBudgetTokens(generation.contextTokenLimit, generation.maxNewTokens) * estimatedCharactersPerToken
  const perMessage = mobileMlxTemplateOverhead.perMessageTokens * estimatedCharactersPerToken
  const system = messages.filter((message) => message.role === 'system').map(contentWithTextAttachments).filter(Boolean).join('\n\n')
  const turns = messages.filter((message): message is ChatMessage & { role: 'user' | 'assistant' } => message.role === 'user' || message.role === 'assistant')
  let newestIndex = -1
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]?.role === 'user') { newestIndex = i; break }
  }
  const newestTurn = turns[newestIndex]
  const newest = newestTurn ? contentWithTextAttachments(newestTurn) : ''
  // The system text keeps at least an eighth of the budget; the newest message may use the rest.
  const systemFloor = Math.min(system.length, Math.floor(budget / 8))
  const newestReserve = Math.min(newest.length, budget - systemFloor - 2 * perMessage) + perMessage
  const instructions = system ? cutWithMarker(system, Math.max(systemFloor, budget - newestReserve - perMessage), () => mobileMlxInstructionsTruncatedMarker) : ''
  const instructionsCost = instructions ? instructions.length + perMessage : 0
  const newestLimit = Math.max(0, budget - instructionsCost - perMessage)
  const prompt = cutWithMarker(newest, newestLimit, mobileMlxNewestTruncatedMarker)
  let remaining = budget - instructionsCost - prompt.length - perMessage
  const history: MobileMlxChatMessage[] = []
  let index = newestIndex - 1
  for (; index >= 0; index -= 1) {
    const turn = turns[index]
    if (!turn) continue
    const content = contentWithTextAttachments(turn)
    if (content.length + perMessage > remaining) break
    history.unshift({ role: turn.role, content })
    remaining -= content.length + perMessage
  }
  return {
    instructions,
    history,
    prompt,
    newestTruncated: prompt !== newest,
    omittedMessages: index + 1,
    budgetCharacters: budget,
  }
}

/** The characters a bounded prompt sends: instructions, history and the newest message. */
export function mobileMlxPromptCharacters(prompt: MobileMlxPrompt): number {
  return prompt.instructions.length + prompt.prompt.length + prompt.history.reduce((sum, message) => sum + message.content.length, 0)
}

export async function assertMobileMlxMemoryAvailable(
  diagnostics: { snapshotMemory(options?: { reason?: string }): Promise<Record<string, unknown>> },
  reason = 'mobile_mlx_preflight',
  modelId?: string,
) {
  const memory = await snapshotMobileMemory(diagnostics, reason)
  const availableMemoryBytes = mobileMlxAvailableMemoryBytes(memory)
  const minimumAvailableMemoryBytes = mobileMlxMinimumAvailableMemoryBytesFor(modelId)
  const ok = availableMemoryBytes === null || availableMemoryBytes >= minimumAvailableMemoryBytes
  recordRuntimeBreadcrumb({
    category: 'model',
    event: ok ? 'mobile_mlx_memory_preflight_ok' : 'mobile_mlx_memory_preflight_blocked',
    details: {
      memory,
      minimumAvailableMemoryBytes,
      modelId,
    },
  })
  if (!ok) throw new MobileMlxOutOfMemoryError(memory)
  return memory
}

export async function snapshotMobileMemory(
  diagnostics: { snapshotMemory(options?: { reason?: string }): Promise<Record<string, unknown>> },
  reason: string,
) {
  try {
    return await diagnostics.snapshotMemory({ reason })
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

export function mobileMlxAvailableMemoryBytes(memory: Record<string, unknown>) {
  return numericMemoryValue(memory.availableMemoryBytes)
}

function numericMemoryValue(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}
