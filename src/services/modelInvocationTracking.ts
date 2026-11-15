import type { ChatMessage, ModelConfig, UsageRecord } from '../domain/types'
import { createUsageRecord } from '../domain/usage'
import { estimateTokens } from './aiCore'
import { AiContextWindowError, type AiContextWindowMetadata, type AiRequestOptions, type AiResponse } from './ai'
import { errorMessage } from '../domain/errors'
import { serializableRequestOptions } from '../domain/modelResponseLog'
import { nowDate } from '../domain/dateKeys'

export type ModelInvocationSource =
  | 'chat'
  | 'chat-command'
  | 'chat-natural-task'
  | 'transcript-task-suggestions'
  | 'pairs'
  | 'eval'
  | 'model-comparison'

export interface ModelInvocationInput {
  source: ModelInvocationSource
  config: ModelConfig
  messages: ChatMessage[]
  requestOptions?: AiRequestOptions
  sessionId?: string
  taskId?: string
}

type Clock = {
  iso: () => string
  ms: () => number
}

export interface ActiveModelInvocation {
  finish: (response: AiResponse) => UsageRecord
  fail: (error: unknown) => UsageRecord
}

function defaultClock(): Clock {
  return {
    iso: () => nowDate().toISOString(),
    ms: () => performance.now(),
  }
}

function modelInvocationPrompt(messages: ChatMessage[]) {
  return messages.map((message) => `${message.role}: ${message.content}`).join('\n')
}

function contextWindowMetadata(input: ModelInvocationInput, response: AiResponse | null, error?: unknown): AiContextWindowMetadata | undefined {
  const fromResponse = response?.contextWindow
  const fromError = error instanceof AiContextWindowError ? error.contextWindow : undefined
  const metadata = fromResponse ?? fromError
  if (!metadata && input.config.provider !== 'ollama') return undefined
  const numCtx = metadata?.numCtx ?? input.requestOptions?.ollamaOptions?.num_ctx
  return {
    modelName: metadata?.modelName ?? input.config.model,
    ...(typeof numCtx === 'number' ? { numCtx } : {}),
    ...(metadata?.inputTokens !== undefined ? { inputTokens: metadata.inputTokens } : response?.inputTokens !== undefined ? { inputTokens: response.inputTokens } : {}),
    ...(metadata?.outputTokens !== undefined ? { outputTokens: metadata.outputTokens } : response?.outputTokens !== undefined ? { outputTokens: response.outputTokens } : {}),
    ...(metadata?.finishReason ? { finishReason: metadata.finishReason } : {}),
    reportedTruncation: Boolean(metadata?.reportedTruncation),
    reportedOverflow: Boolean(metadata?.reportedOverflow),
    contextExhausted: Boolean(metadata?.contextExhausted),
    contextTooLarge: Boolean(metadata?.contextTooLarge),
  }
}

export class ModelInvocationTracker {
  private openCount = 0
  private readonly clock: Clock

  constructor(clock: Clock = defaultClock()) {
    this.clock = clock
  }

  get openParallelRequests() {
    return this.openCount
  }

  begin(input: ModelInvocationInput): ActiveModelInvocation {
    const startedAt = this.clock.iso()
    const startedMs = this.clock.ms()
    const openParallelRequestsAtStart = this.openCount
    this.openCount += 1
    const openParallelRequestsPeak = this.openCount
    let finished = false
    let finishedRecord: UsageRecord | null = null

    const finishOnce = (response: AiResponse | null, status: UsageRecord['status'], error?: string, rawError?: unknown) => {
      if (finished && finishedRecord) return finishedRecord
      finished = true
      this.openCount = Math.max(0, this.openCount - 1)
      const completedAt = this.clock.iso()
      const durationMs = Math.max(0, Math.round(this.clock.ms() - startedMs))
      const prompt = modelInvocationPrompt(input.messages)
      const content = response?.content ?? ''
      finishedRecord = createUsageRecord({
        source: input.source,
        provider: input.config.provider,
        model: input.config.model,
        ...(input.config.baseUrl ? { baseUrl: input.config.baseUrl } : {}),
        inputTokens: response?.inputTokens ?? estimateTokens(prompt),
        outputTokens: status === 'ok' ? response?.outputTokens ?? estimateTokens(content) : 0,
        ...(response?.cachedTokens !== undefined ? { cachedTokens: response.cachedTokens } : {}),
        ...(response?.servedModel ? { servedModel: response.servedModel } : {}),
        latencyMs: response?.latencyMs ?? durationMs,
        durationMs,
        ...(response?.loadDurationMs !== undefined ? { loadDurationMs: response.loadDurationMs } : {}),
        ...(response?.promptEvalDurationMs !== undefined ? { promptEvalDurationMs: response.promptEvalDurationMs } : {}),
        ...(response?.evalDurationMs !== undefined ? { evalDurationMs: response.evalDurationMs } : {}),
        prompt,
        promptCharacters: prompt.length,
        response: content,
        responseCharacters: content.length,
        status,
        ...(error ? { error } : {}),
        startedAt,
        completedAt,
        openParallelRequestsAtStart,
        openParallelRequestsPeak,
        openParallelRequestsAtEnd: this.openCount,
        ...(serializableRequestOptions(input.requestOptions) ? { requestOptions: serializableRequestOptions(input.requestOptions) } : {}),
        ...(contextWindowMetadata(input, response, rawError) ? { contextWindow: contextWindowMetadata(input, response, rawError) as Record<string, unknown> } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
      })
      return finishedRecord
    }

    return {
      finish: (response) => finishOnce(response, 'ok'),
      fail: (error) => finishOnce(null, 'error', errorMessage(error), error),
    }
  }
}

export function usageRecordLogEntry(record: UsageRecord): Record<string, unknown> {
  return {
    event: 'model.invocation',
    id: record.id,
    source: record.source,
    provider: record.provider,
    model: record.model,
    baseUrl: record.baseUrl,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    cachedTokens: record.cachedTokens,
    latencyMs: record.latencyMs,
    durationMs: record.durationMs,
    loadDurationMs: record.loadDurationMs,
    promptEvalDurationMs: record.promptEvalDurationMs,
    evalDurationMs: record.evalDurationMs,
    promptCharacters: record.promptCharacters,
    responseCharacters: record.responseCharacters,
    status: record.status,
    error: record.error,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    openParallelRequestsAtStart: record.openParallelRequestsAtStart,
    openParallelRequestsPeak: record.openParallelRequestsPeak,
    openParallelRequestsAtEnd: record.openParallelRequestsAtEnd,
    requestOptions: record.requestOptions,
    contextWindow: record.contextWindow,
    sessionId: record.sessionId,
    taskId: record.taskId,
  }
}
