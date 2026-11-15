export interface AiResponse {
  content: string
  inputTokens: number
  outputTokens: number
  cachedTokens?: number
  latencyMs: number
  loadDurationMs?: number
  promptEvalDurationMs?: number
  evalDurationMs?: number
  reasoningSummary?: string
  contextWindow?: AiContextWindowMetadata
  /** The exact model that answered, when the harness reports it (a coding agent's start-up line: "claude-opus-5-5"). */
  servedModel?: string
}

export interface AiContextWindowMetadata {
  modelName?: string
  numCtx?: number
  inputTokens?: number
  outputTokens?: number
  finishReason?: string
  reportedTruncation?: boolean
  /** The newest user message was cut to fit the on-device model's prompt budget (AI1). */
  promptTruncated?: boolean
  reportedOverflow?: boolean
  contextExhausted?: boolean
  contextTooLarge?: boolean
}
