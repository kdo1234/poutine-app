/**
 * "Retry transcription" (E2): a desktop optional engine (MLX Whisper /
 * whisper.cpp) that failed on a transcript chunk leaves the chunk's audio in
 * the temp retry dir (electron/transcriptionAudioFiles.ts, at most 7 days) and
 * a marker where the chunk was in the transcript. Retrying re-runs each failed
 * chunk oldest first and puts what it recovers at its marker; the audio is
 * discarded only once that text is saved (or the chunk held no speech). A
 * result rejected again (low confidence) keeps the audio and counts as failed.
 */

import { isNoSpeechTranscriptResult } from './appHelpers'
import { errorMessage } from '../domain/errors'
import { transcriptFailureText } from '../domain/transcriptQuality'
import { compareCodePoints } from '../domain/compareCodePoints'

export type FailedTranscription = { retryId: string; createdAt: string }
export type RetryTranscriptionResult = { text: string; accepted?: boolean; reason?: string }

export type RetryFailedTranscriptionsOutcome = { recovered: number; failed: number; error?: string }

export async function retryFailedTranscriptions(options: {
  items: FailedTranscription[]
  retry: (retryId: string) => Promise<RetryTranscriptionResult>
  /** Puts the text at the chunk's place (empty: removes the place); resolves once the transcript is saved. */
  place: (retryId: string, text: string) => Promise<void>
  /** Deletes the chunk's kept audio. */
  discard: (retryId: string) => Promise<unknown>
  /** Before each chunk: how many are done and how many there are (the Jobs entry's step). */
  onProgress: (done: number, total: number) => void
}): Promise<RetryFailedTranscriptionsOutcome> {
  const outcome: RetryFailedTranscriptionsOutcome = { recovered: 0, failed: 0 }
  const ordered = [...options.items].sort((left, right) => compareCodePoints(left.createdAt, right.createdAt))
  for (const [index, item] of ordered.entries()) {
    options.onProgress(index, ordered.length)
    try {
      const result = await options.retry(item.retryId)
      const noSpeech = isNoSpeechTranscriptResult(result)
      if (result.accepted === false && !noSpeech) throw new Error(transcriptFailureText(result.reason) || 'Ignored low-confidence transcript.')
      await options.place(item.retryId, noSpeech ? '' : result.text.trim())
      await options.discard(item.retryId)
      outcome.recovered += 1
    } catch (error) {
      outcome.failed += 1
      outcome.error ??= errorMessage(error)
    }
  }
  return outcome
}

export function failedTranscriptionSummary(count: number) {
  return `${count.toLocaleString()} audio ${count === 1 ? 'segment' : 'segments'} failed to transcribe.`
}
