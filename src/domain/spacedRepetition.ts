/**
 * Review grades and the due-day check for flashcards.
 *
 * The schedule is FSRS (src/domain/cardScheduling.ts). Day math is local
 * `YYYY-MM-DD` keys, so a card due today is due for the whole local day.
 */
import { addDaysToDateKey } from './dateKeys'

export type ReviewGrade = 'again' | 'hard' | 'good' | 'easy'

export const reviewGrades = ['again', 'hard', 'good', 'easy'] as const satisfies readonly ReviewGrade[]

export const reviewGradeQuality = {
  again: 0,
  hard: 3,
  good: 4,
  easy: 5,
} as const satisfies Record<ReviewGrade, number>

export const reviewGradeLabels = {
  again: 'Again',
  hard: 'Hard',
  good: 'Good',
  easy: 'Easy',
} as const satisfies Record<ReviewGrade, string>

/** "Good · 5 days" or "Good · 5 days (3)". No key hint on iPhone (LD-10). */
export function reviewGradeButtonLabel(grade: ReviewGrade, intervalDays: number | null, keyHint: number | null): string {
  const when = intervalDays == null ? '' : ` · ${intervalDays <= 0 ? 'today' : intervalDays === 1 ? '1 day' : `${intervalDays} days`}`
  const key = keyHint == null ? '' : ` (${keyHint})`
  return `${reviewGradeLabels[grade]}${when}${key}`
}

/** Keyboard 1-4 → grade, matching the review panel button order. */
export const reviewGradeForDigit = {
  1: 'again',
  2: 'hard',
  3: 'good',
  4: 'easy',
} as const satisfies Record<1 | 2 | 3 | 4, ReviewGrade>

export { addDaysToDateKey }

export interface CardScheduleFields {
  intervalDays: number
  repetitions: number
  dueDate: string
  suspended: boolean
}

/**
 * Due = dueDate <= today (lexicographic compare on day keys) and not
 * suspended. Cards with no due date yet are treated as due immediately.
 */
export function isCardDue(card: Pick<CardScheduleFields, 'dueDate' | 'suspended'>, todayKey: string): boolean {
  if (card.suspended) return false
  return !card.dueDate || card.dueDate <= todayKey
}


