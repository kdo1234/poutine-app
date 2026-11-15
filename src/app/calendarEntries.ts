import { countLabel } from '../domain/listCounts'
import { formatLocalDate } from '../domain/dateDisplay'
import type { CalendarIndexRow } from '../domain/calendarModel'
import { calendarKinds } from './calendarKinds'
import { kindHook } from './kindHooks/kindHooks'
import type { CalendarEntryContext } from './kindHooks/kindHooks'
import { READ_MODEL_RELATED_LIST_LIMIT } from './readModelListRows'
import type { ReadModelView } from '../services/readModel/client/types'
import { uiHooks } from './kindHooks/uiHooks.generated'
import type { CalendarEntry, CalendarEntryOpener, CalendarItemKind } from './types'
import { joinMeta } from './uiText'

function entryOfKind<K extends CalendarItemKind>(kind: K, row: CalendarIndexRow, ctx: CalendarEntryContext) {
  return kindHook(uiHooks, kind, 'calendarEntry')(row, ctx)
}

/** A calendar entry per row, from its kind's own `calendarEntry` hook (KIND-2). A row whose read-model row is gone has none. */
export function buildCalendarEntries(rows: CalendarIndexRow[], ctx: CalendarEntryContext): CalendarEntry[] {
  return rows.map((row) => entryOfKind(row.kind, row, ctx)).filter((entry): entry is CalendarEntry => Boolean(entry))
}

/** The entries of `rows`, each hydrated from its kind's read-model row (each kind's `calendarRowsById`). */
export function calendarEntriesFromRows(view: ReadModelView | null | undefined, rows: CalendarIndexRow[], taskListToday: string, openEntry: CalendarEntryOpener): CalendarEntry[] {
  const rowsContext = { view, taskListToday, limit: READ_MODEL_RELATED_LIST_LIMIT }
  const rowsById = Object.fromEntries(calendarKinds.map((kind) => [kind, kindHook(uiHooks, kind, 'calendarRowsById')(rows, rowsContext)]))
  return buildCalendarEntries(rows, { rowsById: rowsById as CalendarEntryContext['rowsById'], taskListToday, openEntry })
}

/** A calendar day button's accessible name: "Sunday, October 25", then its summary when it has items. */
export function calendarDayLabel(date: Date, entries: CalendarEntry[]): string {
  const day = formatLocalDate(date, 'weekdayDate')
  return entries.length ? `${day}, ${calendarSummary(entries)}` : day
}

/** "3 tasks · 1 overdue · 2 notes": each dated kind's count (overdue after its kind's), in calendar order. */
export function calendarSummary(entries: CalendarEntry[]): string {
  return joinMeta(calendarKinds.flatMap((kind) => {
    const ofKind = entries.filter((entry) => entry.kind === kind)
    const overdueCount = ofKind.filter((entry) => entry.overdue).length
    return [countLabel(ofKind.length, kind), overdueCount ? `${overdueCount} overdue` : '']
  }))
}
