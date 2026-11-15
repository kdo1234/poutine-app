import type { AiResponse } from './aiResponse'
import { isProviderKind } from './harnessRegistry'
import { modelOptionLabel } from './modelAvailability'
import { modelPickerLabel } from './modelPickerRows'
import type { ModelConfig, TranscriptTaskSuggestion, UsageRecord } from './types'

/** The non-content divider a /model switch leaves in the transcript ("Now using X from this message on"); the transcript renders it from this, there is no "Switched to" turn. */
export type ModelSwitchDivider = {
  provider: string
  model: string
  baseUrl?: string
  label: string
  /** True when the switch lands on a coding agent. No session is resumed, so the previous one is dropped. */
  sessionDropped?: boolean
  /** `(new ${label} session)`, set with `sessionDropped`. */
  sessionNote?: string
}

/** Divider sentence. The chat turn stays "This chat now uses …"; this text is metadata for the transcript. */
export function modelSwitchDividerText(divider: ModelSwitchDivider): string {
  const base = `Now using ${divider.label} · from this message on`
  return divider.sessionNote ? `${base} ${divider.sessionNote}` : base
}

/** The divider on a slash-command result, or null when that result is not a model switch. */
export function modelSwitchFromCommandResult(value: unknown): ModelSwitchDivider | null {
  if (typeof value !== 'object' || value === null) return null
  const divider = (value as { modelSwitch?: unknown }).modelSwitch
  if (typeof divider !== 'object' || divider === null) return null
  const row = divider as Record<string, unknown>
  if (typeof row.provider !== 'string' || typeof row.model !== 'string' || typeof row.label !== 'string' || !row.label) return null
  const baseUrl = typeof row.baseUrl === 'string' && row.baseUrl ? row.baseUrl : undefined
  const sessionNote = typeof row.sessionNote === 'string' && row.sessionNote ? row.sessionNote : undefined
  return {
    provider: row.provider,
    model: row.model,
    ...(baseUrl ? { baseUrl } : {}),
    label: row.label,
    ...(row.sessionDropped === true ? { sessionDropped: true } : {}),
    ...(sessionNote ? { sessionNote } : {}),
  }
}

export type AssistantCommandMetadata = { ok: boolean; command: string; message: string; modelSwitch?: ModelSwitchDivider }

/** The metadata a slash command's reply carries; a /model switch adds the divider. */
export function assistantCommandMetadata(command: string, result: { ok: boolean; content: string; modelSwitch?: ModelSwitchDivider }): AssistantCommandMetadata {
  return { ok: result.ok, command, message: result.content, ...(result.modelSwitch ? { modelSwitch: result.modelSwitch } : {}) }
}

export function modelResponseLog(record: UsageRecord) {
  return {
    id: record.id,
    source: record.source,
    provider: record.provider,
    model: record.model,
    base_url: record.baseUrl,
    input_tokens: record.inputTokens,
    output_tokens: record.outputTokens,
    latency_ms: record.latencyMs,
    duration_ms: record.durationMs,
    started_at: record.startedAt,
    completed_at: record.completedAt,
    open_parallel_requests_at_start: record.openParallelRequestsAtStart,
    open_parallel_requests_peak: record.openParallelRequestsPeak,
    open_parallel_requests_at_end: record.openParallelRequestsAtEnd,
    status: record.status,
    ...(record.cachedTokens !== undefined ? { cached_tokens: record.cachedTokens } : {}),
    ...(record.servedModel ? { served_model: record.servedModel } : {}),
    ...(record.loadDurationMs !== undefined ? { load_duration_ms: record.loadDurationMs } : {}),
    ...(record.promptEvalDurationMs !== undefined ? { prompt_eval_duration_ms: record.promptEvalDurationMs } : {}),
    ...(record.evalDurationMs !== undefined ? { eval_duration_ms: record.evalDurationMs } : {}),
    ...(record.promptCharacters !== undefined ? { prompt_characters: record.promptCharacters } : {}),
    ...(record.responseCharacters !== undefined ? { response_characters: record.responseCharacters } : {}),
    ...(record.requestOptions ? { request_options: record.requestOptions } : {}),
    ...(record.contextWindow ? { context_window: record.contextWindow } : {}),
    ...(record.error ? { error: record.error } : {}),
  }
}

/** The request options a log or a streamed preview may carry: the Ollama settings, never tool definitions or paths. */
export function serializableRequestOptions(options?: { ollamaOptions?: object; ollamaThink?: boolean }): Record<string, unknown> | undefined {
  if (!options?.ollamaOptions && typeof options?.ollamaThink !== 'boolean') return undefined
  return {
    ...(options.ollamaOptions ? { ollamaOptions: options.ollamaOptions } : {}),
    ...(typeof options.ollamaThink === 'boolean' ? { ollamaThink: options.ollamaThink } : {}),
  }
}

export function modelResponsePreview(config: ModelConfig, aiResponse: AiResponse, requestOptions?: { ollamaOptions?: object; ollamaThink?: boolean }) {
  return {
    provider: config.provider,
    model: config.model,
    ...(config.baseUrl ? { base_url: config.baseUrl } : {}),
    input_tokens: aiResponse.inputTokens,
    output_tokens: aiResponse.outputTokens,
    latency_ms: aiResponse.latencyMs,
    status: 'running',
    ...(aiResponse.cachedTokens !== undefined ? { cached_tokens: aiResponse.cachedTokens } : {}),
    ...(aiResponse.loadDurationMs !== undefined ? { load_duration_ms: aiResponse.loadDurationMs } : {}),
    ...(aiResponse.promptEvalDurationMs !== undefined ? { prompt_eval_duration_ms: aiResponse.promptEvalDurationMs } : {}),
    ...(aiResponse.evalDurationMs !== undefined ? { eval_duration_ms: aiResponse.evalDurationMs } : {}),
    ...(serializableRequestOptions(requestOptions) ? { request_options: serializableRequestOptions(requestOptions) } : {}),
    ...(aiResponse.contextWindow ? { context_window: aiResponse.contextWindow } : {}),
  }
}

export function assistantMessageMetadata(modelResponse?: unknown, reasoningSummary?: string, commandResult?: AssistantCommandMetadata, taskExtraction?: { suggestions: TranscriptTaskSuggestion[]; parseStatus: string }) {
  const custom = {
    ...(modelResponse ? { model_response: modelResponse } : {}),
    ...(reasoningSummary ? { reasoning_summary: reasoningSummary } : {}),
    ...(commandResult ? { command_result: commandResult } : {}),
    ...(taskExtraction ? { task_extraction: taskExtraction } : {}),
  }
  return Object.keys(custom).length > 0 ? { custom } : undefined
}

/**
 * "<harness · model>" for a reply's footer, from its saved `model_response` (B10): the settled label, with no
 * readiness status. '' when the record does not name a known provider and model.
 */
export function modelResponseAttribution(value: unknown): string {
  if (typeof value !== 'object' || value === null) return ''
  const record = value as Record<string, unknown>
  if (!isProviderKind(record.provider) || typeof record.model !== 'string' || !record.model) return ''
  const baseUrl = typeof record.base_url === 'string' ? record.base_url : undefined
  const model = { provider: record.provider, model: record.model, ...(baseUrl ? { baseUrl } : {}) }
  const label = modelPickerLabel(model, modelOptionLabel(model, []))
  // A harness that names its own model (Claude Code: "claude-opus-5-5") is credited with that version.
  const served = typeof record.served_model === 'string' ? record.served_model.trim() : ''
  return served && served !== record.model ? `${label} · ${served}` : label
}
