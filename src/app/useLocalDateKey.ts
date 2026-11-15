import { useEffect, useState } from 'react'
import { localDateKeyInZone, msUntilNextZonedMidnight } from '../domain/dateDisplay'
import { localDateKeyForDayStart, msUntilNextLocalMidnight, nowDate } from '../domain/dateKeys'

/**
 * The user's local "today" as a `YYYY-MM-DD` key, rolling over at local midnight, or at
 * `dayStartHour` o'clock for a day that starts later (Learn's day starts at 4, LR13).
 *
 * A timer fires at the next local midnight; because timers are throttled or
 * suspended while the machine sleeps or the window is hidden, the key is also
 * re-read whenever the window regains focus or becomes visible.
 */
export function useLocalDateKey(options: { now?: () => Date; timeZone?: string; dayStartHour?: number } = {}): string {
  const { now = nowDate, timeZone, dayStartHour = 0 } = options
  const dayStart = (current: Date) => new Date(current.getTime() - dayStartHour * 3_600_000)
  const key = (current: Date) => timeZone ? localDateKeyInZone(dayStart(current), timeZone) : localDateKeyForDayStart(current, dayStartHour)
  const [today, setToday] = useState(() => key(now()))

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      const current = now()
      setToday(key(current))
      const wait = timeZone ? msUntilNextZonedMidnight(dayStart(current), timeZone) : msUntilNextLocalMidnight(current, dayStartHour)
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(refresh, wait + 50)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
    // `now` is a clock injection point for tests; a fresh closure each render must not re-arm the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeZone, dayStartHour])

  return today
}
