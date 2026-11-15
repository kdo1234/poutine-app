import { appFirstWeekday, appLocale } from './appLocale'
import { pad2, addLocalDays, localDateFromKey, nowDate } from './dateKeys'
export type DateDisplayStyle = 'date' | 'dateTime' | 'dateTimeSeconds' | 'compactDateTime' | 'time' | 'weekdayDate' | 'compactWeekdayDate' | 'monthYear'

export function formatLocalDate(value: Date | string | number | undefined | null, style: DateDisplayStyle = 'date', now = nowDate()) {
  if (value == null || value === '') return ''
  const date = parseLocalDate(value)
  if (Number.isNaN(date.getTime())) return String(value)
  if (style === 'compactWeekdayDate') return formatCompactWeekdayDate(date)
  if (style === 'compactDateTime') return formatCompactDateTime(date)
  const relativeLabel = relativeCalendarLabel(date, now)
  if (relativeLabel && style === 'date') return relativeLabel
  if (relativeLabel && style === 'weekdayDate') return relativeLabel
  if (relativeLabel && style === 'dateTime') return `${relativeLabel}, ${formatTime(date)}`
  if (relativeLabel && style === 'dateTimeSeconds') return `${relativeLabel}, ${formatTime(date, true)}`
  return displayFormatter(optionsForStyle(style, date.getFullYear() !== now.getFullYear())).format(date)
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/** The one formatter per option set for the app locale (D3: a displayed date is one format() call). */
function displayFormatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const locale = appLocale()
  const key = `${locale} ${JSON.stringify(options)}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    formatters.set(key, formatter)
  }
  return formatter
}

export function formatLocalMessageTimestamp(value: Date, now = nowDate()) {
  return isSameLocalDate(value, now) ? formatLocalDate(value, 'time') : formatLocalDate(value, 'dateTime')
}

export function formatSidebarClock(value: Date) {
  return displayFormatter({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(value)
}

function isSameLocalDate(left: Date, right: Date) {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
}

function relativeCalendarLabel(date: Date, now: Date) {
  const day = startOfLocalDay(date)
  const today = startOfLocalDay(now)
  const diffDays = daysBetween(today, day)
  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Tomorrow'
  if (isSameCalendarWeek(day, today)) return weekdayName(day)
  if (isSameCalendarWeek(day, addLocalDays(today, 7))) return `Next ${weekdayName(day)}`
  return ''
}

/**
 * Whole local calendar days from `from` to `to`, negative when `to` is earlier (CH10: the one
 * days-between). A Date counts by its local day; a string is a `YYYY-MM-DD` key. DST-safe: local
 * midnights, rounded. 0 when either side is not a real day.
 */
export function daysBetween(from: Date | string, to: Date | string): number {
  const start = localDayStart(from)
  const end = localDayStart(to)
  if (!start || !end) return 0
  return Math.round((end.getTime() - start.getTime()) / 86_400_000)
}

function localDayStart(value: Date | string): Date | null {
  if (typeof value === 'string') return localDateFromKey(value)
  return Number.isNaN(value.getTime()) ? null : startOfLocalDay(value)
}

function startOfLocalDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function isSameCalendarWeek(left: Date, right: Date) {
  return startOfCalendarWeek(left).getTime() === startOfCalendarWeek(right).getTime()
}

function startOfCalendarWeek(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysSinceWeekStart(date))
}

/** Days from the app locale's first weekday back to `date` (0 on the first day of the week). */
export function daysSinceWeekStart(date: Date): number {
  return (date.getDay() - appFirstWeekday() + 7) % 7
}

function weekdayName(date: Date) {
  return displayFormatter({ weekday: 'long' }).format(date)
}

/** Long weekday name in the user's locale. */
export function formatWeekdayName(value: Date | string | number | undefined | null) {
  if (value == null || value === '') return ''
  const date = parseLocalDate(value)
  if (Number.isNaN(date.getTime())) return ''
  return weekdayName(date)
}

const weekdayHeadNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** The calendar grid's column heads, starting at the app's first weekday (Settings week start, else the locale's). */
export function weekdayHeads(): string[] {
  const first = appFirstWeekday()
  return weekdayHeadNames.map((_, index) => weekdayHeadNames[(first + index) % 7] ?? '')
}

/** The weekday `day` (`Date.getDay()` number, 0 Sunday) as a long name in the user's locale. */
export function formatWeekdayByIndex(day: number): string {
  return weekdayName(new Date(2024, 0, 7 + day))
}

/** A whole hour of the day (0 to 23) as the locale shows it: "4 AM" or "04". */
export function formatHourOfDay(hour: number): string {
  return displayFormatter({ hour: 'numeric' }).format(new Date(2024, 0, 1, hour))
}

function formatTime(date: Date, includeSeconds = false) {
  return displayFormatter({
    hour: 'numeric',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
  }).format(date)
}

function formatCompactWeekdayDate(date: Date) {
  return displayFormatter(optionsForStyle('compactWeekdayDate', true)).format(date)
}

function formatCompactDateTime(date: Date) {
  return displayFormatter({ weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(date)
}

function parseLocalDate(value: Date | string | number) {
  if (value instanceof Date) return value
  if (typeof value === 'number') return new Date(value)
  // Vault dates are ISO only (S21): a date key reads at local noon, a timestamp as written.
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) return new Date(`${value}T12:00:00`)
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(value) ? new Date(value) : new Date(Number.NaN)
}

function optionsForStyle(style: DateDisplayStyle, includeYear: boolean): Intl.DateTimeFormatOptions {
  if (style === 'time') {
    return {
      hour: 'numeric',
      minute: '2-digit',
    }
  }
  if (style === 'dateTime') {
    return {
      month: 'short',
      day: 'numeric',
      ...(includeYear ? { year: 'numeric' } : {}),
      hour: 'numeric',
      minute: '2-digit',
    }
  }
  if (style === 'dateTimeSeconds') {
    return {
      month: 'short',
      day: 'numeric',
      ...(includeYear ? { year: 'numeric' } : {}),
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    }
  }
  if (style === 'weekdayDate') {
    return {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      ...(includeYear ? { year: 'numeric' } : {}),
    }
  }
  if (style === 'compactWeekdayDate') {
    return {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: '2-digit',
    }
  }
  if (style === 'monthYear') {
    return {
      month: 'long',
      ...(includeYear ? { year: 'numeric' } : {}),
    }
  }
  return {
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
  }
}

/** Calendar parts of `date` in an IANA zone. Does not read the process time zone. */
function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? '0')
  const hour = value('hour')
  return { year: value('year'), month: value('month'), day: value('day'), hour: hour === 24 ? 0 : hour, minute: value('minute'), second: value('second') }
}

function zoneOffsetMs(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone)
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - date.getTime()
}

/** `YYYY-MM-DD` key of `date` in an IANA zone. */
export function localDateKeyInZone(date: Date, timeZone: string): string {
  const parts = zonedParts(date, timeZone)
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`
}

/** Milliseconds from `now` until the next midnight in an IANA zone (always > 0). */
export function msUntilNextZonedMidnight(now: Date, timeZone: string): number {
  const parts = zonedParts(now, timeZone)
  const utcGuess = Date.UTC(parts.year, parts.month - 1, parts.day + 1, 0, 0, 0)
  let instant = utcGuess - zoneOffsetMs(new Date(utcGuess), timeZone)
  instant = utcGuess - zoneOffsetMs(new Date(instant), timeZone)
  return Math.max(1, instant - now.getTime())
}
