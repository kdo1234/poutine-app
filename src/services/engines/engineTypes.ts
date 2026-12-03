/**
 * Engine abstractions for speech-to-text and LLM inference
 * (reports/tech-stt-local-models.md §5). One implementation per platform/runtime
 * (`apple-speechanalyzer`, `apple-sfspeech`, `whisperkit`, `apple-fm`,
 * `mlx-swift`, `ollama`, `openai-compatible`, …), chosen by capability
 * detection. Engines never own UI: availability, prepare (download/load) with
 * progress, streaming, unload and a memory estimate are all the "On-device
 * models" screen and the callers need.
 *
 * Stability: other slices implement these interfaces. Changes must be
 * additive (new optional members / union members), never breaking.
 */

import type { ChatStreamEvent } from '../chatProvider'
import { aiResponse, estimateTokens } from '../aiCore'
import { estimateLlmMemory, memoryFits, type EngineAvailability, type EngineAvailabilityState, type EngineMemoryEstimate } from '../../domain/engineMemory'

export { estimateLlmMemory, memoryFits, type EngineAvailability, type EngineAvailabilityState, type EngineMemoryEstimate }

// ---------------------------------------------------------------------------
// Shared

export type EnginePrepareProgress = {
  phase: 'download' | 'verify' | 'load'
  /** 0…1, or null when the runtime cannot tell. */
  fraction: number | null
  bytesCompleted?: number
  bytesTotal?: number
}

export type EnginePrepareOptions = {
  onProgress?: (progress: EnginePrepareProgress) => void
  signal?: AbortSignal
  /**
   * The user consented to an OS-managed download. Engines whose availability
   * reports `managedBySystem` must refuse to start a download without it.
   */
  consentToSystemDownload?: boolean
}

// ---------------------------------------------------------------------------
// Speech

type SpeechEngineId =
  | 'apple-speechanalyzer'
  | 'apple-sfspeech'
  | 'whisperkit'
  | 'mlx-whisper'
  | 'whisper-cpp'
  | 'distil-whisper'
  | 'canary'
  | 'granite-speech'
  | 'web-speech'
  | 'cloud-openai'
  | (string & {})

export type SpeechErrorCode =
  | 'permission-microphone'
  | 'permission-speech'
  | 'no-speech'
  | 'unsupported-locale'
  | 'asset-missing'
  | 'interrupted'
  | 'helper-crashed'
  | 'unknown'

type SpeechSegment = {
  text: string
  startMs?: number
  endMs?: number
  confidence?: number
}

export type SpeechStreamEvent =
  /** Live partial ("ghost text"); replaces the previous volatile text. */
  | { type: 'volatile'; text: string }
  /** Committed, punctuated text. */
  | ({ type: 'final' } & SpeechSegment)
  /** Input level 0…1 for meters. */
  | { type: 'level'; level: number }
  | { type: 'error'; message: string; fatal: boolean; code?: SpeechErrorCode }
  /** The stream finished after `stop()` flushed all finals (or after a fatal error). */
  | { type: 'end' }

export type SpeechStreamOptions = {
  /** BCP-47, e.g. `en-US`. Engine default when omitted. */
  language?: string
  /** Refuse any network recognition. */
  requireOnDevice?: boolean
  /** Emit `volatile` partials (default true). */
  partials?: boolean
  onEvent: (event: SpeechStreamEvent) => void
}

export type SpeechStreamHandle = {
  /** Stop capturing, flush remaining finals, then emit `end`. */
  stop(): Promise<void>
  /** Abort without flushing; emits `end`. */
  cancel(): Promise<void>
}

type SpeechTranscript = {
  text: string
  segments: SpeechSegment[]
  language?: string
}

export interface SpeechEngine {
  readonly id: SpeechEngineId
  readonly label: string
  /** Runs entirely on this device (no audio leaves it). */
  readonly local: boolean
  /** whisper.cpp's `whisper-cli`. Apple engines leave this unset. */
  readonly executable?: string | null
  availability(options?: { language?: string }): Promise<EngineAvailability>
  /** Download (with consent for OS assets) and load the model for a locale. */
  prepare(options: EnginePrepareOptions & { language?: string }): Promise<void>
  startStream(options: SpeechStreamOptions): Promise<SpeechStreamHandle>
  /** Batch transcription of an existing audio file; optional per engine. */
  transcribeFile?(path: string, options?: { language?: string; signal?: AbortSignal }): Promise<SpeechTranscript>
  unload(): Promise<void>
  /** Resident memory while loaded; null when the OS owns it / unknown. */
  estimateMemory(): EngineMemoryEstimate | null
}

// ---------------------------------------------------------------------------
// LLM

type LlmEngineId =
  | 'apple-fm'
  | 'mlx-swift'
  | 'ollama'
  | 'openai-compatible'
  | 'anthropic'
  | 'openai'
  | 'azure-openai'
  | (string & {})

export type LlmMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export type LlmStreamOptions = {
  modelId: string
  temperature?: number
  maxTokens?: number
  contextTokens?: number
  /** Ask for a JSON object response where the engine supports it. */
  json?: boolean
  signal?: AbortSignal
}

/** The reply so far as one chat stream event, for engines that meter nothing themselves. */
export function engineReply(text: string, startedAt: number): ChatStreamEvent {
  return aiResponse(text, 0, estimateTokens(text), Math.round(performance.now() - startedAt))
}

export interface LlmEngine {
  readonly id: LlmEngineId
  readonly label: string
  /** Inference happens on this device (a paired Mac over the LAN is not local). */
  readonly local: boolean
  availability(modelId?: string): Promise<EngineAvailability>
  prepare(modelId: string, options?: EnginePrepareOptions): Promise<void>
  /** Cumulative chat events as the reply grows; the last event is yielded and returned. */
  stream(messages: LlmMessage[], options: LlmStreamOptions): AsyncGenerator<ChatStreamEvent, ChatStreamEvent, void>
  /** Unload one model, or every model this engine holds when omitted. */
  unload(modelId?: string): Promise<void>
  estimateMemory(modelId: string, contextTokens: number): EngineMemoryEstimate | null
}
