/**
 * Listening durations shared by the walk builder and the Mac player. A unit without rendered audio is
 * read by the system voice at about 150 words a minute (400 ms a word, at least a second), the same
 * estimate the iOS core uses (`ListeningSegment.estimatedDurationMs` in ios/PoutineListeningCore).
 */
import type { ListeningChapter, ListeningSegment } from './types'

const SYSTEM_VOICE_MS_PER_WORD = 400
const MIN_ESTIMATE_MS = 1000

/** Spoken-word estimate for sentences read by the system voice. */
export function estimateSpeechMs(sentences: readonly string[]): number {
  const words = sentences.reduce((sum, sentence) => sum + sentence.split(/\s+/u).filter(Boolean).length, 0)
  return Math.max(MIN_ESTIMATE_MS, words * SYSTEM_VOICE_MS_PER_WORD)
}

/** The rendered duration, or the system-voice estimate. */
export function segmentDurationMs(segment: Pick<ListeningSegment, 'durationMs' | 'sentences'>): number {
  return segment.durationMs > 0 ? segment.durationMs : estimateSpeechMs(segment.sentences)
}

export function chapterDurationMs(chapter: Pick<ListeningChapter, 'segments'>): number {
  return chapter.segments.reduce((sum, segment) => sum + segmentDurationMs(segment), 0)
}
