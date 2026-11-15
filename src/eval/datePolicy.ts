import { expandDateAbbreviations, trimDateWhitespace } from '../domain/slashDates'
import { addLocalDays, localDateKey } from '../domain/dateKeys'

function localDateParts(date: Date) {
  return { year: date.getFullYear(), month: date.getMonth(), day: date.getDate() }
}


function endOfMonth(date: Date, monthOffset = 0) {
  const { year, month } = localDateParts(date)
  return new Date(year, month + monthOffset + 1, 0)
}

const weekdayIndexes = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}
const weekdayByName: ReadonlyMap<string, number> = new Map(Object.entries(weekdayIndexes))

function daysUntilWeekday(anchor: Date, weekday: number) {
  return (weekday - anchor.getDay() + 7) % 7
}

function thisWeekday(anchor: Date, weekday: number) {
  return addLocalDays(anchor, daysUntilWeekday(anchor, weekday))
}

function weekdayInNextWeek(anchor: Date, weekday: number) {
  const nextMondayOffset = daysUntilWeekday(anchor, weekdayIndexes.monday) || 7
  const offsetFromMonday = (weekday - weekdayIndexes.monday + 7) % 7
  return addLocalDays(anchor, nextMondayOffset + offsetFromMonday)
}

function comingFriday(anchor: Date) {
  return thisWeekday(anchor, weekdayIndexes.friday)
}

function comingSunday(anchor: Date) {
  return thisWeekday(anchor, weekdayIndexes.sunday)
}

export type DueDateNormalization = {
  dueDate?: string
  reason: string
}

export function normalizeDueDatePhrase(phrase: string, currentDate: string): DueDateNormalization {
  const raw = trimDateWhitespace(phrase)
  if (!raw) return { reason: 'missing evidence' }
  // Per-word expansion: "fri" → "friday", "tod" → "today", and Levenshtein
  // fuzzy-correct typos like "frday" → "friday" so the downstream regexes
  // (which match only canonical full names) work for abbreviations too.
  const text = expandDateAbbreviations(raw.toLowerCase())
  const anchor = new Date(`${currentDate}T00:00:00`)
  if (Number.isNaN(anchor.getTime())) return { reason: 'invalid current date' }

  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/)
  if (isoMatch) return { dueDate: isoMatch[1], reason: 'explicit iso date' }

  const monthNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
  const monthMatch = text.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*(\d{4}))?\b/)
  if (monthMatch) {
    const month = monthNames.indexOf(monthMatch[1] ?? '')
    const day = Number.parseInt(monthMatch[2] ?? '', 10)
    const year = monthMatch[3] ? Number.parseInt(monthMatch[3], 10) : anchor.getFullYear()
    const parsed = new Date(year, month, day)
    if (!Number.isNaN(parsed.getTime())) return { dueDate: localDateKey(parsed), reason: 'explicit month date' }
  }
  const dayOfMonthMatch = text.match(/\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+of\s+(january|february|march|april|may|june|july|august|september|october|november|december)(?:,\s*(\d{4}))?\b/)
  if (dayOfMonthMatch) {
    const day = Number.parseInt(dayOfMonthMatch[1] ?? '', 10)
    const month = monthNames.indexOf(dayOfMonthMatch[2] ?? '')
    const year = dayOfMonthMatch[3] ? Number.parseInt(dayOfMonthMatch[3], 10) : anchor.getFullYear()
    const parsed = new Date(year, month, day)
    if (!Number.isNaN(parsed.getTime())) return { dueDate: localDateKey(parsed), reason: 'explicit day-of-month date' }
  }

  if (/\b(today|end of today|eod|cob)\b/.test(text)) return { dueDate: localDateKey(anchor), reason: 'today' }
  if (/\btomorrow\b/.test(text)) return { dueDate: localDateKey(addLocalDays(anchor, 1)), reason: 'tomorrow' }
  const daysOffsetMatch = text.match(/\bin\s+(\d{1,2})\s+days?\b/)
  if (daysOffsetMatch) {
    const days = Number.parseInt(daysOffsetMatch[1] ?? '', 10)
    if (days >= 0 && days <= 31) return { dueDate: localDateKey(addLocalDays(anchor, days)), reason: `${days} calendar days` }
  }
  if (/\b(in a week|within a week)\b/.test(text)) return { dueDate: localDateKey(addLocalDays(anchor, 7)), reason: 'seven calendar days' }
  if (/\b(early next week)\b/.test(text)) return { dueDate: localDateKey(weekdayInNextWeek(anchor, weekdayIndexes.monday)), reason: 'early next week -> next Monday' }
  if (/\b(mid next week|middle of next week)\b/.test(text)) return { dueDate: localDateKey(weekdayInNextWeek(anchor, weekdayIndexes.wednesday)), reason: 'mid next week -> next Wednesday' }
  if (/\b(late next week)\b/.test(text)) return { dueDate: localDateKey(weekdayInNextWeek(anchor, weekdayIndexes.friday)), reason: 'late next week -> next Friday' }
  const weekdayMatch = text.match(/\b(?:(next|this)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+(?:of\s+)?(this|next)\s+week)?\b/)
  if (weekdayMatch) {
    const qualifier = weekdayMatch[3] ?? weekdayMatch[1]
    const weekday = weekdayByName.get(weekdayMatch[2] ?? '') ?? weekdayIndexes.sunday
    const date = qualifier === 'next' ? weekdayInNextWeek(anchor, weekday) : thisWeekday(anchor, weekday)
    return { dueDate: localDateKey(date), reason: `${qualifier === 'next' ? 'next' : 'this'} ${weekdayMatch[2]}` }
  }

  if (/\b(this weekend|by this weekend|over the weekend)\b/.test(text)) return { dueDate: localDateKey(comingSunday(anchor)), reason: 'this weekend -> coming Sunday' }
  if (/\b(next weekend|by next weekend)\b/.test(text)) return { dueDate: localDateKey(addLocalDays(comingSunday(anchor), 7)), reason: 'next weekend -> Sunday of next week' }
  if (/\b(this week|end of this week|by the end of the week|end of the week)\b/.test(text)) return { dueDate: localDateKey(comingFriday(anchor)), reason: 'this week -> coming Friday' }
  if (/\b(next week|by next week|end of next week|by the end of next week)\b/.test(text)) return { dueDate: localDateKey(addLocalDays(comingFriday(anchor), 7)), reason: 'next week -> end of next week' }
  if (/\b(end of this month|by the end of the month|end of the month)\b/.test(text)) return { dueDate: localDateKey(endOfMonth(anchor)), reason: 'end of month' }
  if (/\b(next month|by next month|end of next month|by the end of next month)\b/.test(text)) return { dueDate: localDateKey(endOfMonth(anchor, 1)), reason: 'end of next month' }

  const standaloneDayMatch = text.match(/\b(?:on|by)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/)
  if (standaloneDayMatch) {
    const day = Number.parseInt(standaloneDayMatch[1] ?? '', 10)
    const { year, month } = localDateParts(anchor)
    const parsed = new Date(year, month, day)
    if (parsed.getMonth() === month && parsed >= anchor) return { dueDate: localDateKey(parsed), reason: 'day-of-month in current month' }
    return { reason: 'ambiguous day-of-month' }
  }

  if (/\b(soon|asap|very soon|next few days|end of sprint)\b/.test(text)) return { reason: 'vague timing' }

  return { reason: 'unresolved evidence' }
}
