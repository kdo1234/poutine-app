import { pad2, addDaysToDateKey, zonedDateParts, zonedWallTime } from './dateKeys'
import { errorMessage } from './errors.ts'

/**
 * Dependency-free 5-field cron expression parser and evaluator.
 *
 * Supported syntax:
 * - Five whitespace-separated fields: minute hour day-of-month month day-of-week.
 * - `*` wildcards, numeric values, ranges (`1-5`), steps (`1-30/5`, `x/15`), lists (`1,15,30`).
 * - Month names (`jan`-`dec`) and day names (`sun`-`sat`), case-insensitive.
 * - Day-of-week accepts 0-7 where both 0 and 7 mean Sunday.
 * - Keywords: `@hourly`, `@daily` (alias `@midnight`), `@weekly`, `@monthly`, `@yearly`/`@annually`.
 *
 * Standard cron day semantics (Vixie): a field that starts with a star (a lone
 * star or a star step) is unrestricted. When both day-of-month and day-of-week are
 * restricted, a date matches when EITHER field matches; otherwise both must
 * match.
 *
 * Time-zone note: with no zone, matching uses the machine's local time via
 * `Date` local accessors. A zone (the runner's) uses `formatToParts` hourCycle
 * `h23` (`dateKeys.ts`). A spring-forward gap fires at the same minute after
 * the gap. A fall-back hour is one slot (the earlier instant): after 1:00 on
 * the New York fall-back day, the next hour is 2:00 EST.
 */

type CronField = {
  /** Sorted unique allowed values for the field. */
  values: readonly number[]
  /** True when the source field starts with a star (a lone star or a star step): unrestricted for the day rule. */
  wildcard: boolean
}

export type CronSchedule = {
  minute: CronField
  hour: CronField
  dayOfMonth: CronField
  month: CronField
  dayOfWeek: CronField
}

const cronKeywords: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
}

const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

type FieldSpec = {
  label: string
  min: number
  max: number
  names?: readonly string[]
  nameOffset?: number
}

const fieldSpecs = [
  { label: 'minute', min: 0, max: 59 },
  { label: 'hour', min: 0, max: 23 },
  { label: 'day of month', min: 1, max: 31 },
  { label: 'month', min: 1, max: 12, names: monthNames, nameOffset: 1 },
  { label: 'day of week', min: 0, max: 7, names: dayNames, nameOffset: 0 },
] as const satisfies readonly FieldSpec[]

export function parseCronExpression(expression: string): CronSchedule {
  const trimmed = expression.trim().toLowerCase()
  if (!trimmed) throw new Error('Cron expression is empty.')
  const source = cronKeywords[trimmed] ?? trimmed
  if (source.startsWith('@')) throw new Error(`Unknown cron keyword: ${trimmed}`)
  const parts = source.split(/\s+/u)
  if (parts.length !== 5) throw new Error(`Cron expression must have 5 fields, got ${parts.length}.`)
  const [minute = '', hour = '', dayOfMonth = '', month = '', dayOfWeek = ''] = parts
  return {
    minute: parseField(minute, fieldSpecs[0]),
    hour: parseField(hour, fieldSpecs[1]),
    dayOfMonth: parseField(dayOfMonth, fieldSpecs[2]),
    month: parseField(month, fieldSpecs[3]),
    dayOfWeek: parseField(dayOfWeek, fieldSpecs[4]),
  }
}

/** Returns an empty string when valid, otherwise a human-readable error. */
/** Why a routine's When cannot run, or '' when it can: it parses (5 fields or a keyword) and some date matches it (LR15). */
export function validateCronExpression(expression: string): string {
  try {
    return cronNeverRuns(parseCronExpression(expression)) ? 'This schedule never runs: no month has that day.' : ''
  } catch (error) {
    return errorMessage(error)
  }
}

/** Each month's longest length (February in a leap year). */
const longestMonthDays = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/**
 * True when no date ever matches (LR15: `0 0 30 2 *` parses, but February has no 30th). Only a
 * restricted day of month with an unrestricted day of week can miss: a restricted day of week
 * matches every week, under the AND rule and the OR rule alike.
 */
export function cronNeverRuns(schedule: CronSchedule): boolean {
  if (schedule.dayOfMonth.wildcard || !schedule.dayOfWeek.wildcard) return false
  return !schedule.month.values.some((month) => schedule.dayOfMonth.values.some((day) => day <= (longestMonthDays[month - 1] ?? 0)))
}

/**
 * A routine's When as the recurrence picker's presets (B15): Every day, Weekdays, Weekly on
 * days, or Monthly on a day (1-28, a day every month has), each at a time. Any other cron is
 * the picker's Advanced (cron) text.
 */
export type CronPreset =
  | { freq: 'daily'; hour: number; minute: number }
  | { freq: 'weekdays'; hour: number; minute: number }
  | { freq: 'weekly'; days: number[]; hour: number; minute: number }
  | { freq: 'monthly'; day: number; hour: number; minute: number }

/** The last day of month a Monthly preset offers: every month has it, so the routine runs every month. */
export const cronPresetLastMonthDay = 28

export function parseCronPreset(expression: string): CronPreset | null {
  const parts = expression.trim().split(/\s+/u)
  if (parts.length !== 5) return null
  const [minuteText = '', hourText = '', dayOfMonth = '', month = '', dayOfWeek = ''] = parts
  if (!/^\d{1,2}$/u.test(minuteText) || !/^\d{1,2}$/u.test(hourText) || month !== '*') return null
  const minute = Number(minuteText)
  const hour = Number(hourText)
  if (minute > 59 || hour > 23) return null
  if (dayOfMonth === '*') {
    if (dayOfWeek === '*') return { freq: 'daily', hour, minute }
    if (dayOfWeek === '1-5') return { freq: 'weekdays', hour, minute }
    if (!/^[0-6](,[0-6])*$/u.test(dayOfWeek)) return null
    const days = dayOfWeek.split(',').map(Number)
    const sorted = [...new Set(days)].sort((left, right) => left - right)
    return sorted.length === days.length && sorted.every((day, index) => day === days[index]) ? { freq: 'weekly', days: sorted, hour, minute } : null
  }
  if (dayOfWeek !== '*' || !/^\d{1,2}$/u.test(dayOfMonth)) return null
  const day = Number(dayOfMonth)
  return day >= 1 && day <= cronPresetLastMonthDay ? { freq: 'monthly', day, hour, minute } : null
}

export function formatCronPreset(preset: CronPreset): string {
  const at = `${preset.minute} ${preset.hour}`
  if (preset.freq === 'daily') return `${at} * * *`
  if (preset.freq === 'weekdays') return `${at} * * 1-5`
  if (preset.freq === 'weekly') return `${at} * * ${preset.days.join(',')}`
  return `${at} ${preset.day} * *`
}

export function isValidCronExpression(expression: string): boolean {
  return validateCronExpression(expression) === ''
}

/** True when the schedule matches the given local wall-clock minute. */
export function cronMatches(schedule: CronSchedule, date: Date): boolean {
  if (!schedule.minute.values.includes(date.getMinutes())) return false
  if (!schedule.hour.values.includes(date.getHours())) return false
  if (!schedule.month.values.includes(date.getMonth() + 1)) return false
  return cronDayMatches(schedule, date)
}

/**
 * The next local time strictly after `after` that matches the schedule,
 * truncated to the minute. Returns null when no match exists within the
 * search horizon (about 5 years, enough for any valid field combination
 * including Feb 29).
 */
export function nextCronRun(schedule: CronSchedule, after: Date, timeZone?: string): Date | null {
  if (timeZone) return nextCronRunZoned(schedule, after, timeZone)
  const start = new Date(after.getTime())
  start.setSeconds(0, 0)
  start.setMinutes(start.getMinutes() + 1)
  return scanCronDays(schedule, start, 1)
}

/**
 * The latest local time at or before `atOrBefore` that matches the schedule, truncated to the
 * minute (the occurrence a missed-run catch-up runs), or null within the same horizon.
 */
export function previousCronRun(schedule: CronSchedule, atOrBefore: Date, timeZone?: string): Date | null {
  if (timeZone) return previousCronRunZoned(schedule, atOrBefore, timeZone)
  const end = new Date(atOrBefore.getTime())
  end.setSeconds(0, 0)
  return scanCronDays(schedule, end, -1)
}

/** Weekday of a calendar date (0 Sunday), independent of the machine zone. */
function calendarWeekday(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

function cronDayFieldsMatch(schedule: CronSchedule, day: number, weekday: number): boolean {
  const domMatch = schedule.dayOfMonth.values.includes(day)
  const dowMatch = schedule.dayOfWeek.values.includes(weekday)
  if (!schedule.dayOfMonth.wildcard && !schedule.dayOfWeek.wildcard) return domMatch || dowMatch
  return domMatch && dowMatch
}

function cronDayMatchesParts(schedule: CronSchedule, year: number, month: number, day: number): boolean {
  return cronDayFieldsMatch(schedule, day, calendarWeekday(year, month, day))
}

/**
 * The nearest matching minute from `bound` in `timeZone`. Direction 1 is strictly after
 * (the earliest); -1 is at or before (the latest).
 */
function scanCronDaysZoned(schedule: CronSchedule, bound: Date, timeZone: string, direction: 1 | -1): Date | null {
  const origin = zonedDateParts(bound, timeZone)
  if (!origin) return null
  const originKey = `${origin.year}-${pad2(origin.month)}-${pad2(origin.day)}`
  const horizonDays = 366 * 5
  const boundMs = bound.getTime()
  for (let offset = 0; offset < horizonDays; offset += 1) {
    const key = addDaysToDateKey(originKey, direction * offset)
    const [yearText, monthText, dayText] = key.split('-')
    const year = Number(yearText)
    const month = Number(monthText)
    const day = Number(dayText)
    if (!schedule.month.values.includes(month)) continue
    if (!cronDayMatchesParts(schedule, year, month, day)) continue
    let best: Date | null = null
    for (const hour of schedule.hour.values) {
      for (const minute of schedule.minute.values) {
        const candidate = zonedWallTime(year, month, day, hour, minute, timeZone)
        if (!candidate) continue
        const delta = candidate.getTime() - boundMs
        if (direction === 1 ? delta <= 0 : delta > 0) continue
        if (!best || (candidate.getTime() - best.getTime()) * direction < 0) best = candidate
      }
    }
    if (best) return best
  }
  return null
}

function nextCronRunZoned(schedule: CronSchedule, after: Date, timeZone: string): Date | null {
  return scanCronDaysZoned(schedule, after, timeZone, 1)
}

function previousCronRunZoned(schedule: CronSchedule, atOrBefore: Date, timeZone: string): Date | null {
  return scanCronDaysZoned(schedule, atOrBefore, timeZone, -1)
}

/** The first matching time from `bound` going forward (direction 1) or backward (-1), day by day. */
function scanCronDays(schedule: CronSchedule, bound: Date, direction: 1 | -1): Date | null {
  const horizonDays = 366 * 5
  const day = new Date(bound.getFullYear(), bound.getMonth(), bound.getDate())
  for (let offset = 0; offset < horizonDays; offset += 1) {
    const candidateDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + direction * offset)
    if (!schedule.month.values.includes(candidateDay.getMonth() + 1)) continue
    if (!cronDayMatches(schedule, candidateDay)) continue
    const found = extremeTimeOnDay(schedule, candidateDay, bound, direction)
    if (found) return found
  }
  return null
}

function extremeTimeOnDay(schedule: CronSchedule, day: Date, bound: Date, direction: 1 | -1): Date | null {
  // A nonexistent wall-clock time (the spring-forward DST gap) is not skipped:
  // the Date constructor normalizes it forward to the real instant right
  // after the gap (e.g. 2:30 becomes 3:30 when 2:00-3:00 does not exist),
  // which is exactly the "run right after the gap" behaviour a cron job
  // should have. Because that normalization can reorder candidates (an
  // earlier nominal hour can land later than a subsequent one, or coincide
  // with it), every hour/minute combination on the day is considered and the
  // earliest result at or after `bound` (going forward) or the latest at or
  // before it (going backward) wins, rather than returning on the first
  // nominal match.
  let best: Date | null = null
  for (const hour of schedule.hour.values) {
    for (const minute of schedule.minute.values) {
      const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute)
      if ((candidate.getTime() - bound.getTime()) * direction < 0) continue
      if (best === null || (candidate.getTime() - best.getTime()) * direction < 0) best = candidate
    }
  }
  return best
}

function cronDayMatches(schedule: CronSchedule, date: Date): boolean {
  return cronDayFieldsMatch(schedule, date.getDate(), date.getDay())
}

function parseField(part: string, spec: FieldSpec): CronField {
  if (!part) throw new Error(`Empty ${spec.label} field.`)
  const values = new Set<number>()
  const wildcard = part.startsWith('*')
  for (const item of part.split(',')) {
    if (!item) throw new Error(`Invalid ${spec.label} field: ${part}`)
    const [rangePart = '', stepPart, ...extra] = item.split('/')
    if (extra.length > 0 || stepPart === '') throw new Error(`Invalid step in ${spec.label} field: ${item}`)
    const step = stepPart === undefined ? 1 : parsePositiveInt(stepPart, spec, item)
    let low: number
    let high: number
    if (rangePart === '*') {
      low = spec.min
      high = spec.max
    } else {
      const bounds = rangePart.split('-')
      const [lowText = '', highText] = bounds
      if (bounds.length > 2 || lowText === '') throw new Error(`Invalid range in ${spec.label} field: ${item}`)
      low = parseFieldValue(lowText, spec)
      high = bounds.length === 2 && highText !== undefined ? parseFieldValue(highText, spec) : low
      if (bounds.length === 1 && stepPart !== undefined) high = spec.max
      if (low > high) throw new Error(`Range out of order in ${spec.label} field: ${item}`)
    }
    for (let value = low; value <= high; value += step) values.add(normalizeFieldValue(value, spec))
  }
  if (values.size === 0) throw new Error(`No values in ${spec.label} field: ${part}`)
  return { values: [...values].sort((a, b) => a - b), wildcard }
}

function parseFieldValue(text: string, spec: FieldSpec): number {
  if (spec.names) {
    const nameIndex = spec.names.indexOf(text)
    if (nameIndex >= 0) return nameIndex + (spec.nameOffset ?? 0)
  }
  if (!/^\d+$/u.test(text)) throw new Error(`Invalid value in ${spec.label} field: ${text}`)
  const value = Number(text)
  if (value < spec.min || value > spec.max) {
    throw new Error(`Value ${value} out of range ${spec.min}-${spec.max} in ${spec.label} field.`)
  }
  return value
}

function parsePositiveInt(text: string, spec: FieldSpec, item: string): number {
  if (!/^\d+$/u.test(text) || Number(text) < 1) throw new Error(`Invalid step in ${spec.label} field: ${item}`)
  return Number(text)
}

function normalizeFieldValue(value: number, spec: FieldSpec): number {
  // Day-of-week 7 is an alias for Sunday (0).
  if (spec.label === 'day of week' && value === 7) return 0
  return value
}

const cronDayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function cronClockLabel(hour: number, minute: number): string {
  return `${hour % 12 === 0 ? 12 : hour % 12}:${pad2(minute)} ${hour < 12 ? 'AM' : 'PM'}`
}

/** A routine's When in words ("Every day at 8:00 AM"); a cron no preset reads is shown as written. */
export function cronWhenLabel(expression: string): string {
  const preset = parseCronPreset(expression)
  if (!preset) return expression.trim() || 'No schedule'
  const at = cronClockLabel(preset.hour, preset.minute)
  if (preset.freq === 'daily') return `Every day at ${at}`
  if (preset.freq === 'weekdays') return `Weekdays at ${at}`
  if (preset.freq === 'weekly') return `${preset.days.map((day) => cronDayNames[day]).join(', ')} at ${at}`
  return `Monthly on day ${preset.day} at ${at}`
}
