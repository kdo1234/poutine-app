import { useMemo } from 'react'
import { queryReadModelListRows } from '../../app/readModelListRows'
import type { ReadModelView } from '../../services/readModel/client/types'
import { learnDayStartHour } from '../../domain/learnDayStart'
import { useLocalDateKey } from '../../app/useLocalDateKey'
import { activeDateSet, countsByDate, dailyStreak, EMPTY_DAY, type DailyStreak, type DayCounts } from './activityLog'

/** About ten years of days on a few devices. */
const LEARNDAY_QUERY_LIMIT = 20_000

export interface LearnActivity {
  byDate: Map<string, DayCounts>
  todayKey: string
  today: DayCounts
  streak: DailyStreak
}

/** Every device's `learnday` rows, summed per day, from one read-model query. `today` rolls over at the Learn-day boundary. */
export function useLearnActivity(readModel: ReadModelView | null | undefined): LearnActivity {
  const todayKey = useLocalDateKey({ dayStartHour: learnDayStartHour() })
  return useMemo(() => {
    const result = queryReadModelListRows(readModel, { kind: 'learnday', filters: { archive: 'active' }, limit: LEARNDAY_QUERY_LIMIT })
    const byDate = countsByDate(result.rows)
    return { byDate, todayKey, today: byDate.get(todayKey) ?? EMPTY_DAY, streak: dailyStreak(activeDateSet(byDate), todayKey) }
  }, [readModel, todayKey])
}
