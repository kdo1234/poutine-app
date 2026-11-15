/**
 * Simple task recurrence rules (intentionally not full RRULE).
 *
 * Stored string forms:
 * - `daily`
 * - `weekdays` (Monday–Friday)
 * - `weekly:mon,wed,fri` (day names or 0-6 where 0 is Sunday)
 * - `monthly:15` (day of month 1-31; a day the month lacks is its last day, so 31 is always the last day)
 * - `every:3` (every N days, N from 1 to 999)
 * - `yearly` (the same month and day next year; 29 Feb lands on 28 Feb)
 */
import { addLocalDays, localDateFromKey, localDateKey } from './dateKeys'

export type TaskRecurrence =
  | { freq: 'daily' }
  | { freq: 'weekdays' }
  | { freq: 'weekly'; days: readonly number[] }
  | { freq: 'monthly'; day: number }
  | { freq: 'every'; days: number }
  | { freq: 'yearly' }

const weekdayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

export function parseTaskRecurrence(text: string): TaskRecurrence | null {
  const trimmed = text.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed === 'daily') return { freq: 'daily' }
  if (trimmed === 'weekdays') return { freq: 'weekdays' }
  if (trimmed === 'yearly') return { freq: 'yearly' }
  const [freq, rest, ...extra] = trimmed.split(':')
  if (extra.length > 0) return null
  if (freq === 'weekly') {
    if (!rest) return null
    const days = new Set<number>()
    for (const part of rest.split(',')) {
      const day = parseWeekday(part.trim())
      if (day === null) return null
      days.add(day)
    }
    if (days.size === 0) return null
    return { freq: 'weekly', days: [...days].sort((a, b) => a - b) }
  }
  if (freq === 'monthly') {
    if (!rest || !/^\d{1,2}$/u.test(rest)) return null
    const day = Number(rest)
    if (day < 1 || day > 31) return null
    return { freq: 'monthly', day }
  }
  if (freq === 'every') {
    if (!rest || !/^\d{1,3}$/u.test(rest)) return null
    const days = Number(rest)
    if (days < 1 || days > 999) return null
    return { freq: 'every', days }
  }
  return null
}

export function formatTaskRecurrence(rule: TaskRecurrence): string {
  if (rule.freq === 'daily') return 'daily'
  if (rule.freq === 'weekdays') return 'weekdays'
  if (rule.freq === 'yearly') return 'yearly'
  if (rule.freq === 'weekly') return `weekly:${rule.days.map((day) => weekdayNames[day]).join(',')}`
  if (rule.freq === 'every') return `every:${rule.days}`
  return `monthly:${rule.day}`
}

/** Returns an empty string when valid (or empty), otherwise an error message. */
export function validateTaskRecurrence(text: string): string {
  if (!text.trim()) return ''
  if (parseTaskRecurrence(text)) return ''
  return `Recurrence is invalid: "${text.trim()}". Use daily, weekdays, weekly:<days> (e.g. weekly:mon,thu), monthly:<day> (31 is the last day), every:<days> (e.g. every:3), or yearly.`
}

/**
 * The next occurrence date (YYYY-MM-DD) strictly after `afterDate`.
 * Monthly day rules clamp to the last day of shorter months.
 * Yearly rules clamp 29 Feb to 28 Feb in a non-leap year.
 */
export function nextRecurrenceDate(rule: TaskRecurrence, afterDate: string): string {
  const base = parseDateOnly(afterDate)
  if (rule.freq === 'daily') return localDateKey(addLocalDays(base, 1))
  if (rule.freq === 'every') return localDateKey(addLocalDays(base, rule.days))
  if (rule.freq === 'yearly') return localDateKey(addYearsClamped(base, 1))
  if (rule.freq === 'weekdays' || rule.freq === 'weekly') {
    const days = rule.freq === 'weekdays' ? [1, 2, 3, 4, 5] : rule.days
    for (let offset = 1; offset <= 7; offset += 1) {
      const candidate = addLocalDays(base, offset)
      if (days.includes(candidate.getDay())) return localDateKey(candidate)
    }
    return localDateKey(addLocalDays(base, 7))
  }
  const sameMonth = clampedMonthlyDate(base.getFullYear(), base.getMonth(), rule.day)
  if (sameMonth.getTime() > base.getTime()) return localDateKey(sameMonth)
  return localDateKey(clampedMonthlyDate(base.getFullYear(), base.getMonth() + 1, rule.day))
}

function lastDayOfMonth(year: number, monthIndex: number): Date {
  return new Date(year, monthIndex + 1, 0)
}

function addYearsClamped(date: Date, years: number): Date {
  const month = date.getMonth()
  const last = lastDayOfMonth(date.getFullYear() + years, month).getDate()
  return new Date(date.getFullYear() + years, month, Math.min(date.getDate(), last))
}

function clampedMonthlyDate(year: number, monthIndex: number, day: number): Date {
  const lastDay = lastDayOfMonth(year, monthIndex).getDate()
  return new Date(year, monthIndex, Math.min(day, lastDay))
}

const fullWeekdayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

/** A day name (`mon` or `monday`) or 0-6; anything else is no day (`monkey` is not Monday, FR24). */
function parseWeekday(text: string): number | null {
  if (/^[0-6]$/u.test(text)) return Number(text)
  const short = weekdayNames.indexOf(text as typeof weekdayNames[number])
  if (short >= 0) return short
  const full = fullWeekdayNames.indexOf(text as typeof fullWeekdayNames[number])
  return full >= 0 ? full : null
}

function parseDateOnly(text: string): Date {
  const date = localDateFromKey(text.trim())
  if (!date) throw new Error(`Invalid date: ${text}`)
  return date
}
