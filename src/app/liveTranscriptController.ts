import { followAbort, withTimeout } from '../domain/errors'
import { newTranscriptSuffix } from '../domain/transcriptText'
import { serialByKey, serialChain } from '../domain/keyedSerial'
import {
  liveTranscriptAudioUnavailableMaxChunkMs,
  liveTranscriptChunkSilenceMs,
  liveTranscriptMaxChunkMs,
  liveTranscriptSilenceThreshold,
} from './runtimeConfig'

export type LiveTranscriptChunk = {
  transcriptId: string
  /** The vault the recording writes to: its text is never appended into another. */
  vaultPath: string
  /** Names the chunk's kept audio when it fails (desktop "Retry transcription"). */
  retryId: string
  blob: Blob
  mimeType: string
  peak: number
}

/** `context.transcriptId` owns the chunk (desktop keeps a failed chunk's audio, named `retryId`, for its "Retry transcription"). */
type LiveTranscriptChunkTranscriber<Result> = (bytes: Uint8Array, mimeType: string, context: { transcriptId: string; retryId: string }) => Promise<Result>
type TimerHandle = ReturnType<typeof setTimeout>

export type LiveTranscriptChunkControllerDeps<Result> = {
  transcribe: LiveTranscriptChunkTranscriber<Result>
  accepted: (result: Result) => boolean
  resultText: (result: Result) => string
  resultReason: (result: Result) => string | undefined
  appendAccepted: (transcriptId: string, text: string, recognizedAt: number, vaultPath: string) => Promise<void> | void
  /** A chunk failed to transcribe: called in its append slot, so a placeholder lands where its text belongs. */
  appendFailed?: (chunk: LiveTranscriptChunk) => Promise<void> | void
  now: () => number
  audioLevelAvailable: () => boolean
  setTranscribing: (transcriptId: string, transcribing: boolean) => void
  setNotice: (transcriptId: string, notice: { kind: 'processing' | 'ignored' | 'error'; message: string }) => void
  reportError: (error: unknown) => void
}

export function shouldRotateLiveTranscriptSegment(options: { hasSound: boolean; silenceMs: number; chunkMs: number; audioLevelUnavailable?: boolean }) {
  const maxChunkMs = options.audioLevelUnavailable ? liveTranscriptAudioUnavailableMaxChunkMs : liveTranscriptMaxChunkMs
  return options.hasSound
    && (options.silenceMs >= liveTranscriptChunkSilenceMs || options.chunkMs >= maxChunkMs)
}

export class LiveTranscriptSegmentMeter {
  private chunkPeak = 0
  private hasSound = false
  private silenceStartedAt: number | null = null
  private readonly chunkStartedAt: number
  private readonly now: () => number

  constructor(
    chunkStartedAt: number,
    now: () => number,
  ) {
    this.chunkStartedAt = chunkStartedAt
    this.now = now
  }

  consumeSlice(slicePeak: number, audioLevelAvailable: boolean) {
    this.chunkPeak = Math.max(this.chunkPeak, slicePeak)
    const currentTime = this.now()
    const audioLevelUnavailable = !audioLevelAvailable
    const heardSound = audioLevelUnavailable || slicePeak >= liveTranscriptSilenceThreshold
    if (heardSound) {
      this.hasSound = true
      this.silenceStartedAt = null
    } else if (this.hasSound && this.silenceStartedAt == null) {
      this.silenceStartedAt = currentTime
    }
    const silenceMs = this.silenceStartedAt == null ? 0 : currentTime - this.silenceStartedAt
    const chunkMs = currentTime - this.chunkStartedAt
    return {
      chunkPeak: this.chunkPeak,
      hasSound: this.hasSound,
      shouldRotate: shouldRotateLiveTranscriptSegment({
        hasSound: this.hasSound,
        silenceMs,
        chunkMs,
        audioLevelUnavailable,
      }),
    }
  }
}

export class LiveTranscriptChunkController<Result> {
  private transcribingCount = 0
  private nativeQueue = serialChain()
  private appendChains = serialByKey()
  private readonly deps: LiveTranscriptChunkControllerDeps<Result>

  constructor(deps: LiveTranscriptChunkControllerDeps<Result>) {
    this.deps = deps
  }

  // Chunks may transcribe concurrently (non-native backends) or serially
  // (native), but they are always appended in recording order: the append
  // slot is reserved synchronously here, at enqueue time, and each slot waits
  // for the previous one before appending its own transcription.
  queue(chunk: LiveTranscriptChunk, options: { serializeTranscription: boolean }) {
    if (this.deps.audioLevelAvailable() && chunk.peak < liveTranscriptSilenceThreshold) {
      this.deps.setNotice(chunk.transcriptId, { kind: 'ignored', message: 'Skipped a quiet chunk.' })
      return
    }
    this.transcribingCount += 1
    this.deps.setTranscribing(chunk.transcriptId, true)
    this.deps.setNotice(chunk.transcriptId, { kind: 'processing', message: 'Processing the latest audio.' })

    const transcription = options.serializeTranscription
      ? this.nativeQueue.run(() => this.transcribe(chunk))
      : this.transcribe(chunk)

    const { transcriptId } = chunk
    void this.appendChains.run(transcriptId, async () => {
      try {
        let accepted: Awaited<typeof transcription>
        try {
          accepted = await transcription
        } catch (error) {
          await this.deps.appendFailed?.(chunk)
          throw error
        }
        if (accepted) await this.deps.appendAccepted(transcriptId, accepted.text, accepted.recognizedAt, chunk.vaultPath)
      } catch (error) {
        this.deps.setNotice(transcriptId, { kind: 'error', message: 'Live transcript failed.' })
        this.deps.reportError(error)
      } finally {
        this.transcribingCount = Math.max(0, this.transcribingCount - 1)
        this.deps.setTranscribing(transcriptId, this.transcribingCount > 0)
      }
    })
  }

  reset() {
    this.transcribingCount = 0
    this.deps.setTranscribing('', false)
  }

  /**
   * Waits until every queued chunk is transcribed and appended (a stop before a
   * quit or vault switch), at most `timeoutMs`; false when some are still running.
   */
  async drain(timeoutMs: number): Promise<boolean> {
    const deadline = this.deps.now() + timeoutMs
    for (;;) {
      if (this.appendChains.size() === 0) return true
      const left = deadline - this.deps.now()
      if (left <= 0) return false
      const signal = withTimeout(undefined, left)
      const settled = await new Promise<boolean>((resolve) => {
        const followed = followAbort(signal, () => resolve(false))
        void (async () => {
          try {
            await this.appendChains.drain()
          } catch {
            // best-effort: settled appends cannot fail the deadline wait
          }
          followed.stop()
          resolve(true)
        })()
      })
      if (!settled) return this.appendChains.size() === 0
    }
  }

  isTranscribing() {
    return this.transcribingCount > 0
  }

  private async transcribe(chunk: LiveTranscriptChunk): Promise<{ text: string; recognizedAt: number } | null> {
    const bytes = new Uint8Array(await chunk.blob.arrayBuffer())
    const result = await this.deps.transcribe(bytes, chunk.mimeType, { transcriptId: chunk.transcriptId, retryId: chunk.retryId })
    if (!this.deps.accepted(result)) {
      this.deps.setNotice(chunk.transcriptId, { kind: 'ignored', message: this.deps.resultReason(result) ?? 'Ignored low-confidence audio.' })
      return null
    }
    return { text: this.deps.resultText(result), recognizedAt: this.deps.now() }
  }
}

/** A native journal entry (iOS, E2): acknowledged once its text is saved. */
export type LiveStreamingJournalKey = { recordingId: string; segmentIndex: number }

export type LiveStreamingTranscriptSessionDeps = {
  // Commit finalized text into the transcript (appended verbatim; the append
  // pipeline also schedules task extraction). `journal` identifies the
  // native journal entry to acknowledge once the transcript is saved.
  commit: (transcriptId: string, text: string, recognizedAt: number, journal?: LiveStreamingJournalKey) => void
  /** A journaled final that adds no text (empty / already shown): acknowledge it right away. */
  acknowledge?: (journal: LiveStreamingJournalKey) => void
  // Report in-flight partial hypothesis text (display feedback only —
  // partials are never written into the transcript draft).
  partial: (transcriptId: string, text: string) => void
  now: () => number
}

// Accumulates streaming speech-recognition results for one live transcript.
//
// The native streaming recognizer emits growing partial hypotheses followed
// by a final result per recognition segment (it auto-restarts after each
// final). Finals replace partials: only finals are committed, so the
// transcript never contains re-joined per-chunk boundaries. A trailing
// partial is flushed as a commit when the session stops (or when the
// recognizer restarts after an error) so trailing words are not lost —
// the next final is deduped against that flushed partial only (whole-word
// overlap), because it may cover the same audio. Consecutive finals are
// disjoint and are never deduped, so repeated speech is preserved.
export class LiveStreamingTranscriptSession {
  private pendingPartial = ''
  private flushedPartial = ''
  private readonly transcriptId: string
  private readonly deps: LiveStreamingTranscriptSessionDeps

  constructor(transcriptId: string, deps: LiveStreamingTranscriptSessionDeps) {
    this.transcriptId = transcriptId
    this.deps = deps
  }

  handleResult(text: string, isFinal: boolean, journal?: LiveStreamingJournalKey) {
    const trimmed = text.trim()
    if (isFinal) {
      const hadPartial = this.pendingPartial.length > 0
      this.pendingPartial = ''
      const flushed = this.flushedPartial
      this.flushedPartial = ''
      const text = flushed ? newTranscriptSuffix(flushed, trimmed) : trimmed
      // The ghost text (live partial) is replaced by the committed final.
      if (hadPartial) this.deps.partial(this.transcriptId, '')
      if (text) this.deps.commit(this.transcriptId, text, this.deps.now(), journal)
      else if (journal) this.deps.acknowledge?.(journal)
      return
    }
    const changed = trimmed !== this.pendingPartial
    this.pendingPartial = trimmed
    // Empty volatile results clear the ghost text (SpeechAnalyzer).
    if (changed) this.deps.partial(this.transcriptId, trimmed)
  }

  handleError() {
    this.flushPending()
  }

  flushPending() {
    const pending = this.pendingPartial
    this.pendingPartial = ''
    if (!pending) return
    this.flushedPartial = pending
    this.deps.commit(this.transcriptId, pending, this.deps.now())
  }

  hasPendingPartial() {
    return this.pendingPartial.length > 0
  }
}

/** Debounces task extraction per transcript (APP-2): one transcript's new text never cancels another's pending run. */
export class LiveTaskSuggestionScheduler {
  private readonly timers = new Map<string, TimerHandle>()
  private readonly delayMs: number
  private readonly run: (transcriptId: string, transcript: string) => void

  constructor(options: {
    delayMs: number
    run: (transcriptId: string, transcript: string) => void
  }) {
    this.delayMs = options.delayMs
    this.run = options.run
  }

  schedule(transcriptId: string, transcript: string) {
    this.clear(transcriptId)
    this.timers.set(transcriptId, setTimeout(() => {
      this.timers.delete(transcriptId)
      this.run(transcriptId, transcript)
    }, this.delayMs))
  }

  /** Clears one transcript's pending run, or every one. */
  clear(transcriptId?: string) {
    for (const [id, timer] of this.timers) {
      if (transcriptId !== undefined && id !== transcriptId) continue
      clearTimeout(timer)
      this.timers.delete(id)
    }
  }
}
