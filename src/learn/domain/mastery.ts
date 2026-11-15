/**
 * Derives a concept's mastery state from its `study` record (if any) and
 * its Learn cards. See `docs/learn-module-design.md` §5.
 */

export type MasteryState = 'not-started' | 'in-progress' | 'done' | 'mastered'

export interface StudyRecordLike {
  state: 'in-progress' | 'done'
}

export interface CardLike {
  intervalDays: number
}

/** A concept is "mastered" once its study is done, it has at least one card, and every card's interval is >= 21 days. */
const MASTERED_INTERVAL_DAYS = 21

export function deriveMasteryState(study: StudyRecordLike | undefined, cards: readonly CardLike[]): MasteryState {
  if (!study) return 'not-started'
  if (study.state !== 'done') return 'in-progress'
  const isMastered = cards.length > 0 && cards.every((card) => card.intervalDays >= MASTERED_INTERVAL_DAYS)
  return isMastered ? 'mastered' : 'done'
}
