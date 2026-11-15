import { useCallback, useMemo } from 'react'
import { calendarEntriesByDateFrom } from '../domain/calendarModel'
import type { ReadModelView } from '../services/readModel/client/types'
import type {
  CalendarEntry, CalendarEntryOpener, CalendarFilters, CalendarItemKind, WorkspaceOpenMode, WorkspacePanel,
} from './types'
import type { ReadModelListAvailability } from './readModelListRows'
import { allCalendarIndexRowOptions, calendarMonthGridRange, calendarRangeHas, readCalendarRows, type CalendarDateRange } from './calendarIndexRows'
import { calendarEntriesFromRows } from './calendarEntries'
import { compareCodePoints } from '../domain/compareCodePoints'
import { weekStartStore } from '../services/appPreferenceStores'
import { useAppSetting } from './useAppSetting'

interface Deps {
  /** The window's mounted vault — calendar entries open scoped to it (Phase 8 D2). */
  sessionVaultId: string
  readModelView: ReadModelView | null | undefined
  workspaceSearchCalendar: string
  calendarFilters: CalendarFilters
  taskListToday: string
  /** The month the calendar shows: its grid's six weeks are the range read (READ-1). */
  calendarAnchor: Date
  openObjectPanel: (panel: Exclude<WorkspacePanel, { type: 'list' }>, mode?: WorkspaceOpenMode) => void
  setSelectedObjectId: (kind: CalendarItemKind, id: string) => void
}

/**
 * A calendar's entries over the read model for one search, set of item filters and month:
 * the bounded `calendarRows` read of the month grid's date range (READ-1), then each entry's
 * row by id. The section's primary calendar memoizes it (useCalendarMemos); a calendar list
 * panel instance runs it over its own search, filters and month (APP-2).
 */
export function calendarEntriesFromReadModel(
  readModelView: ReadModelView | null | undefined,
  input: { search: string; filters: CalendarFilters; range: CalendarDateRange; taskListToday: string; openEntry: CalendarEntryOpener },
) {
  const { search, filters, range, taskListToday } = input
  const rowQuery = { query: search, kinds: filters.kinds, openTasksOnly: filters.openTasksOnly }
  const { rows: calendarIndexRows, truncatedKinds, availability } = readCalendarRows(readModelView, rowQuery, range)
  const calendarEntries = calendarEntriesFromRows(readModelView, calendarIndexRows, taskListToday, input.openEntry)
  const calendarEntriesByDate = calendarEntriesByDateFrom(calendarEntries)
  const filteredCalendarDates = Object.entries(calendarEntriesByDate).sort(([a], [b]) => compareCodePoints(a, b))
  return { calendarIndexRows, calendarEntries, calendarEntriesByDate, filteredCalendarDates, truncatedKinds, availability }
}

/**
 * Wave 11: bundles calendar useMemo derivations + openCalendarEntry. The calendar reads one
 * date range — the month grid on screen — through the bounded `calendarRows` read (READ-1);
 * a day outside it (a day panel opened from elsewhere) reads that one day
 * (`calendarEntriesForDate`).
 */
export function useCalendarMemos(deps: Deps) {
  const {
    sessionVaultId, readModelView, workspaceSearchCalendar, calendarFilters,
    taskListToday, calendarAnchor,
    openObjectPanel, setSelectedObjectId,
  } = deps
  const anchorTime = calendarAnchor.getTime()
  // The grid's first column is the week start, so a Settings change moves the range read at once.
  const weekStart = useAppSetting(weekStartStore)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- anchorTime is the identity of calendarAnchor
  const calendarRange = useMemo(() => calendarMonthGridRange(calendarAnchor), [anchorTime, weekStart])

  const openCalendarEntry = useCallback<CalendarEntryOpener>((kind, id, mode) => {
    setSelectedObjectId(kind, id)
    openObjectPanel({ id: `${kind}:${id}`, vaultId: sessionVaultId, type: kind, [`${kind}Id`]: id } as unknown as Exclude<WorkspacePanel, { type: 'list' }>, mode)
  }, [openObjectPanel, sessionVaultId, setSelectedObjectId])

  const { calendarIndexRows, calendarEntries, calendarEntriesByDate, filteredCalendarDates, truncatedKinds, availability: calendarListAvailability } = useMemo(
    () => calendarEntriesFromReadModel(readModelView, {
      search: workspaceSearchCalendar,
      filters: calendarFilters,
      range: calendarRange,
      taskListToday,
      openEntry: openCalendarEntry,
    }),
    [calendarFilters, calendarRange, openCalendarEntry, readModelView, taskListToday, workspaceSearchCalendar],
  )

  /** The entries of any day: the month's when that month was not cut off, else that one day's read. */
  const calendarEntriesForDate = useCallback((date: string): { entries: CalendarEntry[]; availability: ReadModelListAvailability } => {
    // A day on an uncut month grid shares that read, including while it is still loading (READ-5).
    if (calendarRangeHas(calendarRange, date) && truncatedKinds.length === 0) {
      return { entries: calendarEntriesByDate[date] ?? [], availability: calendarListAvailability }
    }
    // A truncated month's day uses the same kind filters, open-tasks choice, and search as the checkboxes.
    // A day outside the grid still shows everything on that day.
    const onTruncatedGrid = calendarRangeHas(calendarRange, date)
    const day = readCalendarRows(readModelView, onTruncatedGrid ? {
      query: workspaceSearchCalendar,
      kinds: calendarFilters.kinds,
      openTasksOnly: calendarFilters.openTasksOnly,
    } : allCalendarIndexRowOptions, { from: date, to: date })
    const entries = calendarEntriesByDateFrom(calendarEntriesFromRows(readModelView, day.rows, taskListToday, openCalendarEntry))[date] ?? []
    return { entries, availability: day.availability }
  }, [calendarEntriesByDate, calendarFilters, calendarListAvailability, calendarRange, openCalendarEntry, readModelView, taskListToday, truncatedKinds, workspaceSearchCalendar])

  return {
    calendarIndexRows, openCalendarEntry, calendarEntries,
    calendarEntriesByDate, calendarEntriesForDate, filteredCalendarDates, calendarTruncatedKinds: truncatedKinds,
    calendarListAvailability,
  }
}
