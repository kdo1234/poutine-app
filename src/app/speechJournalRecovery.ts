/**
 * Background-recording durability (E2, iOS). The native speech plugin
 * journals every streaming final (PoutineSpeechCore SpeechTranscriptJournal:
 * app container, text only — audio is never kept) and tags the result event
 * with `recordingId` + `segmentIndex`. The web layer acknowledges a segment
 * once the transcript holding it is saved. If iOS kills the app while it
 * records in the background, finals the suspended web view never committed
 * are still in the journal; on the next launch/resume this module appends
 * them to their transcript and acknowledges them.
 *
 * Idempotency, keyed by recording id + segment index and kept in the vault:
 * every save that appends a journaled final also records, in the same
 * transcript file, the highest segment index of that recording now in the
 * text (`speechSegments`). A segment at or below it is already in the
 * transcript and is only acknowledged. A recording with no entry (a transcript
 * saved before this field existed) falls back to the text: segments whose
 * text already ends the transcript, compared in the form the append wrote
 * (`normalizeTranscriptNumbers`, whitespace collapsed), count as committed.
 * A recording that is still streaming, or has a save in flight, is left
 * waiting: its finals arrive or are acknowledged through the live path.
 */
import { normalizeTranscriptNumbers } from '../domain/transcriptText'
import { pushToMapList } from '../domain/mapList'
import { logRuntimeError } from '../services/logger'

export type SpeechJournalSegment = { recordingId: string; ownerId: string; index: number; text: string; recordedAt: number }
export type SpeechJournalKey = { recordingId: string; segmentIndex: number }

/** What recovery reads of a transcript: its text and the journal segments it already holds. */
type SpeechJournalTranscript = { text: string; speechSegments?: Readonly<Record<string, unknown>> }

/** The highest segment index of `recordingId` the transcript holds, or -1. */
export function committedSpeechSegment(speechSegments: Readonly<Record<string, unknown>> | undefined, recordingId: string) {
  const value = speechSegments?.[recordingId]
  return typeof value === 'number' && Number.isInteger(value) ? value : -1
}

/** `speechSegments` once `segmentIndex` of `recordingId` is in the text (never lowered). */
export function speechSegmentsWith(speechSegments: Readonly<Record<string, unknown>> | undefined, key: SpeechJournalKey): Record<string, unknown> {
  return { ...speechSegments, [key.recordingId]: Math.max(committedSpeechSegment(speechSegments, key.recordingId), key.segmentIndex) }
}

/** The form an appended segment takes in the transcript (appendLiveSegment), whitespace collapsed. */
const comparable = (text: string) => normalizeTranscriptNumbers(text.trim()).replace(/\s+/gu, ' ').trim()

/** How many leading segments already end the transcript (committed before a kill). */
function committedPrefixLength(transcript: string, segments: SpeechJournalSegment[]) {
  const tail = comparable(transcript)
  for (let count = segments.length; count > 0; count -= 1) {
    const joined = comparable(segments.slice(0, count).map((segment) => comparable(segment.text)).join(' '))
    if (joined && tail.endsWith(joined)) return count
  }
  return 0
}

export type SpeechJournalRecoveryDeps = {
  pending(): Promise<SpeechJournalSegment[]>
  acknowledge(recordingId: string, throughIndex: number): Promise<unknown>
  /** The transcript as saved (loaded, drafted or read from the vault), or null while it can't be read. */
  transcript(ownerId: string): Promise<SpeechJournalTranscript | null> | SpeechJournalTranscript | null
  /** Appends the segment and records its index in the same save; resolves once durable, rejects when not. */
  commit(ownerId: string, segment: SpeechJournalSegment): Promise<void>
  /** A recording streaming right now, or with a save in flight: left to the live path. */
  busy?(recordingId: string): boolean
}

export async function recoverSpeechJournal(deps: SpeechJournalRecoveryDeps) {
  const outcome = { recovered: 0, alreadyCommitted: 0, waiting: 0 }
  const byRecording = new Map<string, SpeechJournalSegment[]>()
  for (const segment of await deps.pending()) {
    pushToMapList(byRecording, segment.recordingId, segment)
  }
  for (const [recordingId, unsorted] of byRecording) {
    const segments = [...unsorted].sort((left, right) => left.index - right.index)
    const [firstSegment] = segments
    if (!firstSegment) continue
    const ownerId = firstSegment.ownerId
    const transcript = deps.busy?.(recordingId) ? null : await deps.transcript(ownerId)
    if (transcript === null || deps.busy?.(recordingId)) {
      outcome.waiting += segments.length
      continue
    }
    const marker = committedSpeechSegment(transcript.speechSegments, recordingId)
    const uncommitted = segments.filter((segment) => segment.index > marker)
    const skip = marker >= 0 ? 0 : committedPrefixLength(transcript.text, uncommitted)
    outcome.alreadyCommitted += segments.length - uncommitted.length + skip
    let committedThrough = Math.max(marker, skip > 0 ? (uncommitted[skip - 1]?.index ?? -1) : -1)
    for (const segment of uncommitted.slice(skip)) {
      try {
        await deps.commit(ownerId, segment)
      } catch (error) {
        logRuntimeError('speech.journal_commit_failed', error)
        break
      }
      committedThrough = segment.index
      outcome.recovered += 1
    }
    if (committedThrough < firstSegment.index) continue
    await deps.acknowledge(recordingId, committedThrough)
  }
  return outcome
}
