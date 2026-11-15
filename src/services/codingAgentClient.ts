/**
 * Claude Code, GitHub Copilot, and OpenAI Codex as chat providers.
 * Which hosts may run each one is the driver descriptor, checked in the runs layer.
 * The renderer only starts a request when the coding-agent bridge exists.
 *
 * The Electron main process drives the official SDK in the asking chat's vault
 * (`vaultRoot`, else the window's vault; main refuses one the window has not
 * mounted). The renderer never spawns processes: it starts a request over the
 * platformApi bridge (`codingAgentStart`), receives stream-json lines as bridge
 * events (`onCodingAgentEvent`), and can abort via `codingAgentAbort`.
 *
 * This module owns the stream-json → AiResponse mapping (pure, unit-tested)
 * and the async-generator glue consumed by streamModel.
 */
import { platformApi } from '../platform/platformApi'
import type { CodingAgentProviderId } from '../platform/agentPlatformTypes'
import { codingAgentLabel, codingAgentPrompt, codingAgentUnavailableMessage } from '../domain/codingAgentHarness'
import { clearCodingAgentRunChat, sandboxAgentVaultRoot, setCodingAgentRunChat } from './agentRunContext'
import type { CodingAgentRunChoice } from '../domain/codingAgentModels'
import { streamAgentEvents } from './agentEventStream'
import type { ChatMessage } from '../domain/types'
import type { AiResponse } from './aiCore'
import { drainChatStream, type ChatProvider, type ChatRequest } from './chatProvider'
import { decodeJsonOrThrow, isPartialRecord } from '../domain/jsonDecode'
import { anthropicCacheTokens, anthropicUsageReportsCache } from './anthropicTokenUsage'
import { abortError } from '../domain/errors'
import { providerErrorText } from '../domain/errorText/model'

export type CodingAgentStreamState = {
  content: string
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  /** Set when a `result` line arrived (terminal). */
  finished: boolean
  /** Set when the `result` line reported an error. */
  errorMessage?: string
  /** The model the agent said it runs, from its start-up line. */
  servedModel?: string
}

export function createCodingAgentStreamState(): CodingAgentStreamState {
  return { content: '', inputTokens: 0, outputTokens: 0, cachedTokens: 0, finished: false }
}

type StreamJsonLine = {
  type?: string
  subtype?: string
  session_id?: string
  model?: string
  event?: {
    type?: string
    delta?: { type?: string; text?: string }
  }
  message?: {
    content?: Array<{ type?: string; name?: string; text?: string; input?: Record<string, unknown> }>
  }
  result?: string
  is_error?: boolean
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
}

/** Compact single-argument summary for a tool_use status line. */
export function codingAgentToolArgSummary(input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  for (const key of ['file_path', 'path', 'notebook_path', 'command', 'pattern', 'query', 'url', 'description', 'prompt']) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) {
      const text = value.trim().replace(/\s+/g, ' ')
      return text.length > 80 ? `${text.slice(0, 77)}…` : text
    }
  }
  return ''
}

/**
 * Apply one stream-json stdout line to the accumulating state. Returns true
 * when the visible content (or terminal state) changed and a new AiResponse
 * should be yielded. Unparseable lines are ignored (defensive: --verbose can
 * interleave non-JSON diagnostics on some CLI versions).
 */
export function applyCodingAgentLine(state: CodingAgentStreamState, line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return false
  let json: StreamJsonLine
  try {
    json = decodeJsonOrThrow(trimmed, isPartialRecord<StreamJsonLine>)
  } catch {
    // best-effort: a stream line that is not a record is skipped
    return false
  }
  switch (json.type) {
    case 'system': {
      // The start-up line names the model this run uses ("claude-opus-5-5"); the reply footer credits it.
      if (json.subtype === 'init' && typeof json.model === 'string' && json.model.trim()) state.servedModel = json.model.trim()
      return false
    }
    case 'stream_event': {
      // Partial assistant text (--include-partial-messages). Tool-input JSON
      // deltas and thinking deltas are intentionally ignored — tool calls are
      // surfaced as compact status lines from the complete assistant message.
      const delta = json.event?.type === 'content_block_delta' ? json.event.delta : undefined
      if (delta?.type === 'text_delta' && delta.text) {
        state.content += delta.text
        return true
      }
      return false
    }
    case 'assistant': {
      let changed = false
      for (const block of json.message?.content ?? []) {
        if (block.type !== 'tool_use' || !block.name) continue
        const summary = codingAgentToolArgSummary(block.input)
        const status = `⏺ ${block.name}(${summary})`
        state.content += `${state.content && !state.content.endsWith('\n') ? '\n\n' : state.content ? '\n' : ''}${status}\n\n`
        changed = true
      }
      return changed
    }
    case 'result': {
      state.finished = true
      if (json.usage) {
        state.inputTokens = json.usage.input_tokens ?? state.inputTokens
        state.outputTokens = json.usage.output_tokens ?? state.outputTokens
        if (anthropicUsageReportsCache(json.usage)) state.cachedTokens = anthropicCacheTokens(json.usage)
      }
      if (json.is_error || (json.subtype && json.subtype !== 'success')) {
        // An agent that passes its provider's JSON error body through shows that body's message, not the JSON.
        state.errorMessage = (typeof json.result === 'string' && json.result.trim())
          ? providerErrorText(json.result.trim())
          : `The coding agent finished with an error (${json.subtype ?? 'unknown'}).`
        return true
      }
      // Fallback: if no partial text streamed (older CLI without
      // --include-partial-messages support), use the final result text.
      if (typeof json.result === 'string' && !state.content.trim()) {
        state.content = json.result
      }
      return true
    }
    default:
      return false
  }
}

/** The AiResponse a finished agent stream state makes (the Python agent and the coding agents share it). */
export function codingAgentResponse(state: CodingAgentStreamState, started: number): AiResponse {
  return {
    content: state.content,
    inputTokens: state.inputTokens,
    outputTokens: state.outputTokens,
    ...(state.cachedTokens ? { cachedTokens: state.cachedTokens } : {}),
    ...(state.servedModel ? { servedModel: state.servedModel } : {}),
    latencyMs: Math.round(performance.now() - started),
  }
}

const defaultRunChoice: CodingAgentRunChoice = Object.freeze({ model: '', effort: '' })

/** Streams one coding-agent turn as the standard AiResponse async generator. */
export async function* streamCodingAgent(
  provider: CodingAgentProviderId,
  messages: ChatMessage[],
  vaultRoot: string | undefined,
  signal?: AbortSignal,
  choice: CodingAgentRunChoice = defaultRunChoice,
  chatId = '',
): AsyncGenerator<AiResponse, AiResponse, void> {
  const label = codingAgentLabel(provider)
  const api = platformApi()
  if (!api?.codingAgentStart || !api.onCodingAgentEvent) {
    throw new Error(codingAgentUnavailableMessage(provider, 'other'))
  }
  const root = vaultRoot?.trim() || sandboxAgentVaultRoot()
  if (!root) throw new Error(`Open a vault before using ${label}.`)
  const started = performance.now()
  const requestId = crypto.randomUUID()
  if (chatId) setCodingAgentRunChat(requestId, chatId)
  const state = createCodingAgentStreamState()
  const events = streamAgentEvents({
    requestId,
    subscribe: (listener) => api.onCodingAgentEvent!(listener),
    start: async () => {
      return api.codingAgentStart!({
        requestId,
        provider,
        prompt: codingAgentPrompt(messages),
        vaultRoot: root,
        ...(choice.model ? { model: choice.model } : {}),
        ...(choice.effort ? { effort: choice.effort } : {}),
      })
    },
    abort: () => { void api.codingAgentAbort?.(requestId) },
    abortError: () => abortError(`The ${codingAgentLabel(provider)} request was aborted.`),
    signal,
  })
  try {
    while (true) {
      const next = await events.next()
      if (next.done) {
        const exit = next.value
        if (state.finished && !state.errorMessage) return codingAgentResponse(state, started)
        if (state.errorMessage) throw new Error(state.errorMessage)
        throw new Error(exit.error?.trim()
          || `${label} exited unexpectedly (code ${exit.code ?? 'unknown'}).`)
      }
      if (applyCodingAgentLine(state, next.value)) {
        if (state.errorMessage) throw new Error(state.errorMessage)
        yield codingAgentResponse(state, started)
      }
    }
  } finally {
    // Stopping early (consumer return/throw) aborts the CLI child (streamAgentEvents).
    await events.return(undefined as never)
    clearCodingAgentRunChat(requestId)
  }
}

function codingAgentKind({ config }: ChatRequest): CodingAgentProviderId {
  if (config.provider === 'claude-code' || config.provider === 'copilot' || config.provider === 'codex') return config.provider
  throw new Error(`${config.provider} is not a coding agent.`)
}

/**
 * The coding agents as one chat provider. Main drives the SDK and the renderer
 * reads stream-json (AgentStreamEvent stays that transport); callers see only ChatStreamEvents.
 */
export const codingAgentChatProvider: ChatProvider = {
  kinds: ['claude-code', 'copilot', 'codex'],
  local: false,
  async *stream(request) {
    return yield* streamCodingAgent(codingAgentKind(request), request.messages, request.options?.codingAgentVaultRoot, request.signal, request.options?.codingAgentRun, request.options?.codingAgentChatId)
  },
  complete: (request) => drainChatStream(codingAgentChatProvider.stream(request)),
}
