/**
 * Calendar-day keys (`YYYY-MM-DD`) in the user's local time zone.
 *
 * "Today", due dates, review dates, and schedule days are all local calendar
 * days. `Date#toISOString().slice(0, 10)` is the UTC day, which is tomorrow
 * for a US user in the evening — never use it to mean "today".
 *
 * The clock owner (R4c): `nowMs` and `nowDate` are the one date source. Every
 * "what time is it" read goes through them, so a test freezes every reader at
 * once with `setClockForTests` (raw `new Date()` / `Date.now()` elsewhere is
 * the `raw-clock-reads` ratchet).
 */

let clockSource: () => number = () => Date.now()
/** Tests only. Local calendar math uses this IANA zone instead of the process zone. */
let timeZoneOverride: string | null = null

/** Milliseconds since the epoch, from the clock owner. */
export function nowMs(): number {
  return clockSource()
}

/** The current instant, from the clock owner. */
export function nowDate(): Date {
  return new Date(clockSource())
}

/** That instant as a UTC ISO string with milliseconds. */
export function nowIso(): string {
  return nowDate().toISOString()
}

/** Tests only: read the clock from `source` (a fixed instant or a function); `null` restores the system clock. */
export function setClockForTests(source: number | Date | (() => number) | null): void {
  if (source === null) clockSource = () => Date.now()
  else if (typeof source === 'function') clockSource = source
  else {
    const fixed = typeof source === 'number' ? source : source.getTime()
    clockSource = () => fixed
  }
}

/**
 * Tests only: local calendar keys, midnights and day shifts use `timeZone`
 * instead of the process zone. `null` restores the process zone. A worker
 * thread ignores `process.env.TZ`, so a test must not set that.
 */
export function setTimeZoneForTests(timeZone: string | null): void {
  timeZoneOverride = timeZone
}

const dateKeyPattern = /^(\d{4})-(\d{2})-(\d{2})$/u

export function pad2(value: number) {
  return String(value).padStart(2, '0')
}

/** Local-time `YYYY-MM-DD` key for an instant (defaults to now). */
export function localDateKey(date: Date = nowDate()): string {
  const zone = timeZoneOverride
  if (!zone) return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  const parts = zonedDateParts(date, zone)
  if (!parts) throw new Error(`Unknown time zone ${zone}.`)
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`
}

/**
 * The local day of `date` for a day that starts at `startHour` (0-23) instead of midnight: the
 * local day of `date − startHour` hours, so 01:00 belongs to the day before when the day starts at 4.
 */
export function localDateKeyForDayStart(date: Date, startHour: number): string {
  return localDateKey(shiftedByHours(date, -startHour))
}

function shiftedByHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 3_600_000)
}

/** Local midnight of a `YYYY-MM-DD` key, or null when the key is malformed or not a real day. */
export function localDateFromKey(dateKey: string): Date | null {
  const match = dateKeyPattern.exec(dateKey)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const zone = timeZoneOverride
  if (zone) {
    const date = zonedWallTime(year, month, day, 0, 0, zone)
    const parts = date ? zonedDateParts(date, zone) : null
    if (!date || !parts || parts.year !== year || parts.month !== month || parts.day !== day) return null
    return date
  }
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date
}

/** Whether `text` is a `YYYY-MM-DD` key of a real calendar day (`2026-02-30` is not). */
export function isCalendarDateKey(text: string): boolean {
  return localDateFromKey(text) !== null
}

/** Local midnight `days` calendar days after `date` (DST-safe: calendar math, not 24h steps). */
export function addLocalDays(date: Date, days: number): Date {
  const zone = timeZoneOverride
  if (!zone) return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
  const parts = zonedDateParts(date, zone)
  if (!parts) throw new Error(`Unknown time zone ${zone}.`)
  const key = addDaysToDateKey(`${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`, days)
  const shifted = localDateFromKey(key)
  if (!shifted) throw new Error(`Cannot shift ${key} by ${days} days.`)
  return shifted
}

/**
 * Shifts a `YYYY-MM-DD` key by whole calendar days. Pure calendar arithmetic
 * (done in UTC so DST transitions cannot skip or repeat a day). A malformed key
 * is returned unchanged.
 */
export function addDaysToDateKey(dateKey: string, days: number): string {
  const match = dateKeyPattern.exec(dateKey)
  if (!match) return dateKey
  return utcDateKey(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + Math.round(days))))
}

/**
 * The UTC calendar day of an instant, formatted from its UTC components on purpose. Only for a
 * value that is a UTC day by contract (a Jira ADF date node is UTC midnight; calendar math
 * done in UTC), never for "today" or a user's date (STORE-5: `localDateKey`).
 */
export function utcDateKey(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

/** Milliseconds from `now` until the next local midnight, or the next `startHour` o'clock (always > 0). */
export function msUntilNextLocalMidnight(now: Date = nowDate(), startHour = 0): number {
  const shifted = shiftedByHours(now, -startHour)
  const next = addLocalDays(shifted, 1)
  return Math.max(1, next.getTime() - shifted.getTime())
}

/**
 * This device's IANA time zone. concern `device-timezone-read`: this function
 * and `electron/main.ts` (the process entry, left in place) are the only
 * `resolvedOptions().timeZone` reads. Every other caller asks here.
 */
export function deviceTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** Whether `timeZone` is an IANA id `Intl` accepts. An unknown id stays unknown. */
export function isKnownTimeZone(timeZone: string): boolean {
  if (!timeZone) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    // best-effort: an unknown time zone name is not a zone
    return false
  }
}

export type ZonedDateParts = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const zonedPartFormatters = new Map<string, Intl.DateTimeFormat>()

function zonedPartFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = zonedPartFormatters.get(timeZone)
  if (cached) return cached
  if (!isKnownTimeZone(timeZone)) return null
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  zonedPartFormatters.set(timeZone, formatter)
  return formatter
}

/** Wall-clock parts of `date` in `timeZone` (`hourCycle: 'h23'`), or null when the zone is unknown. */
export function zonedDateParts(date: Date, timeZone: string): ZonedDateParts | null {
  const formatter = zonedPartFormatter(timeZone)
  if (!formatter) return null
  const parts = formatter.formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value)
  let hour = value('hour')
  // Some engines report midnight as hour 24 even with h23.
  if (hour === 24) hour = 0
  const result = {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour,
    minute: value('minute'),
    second: value('second'),
  }
  if (Object.values(result).some((part) => !Number.isFinite(part))) return null
  return result
}

function zoneOffsetMs(utcMs: number, timeZone: string): number | null {
  const parts = zonedDateParts(new Date(utcMs), timeZone)
  if (!parts) return null
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - utcMs
}

function partsMatch(parts: ZonedDateParts | null, year: number, month: number, day: number, hour: number, minute: number): boolean {
  return parts?.year === year && parts.month === month && parts.day === day && parts.hour === hour && parts.minute === minute
}

/**
 * The UTC instant of a wall-clock minute in `timeZone`. A fall-back hour that happens twice
 * is the earlier instant (one slot). A spring-forward gap is the same minute after the gap
 * (2:30 in a skipped hour lands at 3:30), matching `Date`'s own normalization.
 */
export function zonedWallTime(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date | null {
  if (!zonedPartFormatter(timeZone)) return null
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute)
  const probed = zoneOffsetMs(wallAsUtc, timeZone)
  if (probed == null) return null
  const seen = new Set<number>()
  const matches: Date[] = []
  let utc = wallAsUtc - probed
  for (let pass = 0; pass < 3; pass += 1) {
    if (seen.has(utc)) break
    seen.add(utc)
    const date = new Date(utc)
    if (partsMatch(zonedDateParts(date, timeZone), year, month, day, hour, minute)) matches.push(date)
    const next = zoneOffsetMs(utc, timeZone)
    if (next == null) break
    utc = wallAsUtc - next
  }
  const [earliestMatch] = matches.sort((left, right) => left.getTime() - right.getTime())
  if (earliestMatch) return earliestMatch
  // The wall minute does not exist (spring-forward). Step to the same clock minute after the gap.
  const shifted = new Date(wallAsUtc - probed)
  const landed = zonedDateParts(shifted, timeZone)
  if (!landed) return null
  return shifted
}

const zonedClockFormatters = new Map<string, Intl.DateTimeFormat>()

/** `5:00 AM` in `timeZone`, or null when the zone is unknown. */
export function formatZonedClock(date: Date, timeZone: string): string | null {
  if (!isKnownTimeZone(timeZone)) return null
  let formatter = zonedClockFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true })
    zonedClockFormatters.set(timeZone, formatter)
  }
  const parts = formatter.formatToParts(date)
  const hour = parts.find((part) => part.type === 'hour')?.value
  const minute = parts.find((part) => part.type === 'minute')?.value
  const dayPeriod = parts.find((part) => part.type === 'dayPeriod')?.value
  if (!hour || !minute || !dayPeriod) return null
  return `${hour}:${minute} ${dayPeriod}`
}

/** `America/New_York` → `New York`. */
export function timeZonePlaceName(timeZone: string): string {
  const city = timeZone.split('/').pop() ?? timeZone
  return city.replaceAll('_', ' ')
}
