/**
 * audio:* rows of the IPC channel table. ipcComposition.ts spreads them into the
 * table main and the preload import at runtime.
 */
import type { TranscriptFailureReason } from '../domain/transcriptQuality'
import type { TranscriptBackend, TranscriptLanguage } from '../domain/types'
import { invoke, v } from './ipcContract'

export const audioIpcChannels = {
  // audio
  'audio:transcribe': invoke<{ text: string; accepted?: boolean; confidence?: number; reason?: TranscriptFailureReason }>()(v.bytes, v.string, v.optional(v.shape<{ backend?: TranscriptBackend; language?: TranscriptLanguage; requireOnDevice?: boolean; retryOwnerId?: string; retryId?: string }>()({
    backend: v.optional(v.literals<NonNullable<{ backend?: TranscriptBackend; language?: TranscriptLanguage; requireOnDevice?: boolean; retryOwnerId?: string; retryId?: string }['backend']>>()({ 'apple-speech': true, 'whisper-cpp': true, 'mlx-whisper': true, 'distil-whisper': true, canary: true, 'granite-speech': true })),
    language: v.optional(v.literals<NonNullable<{ backend?: TranscriptBackend; language?: TranscriptLanguage; requireOnDevice?: boolean; retryOwnerId?: string; retryId?: string }['language']>>()({ en: true, auto: true })),
    requireOnDevice: v.optional(v.boolean),
    retryOwnerId: v.optional(v.string),
    retryId: v.optional(v.string),
  }))),
  'audio:failedTranscriptions': invoke<Array<{ retryId: string; createdAt: string }>>()(v.string),
  'audio:retryTranscription': invoke<{ text: string; accepted?: boolean; confidence?: number; reason?: TranscriptFailureReason }>()(v.string),
  'audio:discardFailedTranscription': invoke<{ ok: true }>()(v.string),
} as const
