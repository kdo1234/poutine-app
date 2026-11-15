/**
 * One scheduler: FSRS. A review always writes the shared fields the rest of
 * Poutine reads — `dueDate`, `intervalDays`, `repetitions`, `lastReviewedAt` —
 * and the FSRS memory. `lapses` counts an Again on a card already in review
 * (leech detection, M4, K7).
 *
 * Pure and deterministic; day math uses local `YYYY-MM-DD` keys like
 * src/domain/spacedRepetition.ts.
 */
import { appendCardReviewLogEntry, cardReviewLogElementCount, cardReviewLogHas } from './cardReviewLog'
import { fnv1a32 } from './fnv1a'
import {
  fsrsGradeOutcomes,
  fsrsMemoryFromStored,
  fsrsRetrievability,
  type FsrsCardState,
  type FsrsGradeOutcomes,
  type FsrsMemory,
  type FsrsRating,
} from './fsrs'
import { addDaysToDateKey, type ReviewGrade } from './spacedRepetition'
import { daysBetween } from './dateDisplay'
import { learnDayKey } from './learnDayStart'
import { clamp } from './clamp'

/** A card missed this many times is a leech (M4): review offers to relearn its page instead. */
export const LEECH_LAPSES = 8

/** Intervals at or beyond this many days count as full recall for a card that has no FSRS state. */
const FULL_RECALL_INTERVAL_DAYS = 21

const reviewGradeFsrsRating = {
  again: 1,
  hard: 2,
  good: 3,
  easy: 4,
} as const satisfies Record<ReviewGrade, FsrsRating>

export interface CardMemoryFields {
  /** Present on a stored card. The fuzz seed is `fnv1a32(id:logLength)` before the review is appended. */
  id?: string
  intervalDays: number
  repetitions: number
  lastReviewedAt?: string
  lapses?: number
  fsrsStability?: number
  fsrsDifficulty?: number
  fsrsState?: string
  fsrsLastReview?: string
  /** Append-only review-history log (src/domain/cardReviewLog.ts); every review appends to it. */
  reviewLog?: string
  /** A leech (8 lapses) gains `leech`. */
  tags?: string[]
}

export interface CardSchedulePatch {
  intervalDays: number
  repetitions: number
  dueDate: string
  lastReviewedAt: string
  lapses: number
  reviewLog: string
  fsrsStability?: number
  fsrsDifficulty?: number
  fsrsState?: FsrsCardState
  fsrsLastReview?: string
  tags?: string[]
}

export function isLeechCard(card: Pick<CardMemoryFields, 'lapses'>): boolean {
  return (card.lapses ?? 0) >= LEECH_LAPSES
}

/** Adds the `leech` tag once lapses reach the leech line. Absent until then, so a review does not clear tags. */
export function leechTagPatch(tags: readonly string[] | undefined, lapses: number): { tags: string[] } | Record<string, never> {
  if (lapses < LEECH_LAPSES) return {}
  const current = tags ?? []
  return { tags: current.includes('leech') ? [...current] : [...current, 'leech'] }
}

/**
 * The interval `scheduleCardReview` would write for this grade today. A preview and the
 * saved review share that function, so the button matches the written interval (LD-4).
 */
export function reviewGradeIntervalDays(card: CardMemoryFields, grade: ReviewGrade, todayKey: string): number | null {
  const patch = scheduleCardReview(card, grade, { todayKey, reviewedAt: new Date('1970-01-01T00:00:00.000Z') })
  if (patch) return patch.intervalDays
  return cardFsrsGradeOutcomes(card, todayKey)[reviewGradeFsrsRating[grade]].intervalDays
}

/** Learn's day of an ISO instant ('' if missing or invalid). */
export function dateKeyForInstant(iso: string | undefined): string {
  // Stryker disable next-line ConditionalExpression: equivalent — new Date('') and new Date(undefined) are invalid dates, which return '' below
  if (!iso) return ''
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : learnDayKey(date)
}

const fsrsLiveStates = new Set(['learning', 'review', 'relearning'])

/**
 * The card's FSRS memory before this review (clamped to the model's range, FR38), the whole
 * days since it was last reviewed, and whether it was in review (a lapse counts only then, LR8).
 */
function previousFsrsMemory(card: CardMemoryFields, todayKey: string): { memory: FsrsMemory | null; elapsedDays: number; inReview: boolean } {
  const stored = fsrsMemoryFromStored(card.fsrsStability, card.fsrsDifficulty)
  // Stryker disable next-line StringLiteral: equivalent — any placeholder for a missing state is not a live state
  if (stored && fsrsLiveStates.has(card.fsrsState ?? '')) {
    const lastKey = dateKeyForInstant(card.fsrsLastReview || card.lastReviewedAt)
    return {
      memory: stored,
      elapsedDays: lastKey ? Math.max(0, daysBetween(lastKey, todayKey)) : Math.round(stored.stability),
      inReview: card.fsrsState === 'review',
    }
  }
  // Stryker disable next-line ObjectLiteral: equivalent — an undefined memory is a first review too, and its elapsedDays is never read
  return { memory: null, elapsedDays: 0, inReview: false }
}

/**
 * Every grade's FSRS outcome for the card today (Hard < Good < Easy, fsrsGradeOutcomes): the
 * one function a review and an interval preview both read, so a preview is the written interval.
 */
export function cardFsrsGradeOutcomes(card: CardMemoryFields, todayKey: string): FsrsGradeOutcomes {
  const { memory, elapsedDays, inReview } = previousFsrsMemory(card, todayKey)
  const seed = fnv1a32(`${card.id ?? ''}:${cardReviewLogElementCount(card.reviewLog)}`)
  return fsrsGradeOutcomes(memory, elapsedDays, undefined, undefined, { enabled: inReview, seed })
}

/** Whole days since the card's last review, from its FSRS memory. A device ahead or behind records its own today, so two clocks still name the same review. */
export function cardReviewElapsedDays(card: CardMemoryFields, todayKey: string): number {
  return previousFsrsMemory(card, todayKey).elapsedDays
}

/**
 * One graded review, reviewed at `reviewedAt` (the ONE instant of this
 * review, however often it is applied: a retried or re-applied write of the same review finds
 * its (at, grade) in the log and returns null, a no-op, LR6). The review is FSRS.
 * An unreadable review log throws cardReviewLogUnreadableMessage:
 * the review is refused, never written over the log (LR7).
 */
export function scheduleCardReview(
  card: CardMemoryFields,
  grade: ReviewGrade,
  options: { todayKey: string; reviewedAt: Date },
): CardSchedulePatch | null {
  const reviewedIso = options.reviewedAt.toISOString()
  if (cardReviewLogHas(card.reviewLog, reviewedIso, grade)) return null
  // Seed the fuzz from the log length before this review is appended, so the preview matches.
  const previous = previousFsrsMemory(card, options.todayKey)
  const elapsedDays = cardReviewElapsedDays(card, options.todayKey)
  const reviewLog = appendCardReviewLogEntry(card.reviewLog, {
    at: reviewedIso,
    grade,
    day: options.todayKey,
    elapsedDays,
  })
  // A lapse is forgetting a card that was in review: a new or learning card's Again is not one (LR8).
  const lapsesAfter = (inReview: boolean) => Math.max(0, Math.round(card.lapses ?? 0)) + (grade === 'again' && inReview ? 1 : 0)

  const rating = reviewGradeFsrsRating[grade]
  const { memory, inReview } = previous
  const next = cardFsrsGradeOutcomes(card, options.todayKey)[rating]
  const lapses = lapsesAfter(inReview)
  return {
    intervalDays: next.intervalDays,
    repetitions: rating === 1 ? 0 : Math.max(0, Math.round(card.repetitions)) + 1,
    dueDate: addDaysToDateKey(options.todayKey, next.intervalDays),
    lastReviewedAt: reviewedIso,
    lapses,
    reviewLog,
    ...leechTagPatch(card.tags, lapses),
    // Full precision (TOML writes the shortest round-trip number, LR9).
    fsrsStability: next.memory.stability,
    fsrsDifficulty: next.memory.difficulty,
    fsrsState: rating === 1 ? (memory ? 'relearning' : 'learning') : 'review',
    fsrsLastReview: reviewedIso,
  }
}

/**
 * How well a card is remembered today, 0…1 (M7's mastery gradient):
 * FSRS retrievability when the card has stability,
 * otherwise its interval as a fraction of `FULL_RECALL_INTERVAL_DAYS`.
 * A card never reviewed is 0.
 */
export function cardRecall(card: CardMemoryFields, todayKey: string): number {
  const stability = card.fsrsStability ?? 0
  if (stability > 0) {
    const lastKey = dateKeyForInstant(card.fsrsLastReview || card.lastReviewedAt)
    const elapsed = lastKey ? Math.max(0, daysBetween(lastKey, todayKey)) : 0
    return fsrsRetrievability(elapsed, stability)
  }
  if (card.repetitions <= 0 && !card.lastReviewedAt) return 0
  return clamp(card.intervalDays / FULL_RECALL_INTERVAL_DAYS, 0, 1)
}

/** Mean recall over a set of cards, or null when there are none. */
export function averageCardRecall(cards: readonly CardMemoryFields[], todayKey: string): number | null {
  if (cards.length === 0) return null
  return cards.reduce((sum, card) => sum + cardRecall(card, todayKey), 0) / cards.length
}

/**
 * "Memory strength" in days, for ordering the weakest cards first (M3):
 * FSRS stability, or 0 when the card has none.
 */
export function cardStrengthDays(card: CardMemoryFields): number {
  const stability = card.fsrsStability ?? 0
  return stability > 0 ? stability : 0
}
