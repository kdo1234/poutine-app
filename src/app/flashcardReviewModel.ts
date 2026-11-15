import type { CardListRow } from '../services/readModel'
import { LEARN_CARD_SOURCE_ID_PREFIX } from '../learn/domain/studyIds'
import type { ReadModelView } from '../services/readModel/client/types'
import { queryReadModelListRows, readModelAnswerAvailability } from './readModelListRows'
import { learnDayKey } from '../domain/learnDayStart'

export const FLASHCARD_REVIEW_QUEUE_LIMIT = 200

/** All cards, only Learn cards (`sourceId` starts with `study_`), or only non-Learn cards. */
export type ReviewSourceFilter = 'all' | 'learn' | 'other'

function sourceIdFiltersFor(sourceFilter: ReviewSourceFilter) {
  if (sourceFilter === 'learn') return { sourceIdPrefix: LEARN_CARD_SOURCE_ID_PREFIX }
  if (sourceFilter === 'other') return { excludeSourceIdPrefix: LEARN_CARD_SOURCE_ID_PREFIX }
  return {}
}

/**
 * Read-model-backed flashcard queries. Due = dueDate <= today (or unset),
 * not suspended, not archived. All SQL stays behind the read-model owner via
 * the shared card.list query. `sourceFilter` backs the review panel's
 * All/Learn/Other segmented control (docs/learn-module-design.md §6).
 *
 * A review (src/domain/cardScheduling.ts) writes the
 * card's `dueDate` on every review, so "due" means one thing.
 * Learn cards for a concept the learner hasn't reached (no study object) are
 * never due (PLAN.md §14.2 M7): cards are only created once a concept is
 * done, and `reachedLearnCardsOnly` keeps that true for cards that arrive by
 * sync before their study object.
 *
 * Render-time helpers over a `ReadModelView` (empty while the answer loads; an
 * async caller runs them through `resolveReadModelView`).
 */
export function queryDueCardRows(
  readModel: ReadModelView | null | undefined,
  todayKey = learnDayKey(),
  limit = FLASHCARD_REVIEW_QUEUE_LIMIT,
  sourceFilter: ReviewSourceFilter = 'all',
): { rows: CardListRow[]; totalCount: number; error: string; loading?: boolean } {
  const result = queryReadModelListRows(readModel, {
    kind: 'card',
    filters: { archive: 'active', suspended: false, dueOnOrBefore: todayKey, notBuriedOn: todayKey, reachedLearnCardsOnly: true, ...sourceIdFiltersFor(sourceFilter) },
    sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'createdAt', direction: 'asc' }],
    limit,
  })
  return { rows: result.rows, totalCount: result.totalCount, error: result.error ?? '', ...(result.loading ? { loading: true } : {}) }
}

/**
 * Every reached, active, non-suspended Learn card, due or not: the pool a mixed-practice session
 * (PLAN.md §16.1 item 6) picks the weakest cards from.
 */
export function queryPracticeCardRows(
  readModel: ReadModelView | null | undefined,
  limit = FLASHCARD_REVIEW_QUEUE_LIMIT,
): { rows: CardListRow[]; error: string } {
  const result = queryReadModelListRows(readModel, {
    kind: 'card',
    filters: { archive: 'active', suspended: false, reachedLearnCardsOnly: true, ...sourceIdFiltersFor('learn') },
    sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'createdAt', direction: 'asc' }],
    limit,
  })
  return { rows: result.rows, error: result.error ?? '' }
}

/** Due-card count for badges and the command palette. Loading and a failed read are not zero. */
export type DueCardCountAnswer =
  | { availability: 'loading' }
  | { availability: 'rebuilding' | 'failed' }
  | { availability: 'ready'; count: number }

/**
 * Bounded count of due, non-suspended, active cards for badges/subtitles.
 * Loading and a failed read stay distinct from zero: 0 would read as "no cards due".
 */
export function queryDueCardCount(
  readModel: ReadModelView | null | undefined,
  todayKey = learnDayKey(),
): DueCardCountAnswer {
  const result = queryReadModelListRows(readModel, {
    kind: 'card',
    filters: { archive: 'active', suspended: false, dueOnOrBefore: todayKey, notBuriedOn: todayKey, reachedLearnCardsOnly: true },
    limit: 1,
  })
  const availability = readModelAnswerAvailability(result)
  return availability === 'ready' ? { availability, count: result.totalCount } : { availability }
}

/** Cards whose due day is exactly `dayKey` (not buried, not suspended). The summary's "Next due: N tomorrow". */
export function queryCardsDueOn(
  readModel: ReadModelView | null | undefined,
  dayKey: string,
): { totalCount: number; error: string; loading?: boolean } {
  const result = queryReadModelListRows(readModel, {
    kind: 'card',
    filters: { archive: 'active', suspended: false, dueOn: dayKey, notBuriedOn: dayKey, reachedLearnCardsOnly: true },
    limit: 1,
  })
  return { totalCount: result.totalCount, error: result.error ?? '', ...(result.loading ? { loading: true } : {}) }
}

/** The numeric badge. Loading and a failed read are null, so the badge does not say zero. */
export function dueFlashcardBadgeCount(count: number | null | DueCardCountAnswer | undefined): number | null {
  if (count == null || typeof count === 'number') return count ?? null
  return count.availability === 'ready' ? count.count : null
}
