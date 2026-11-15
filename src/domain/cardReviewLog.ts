import type { ReviewGrade } from './spacedRepetition'

/**
 * Append-only per-card review-history log (K9, PHASES-1-9-PLAN.md U4). Stored as a
 * JSON-encoded array in the card's `reviewLog` text field (src/domain/objectSchemas.ts) so it
 * round-trips through the same TOML file as every other card field, with no new storage owner.
 *
 * This is a plain history record, not the scheduling state itself: `cardScheduling.ts` owns the
 * live schedule (dueDate, fsrsStability, …). The log is never rewritten, truncated or filtered:
 * an append keeps every element the file holds (entries this version can't read too), and sync
 * merges two devices' logs as the union of their entries (merge strategy `log` in kinds/card.kind.toml,
 * src/domain/objectThreeWayMerge.ts).
 */
export interface CardReviewLogEntry {
  /** ISO instant the review was graded. */
  at: string
  grade: ReviewGrade
  /** Local calendar day (`todayKey`). Not an Anki day that rolls at 4am. Absent on rows written before this field. */
  day?: string
  /** Whole days since the previous review, the value the scheduler used. Absent on older rows. */
  elapsedDays?: number
}

const reviewGradeValues = new Set<ReviewGrade>(['again', 'hard', 'good', 'easy'])

function isCardReviewLogEntry(value: unknown): value is CardReviewLogEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return typeof entry.at === 'string' && reviewGradeValues.has(entry.grade as ReviewGrade)
}

/** The log as the file holds it: every element of the array, or unreadable (not a JSON array). */
type CardReviewLogRead = { readable: true; elements: unknown[] } | { readable: false }

function readCardReviewLog(raw: string | undefined): CardReviewLogRead {
  if (!raw?.trim()) return { readable: true, elements: [] }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? { readable: true, elements: parsed } : { readable: false }
  } catch {
    return { readable: false }
  }
}

/**
 * The review entries of a card's `reviewLog`: every element with a string `at` and a known
 * grade, whatever else it holds (any other member is ignored). An unreadable log has none.
 */
export function parseCardReviewLog(raw: string | undefined): CardReviewLogEntry[] {
  const read = readCardReviewLog(raw)
  return read.readable ? read.elements.filter(isCardReviewLogEntry) : []
}

/** What the refused review says (LR7): the notice carries Show Raw File as its button. */
export const cardReviewLogUnreadableMessage = 'This card\'s review history can\'t be read, so the review was not saved. Open the card\'s raw file (Show Raw File) to fix its reviewLog.'

/** Whether `error` is the refusal below, thrown here or carried by a mutation report's message (the write's `fromDisk`). */
export function isCardReviewLogUnreadable(error: unknown): boolean {
  return error instanceof Error && error.message === cardReviewLogUnreadableMessage
}

/** Whether the log already holds the review graded `grade` at `at` (the same review applied twice). */
export function cardReviewLogHas(raw: string | undefined, at: string, grade: ReviewGrade): boolean {
  return parseCardReviewLog(raw).some((entry) => entry.at === at && entry.grade === grade)
}

/** How many elements the log holds, before a new review is appended. Unreadable counts as 0. */
export function cardReviewLogElementCount(raw: string | undefined): number {
  const read = readCardReviewLog(raw)
  return read.readable ? read.elements.length : 0
}

/**
 * Appends one graded review to the log, returning the new serialized field value. Every element
 * the log held stays as it was; an unreadable log throws cardReviewLogUnreadableMessage.
 */
export function appendCardReviewLogEntry(raw: string | undefined, entry: CardReviewLogEntry): string {
  const read = readCardReviewLog(raw)
  if (!read.readable) throw new Error(cardReviewLogUnreadableMessage)
  return JSON.stringify([...read.elements, entry])
}
