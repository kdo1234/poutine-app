import { useMemo } from 'react'
import { useReadModelView } from './readModel/hooks'
import { learnDayStartHourStore } from '../services/appPreferenceStores'
import { useAppSetting } from './useAppSetting'
import { useLocalDateKey } from './useLocalDateKey'
import { queryDueCardCount, queryDueCardRows, type DueCardCountAnswer, type ReviewSourceFilter } from './flashcardReviewModel'

export type DueCards = {
  /** Every due card, whatever the filter (K8): the one number every badge shows. */
  count: DueCardCountAnswer
  /** The local day the answer is for. */
  todayKey: string
  /** The due queue under `filter` (the session's deck): rows, their total and the read state. */
  queue: ReturnType<typeof queryDueCardRows>
}

/**
 * ONE owner of "how many cards are due" (R22c core, LD-9, LD-11): the sidebar badge, the command
 * palette ("Review cards · 12 due"), the Learn panel's Review button and the Review panel all read
 * it, so their numbers agree. Every badge counts all due cards (K8); a deck filter narrows only the
 * session queue, and a surface that shows the filter says so ("12 due · 4 in this deck"). The day
 * rolls over when Learn's day starts, 4 in the morning (LR13, useLocalDateKey).
 */
export function useDueCards(filter: ReviewSourceFilter = 'all', queueLimit?: number): DueCards {
  const readModel = useReadModelView()
  const todayKey = useLocalDateKey({ dayStartHour: useAppSetting(learnDayStartHourStore) })
  return useMemo(() => ({
    count: queryDueCardCount(readModel, todayKey),
    todayKey,
    queue: queryDueCardRows(readModel, todayKey, queueLimit, filter),
  }), [readModel, todayKey, filter, queueLimit])
}

/** "12 due", or "12 due · 4 in this deck" when the filter narrows it; null while unknown. */
export function dueCardsLabel(due: Pick<DueCards, 'count' | 'queue'>, filter: ReviewSourceFilter): string | null {
  if (due.count.availability !== 'ready') return null
  const all = `${due.count.count} due`
  if (filter === 'all' || due.queue.loading || due.queue.error || due.queue.totalCount === due.count.count) return all
  return `${all} · ${due.queue.totalCount} in this deck`
}
