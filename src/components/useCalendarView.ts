import { useCallback, useState } from 'react'
import { calendarKindToggles, withCalendarFilter } from '../app/calendarKinds'
import type { CalendarFilterKey, CalendarFilters, CalendarMode } from '../app/types'
import { nowDate } from '../domain/dateKeys'

const defaultCalendarFilters: CalendarFilters = { kinds: calendarKindToggles(true), openTasksOnly: true }

/** A calendar list panel instance's own view: mode, item filters and shown month (APP-2). */
export type CalendarViewState = {
  mode: CalendarMode
  filters: CalendarFilters
  anchor: Date
}

export function useCalendarView() {
  const [calendarMode, setCalendarMode] = useState<CalendarMode>('calendar')
  const [calendarFilters, setCalendarFilters] = useState<CalendarFilters>(defaultCalendarFilters)
  const [calendarAnchor, setCalendarAnchor] = useState(() => nowDate())
  // Calendar list panel instances beyond the section's primary, by their state key
  // (src/app/listPanelInstances.ts): each keeps its own view; the primary keeps the one above.
  const [calendarViewByKey, setCalendarViewByKey] = useState<Record<string, CalendarViewState>>({})
  const [defaultInstanceAnchor] = useState(() => nowDate())

  function updateCalendarFilter(key: CalendarFilterKey, value: boolean) {
    setCalendarFilters((current) => withCalendarFilter(current, key, value))
  }

  const calendarViewForKey = useCallback((key: string): CalendarViewState => (
    calendarViewByKey[key] ?? { mode: 'calendar', filters: defaultCalendarFilters, anchor: defaultInstanceAnchor }
  ), [calendarViewByKey, defaultInstanceAnchor])

  const updateCalendarViewForKey = useCallback((key: string, patch: Partial<CalendarViewState>) => {
    setCalendarViewByKey((current) => ({
      ...current,
      [key]: { ...(current[key] ?? { mode: 'calendar', filters: defaultCalendarFilters, anchor: defaultInstanceAnchor }), ...patch },
    }))
  }, [defaultInstanceAnchor])

  function resetCalendarViewFilters() {
    setCalendarMode('calendar')
    setCalendarFilters(defaultCalendarFilters)
    setCalendarViewByKey({})
  }

  return {
    calendarMode,
    setCalendarMode,
    calendarFilters,
    setCalendarFilters,
    calendarAnchor,
    setCalendarAnchor,
    updateCalendarFilter,
    calendarViewForKey,
    updateCalendarViewForKey,
    resetCalendarViewFilters,
  }
}
