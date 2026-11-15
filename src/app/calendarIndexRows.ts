import type { CalendarIndexRow } from '../domain/calendarModel'
import { addDaysToDateKey, localDateFromKey, localDateKey } from '../domain/dateKeys'
import { objectSchemas } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import type { ReadModelView } from '../services/readModel/client/types'
import type { CalendarRowsArgs } from '../services/readModel/queries'
import type { ReadModelListKind } from '../services/readModel'
import type { CalendarIndexRowQueryInput, CalendarItemKind } from './types'
import { calendarKinds, calendarKindToggles } from './calendarKinds'
import { kindHookIfDeclared } from './kindHooks/kindHooks'
import { uiHooks } from './kindHooks/uiHooks.generated'
import { readModelSnapshotAvailability, type ReadModelListAvailability } from './readModelListRows'
import { monthGridDates } from './uiText'
import { compareCodePoints } from '../domain/compareCodePoints'

export const allCalendarIndexRowOptions: CalendarIndexRowQueryInput = {
  query: '',
  kinds: calendarKindToggles(true),
  openTasksOnly: false,
}

/** A range of local days, inclusive (`YYYY-MM-DD`). */
export type CalendarDateRange = { from: string; to: string }

/** The days the month grid of `anchor` shows (its six weeks, the edges of the next and previous month included). */
export function calendarMonthGridRange(anchor: Date): CalendarDateRange {
  const dates = monthGridDates(anchor)
  return { from: localDateKey(dates[0]), to: localDateKey(dates[dates.length - 1]) }
}

export function calendarRangeHas(range: CalendarDateRange, date: string) {
  return date >= range.from && date <= range.to
}

type CalendarReadModelKind = CalendarItemKind & ReadModelListKind

function calendarArchive(input: CalendarIndexRowQueryInput) {
  return input.archive ?? 'active'
}

/** The local midnight starting `day`, as the UTC instant timestamps are stored in (STORE-10). */
function localDayStartInstant(day: string) {
  const midnight = localDateFromKey(day)
  if (!midnight) throw new Error(`Not a calendar day: ${day}`)
  return midnight.toISOString()
}

/** The bounded read of one range (`calendarRows`): one statement per kind, the range in SQL (READ-1). */
function calendarRowsArgs(input: CalendarIndexRowQueryInput, range: CalendarDateRange): CalendarRowsArgs {
  return {
    from: range.from,
    to: range.to,
    fromInstant: localDayStartInstant(range.from),
    toInstant: localDayStartInstant(addDaysToDateKey(range.to, 1)),
    search: input.query,
    kinds: calendarKinds.filter((kind) => input.kinds[kind]).map((kind) => ({
      kind,
      filters: { archive: calendarArchive(input), ...kindHookIfDeclared(uiHooks, kind, 'calendarRowFilters')?.(input, {}) },
    })),
  }
}

/**
 * A row's calendar day from its date field (descriptor `[calendar] dateField`; KIND-2): a
 * date field is the day itself; a timestamp (a note's `createdAt`, a UTC instant) is the
 * local day of that instant — never its UTC day (STORE-5).
 */
function calendarRowDate(kind: CalendarReadModelKind, value: string): string | undefined {
  if (!value) return undefined
  const schema = objectSchemas[kind as ObjectKind]
  const type = schema.fields.find((field) => field.key === schema.calendar?.dateField)?.type
  if (type !== 'datetime') return value.slice(0, 10)
  const instant = new Date(value)
  return Number.isNaN(instant.getTime()) ? undefined : localDateKey(instant)
}

function indexRowsFromAnswer(
  rows: ReadonlyArray<{ kind: string; id: string; value: string }> | undefined,
  range: CalendarDateRange,
): CalendarIndexRow[] {
  const indexed: CalendarIndexRow[] = []
  for (const row of rows ?? []) {
    const date = calendarRowDate(row.kind as CalendarReadModelKind, row.value)
    if (date && calendarRangeHas(range, date)) indexed.push({ kind: row.kind as CalendarReadModelKind, id: row.id, date })
  }
  return indexed.sort((a, b) => compareCodePoints(a.date, b.date) || compareCodePoints(a.kind, b.kind) || compareCodePoints(a.id, b.id))
}

/**
 * One `calendarRows` read of `range`: the rows, and the kinds whose list stopped at the cap.
 * Callers that need both must use this, so the month is not read twice (READ-1).
 */
export function readCalendarRows(
  readModel: ReadModelView | null | undefined,
  input: CalendarIndexRowQueryInput,
  range: CalendarDateRange,
): { rows: CalendarIndexRow[]; truncatedKinds: ReadModelListKind[]; availability: ReadModelListAvailability } {
  const snapshot = readModel?.state('calendarRows', calendarRowsArgs(input, range))
  const availability = readModelSnapshotAvailability(snapshot)
  const answer = availability === 'ready' ? snapshot?.data : undefined
  return { rows: indexRowsFromAnswer(answer?.rows, range), truncatedKinds: answer?.truncatedKinds ?? [], availability }
}

/** The calendar's rows in `range`. A range that has not succeeded contributes none; render an empty range from `readCalendarRows` availability (READ-5). */
export function queryCalendarIndexRows(
  readModel: ReadModelView | null | undefined,
  input: CalendarIndexRowQueryInput,
  range: CalendarDateRange,
): CalendarIndexRow[] {
  return readCalendarRows(readModel, input, range).rows
}

/** Kinds whose calendar list was cut off at the per-kind cap (`truncatedKinds` on the same read). */
export function queryCalendarTruncatedKinds(
  readModel: ReadModelView | null | undefined,
  input: CalendarIndexRowQueryInput,
  range: CalendarDateRange,
): ReadModelListKind[] {
  return readCalendarRows(readModel, input, range).truncatedKinds
}

/** One day's rows and the kinds cut off at the cap (the day panel, the AI day tool). */
export function calendarRowsForDate(readModel: ReadModelView | null | undefined, date: string, archive?: CalendarIndexRowQueryInput['archive']) {
  return readCalendarRows(readModel, archive ? { ...allCalendarIndexRowOptions, archive } : allCalendarIndexRowOptions, { from: date, to: date })
}

/** One day's rows (the day panel, the AI day tool): a one-day range, never the whole vault. */
export function calendarIndexRowsForDate(readModel: ReadModelView | null | undefined, date: string): CalendarIndexRow[] {
  return calendarRowsForDate(readModel, date).rows
}
