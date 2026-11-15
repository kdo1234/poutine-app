import { addLocalDays, isCalendarDateKey, localDateKey, nowDate } from './dateKeys'
import { dateKeywordAbbreviations } from './slashDates'
import { quickCaptureRules } from './quickCaptureRules.generated'
import { dropSpaceBefore } from './textSpans.ts'
import { trimTrailingAny, trimLeadingAny } from './trailingTrim.ts'

/**
 * The one reader of quick-add tokens in a task or note title (docs/quick-add-design.md): Promote
 * to task, Quick Entry and the add rows all parse here. Dates and urgency are cut from the title,
 * and `#tag` too when the record has a tags field (`cutTags`). `@person` and `^project` are listed
 * and stay in the title until the caller stores them: a resolved person, a picked project.
 */

type QuickAddTokenKind = 'date' | 'urgency' | 'person' | 'project' | 'tag'

export type QuickAddToken = {
  kind: QuickAddTokenKind
  /** The span in the parsed text. A date's span includes the space before it. */
  start: number
  end: number
  /** The token as typed, trimmed (`Friday`, `*nov 3`, `!`, `@Ava`, `^garden`, `#home`). */
  text: string
  /** A date's day key; a person, project or tag's name without its trigger. */
  value: string
}

export type QuickAddParse = {
  /** The text with its date and urgency tokens cut out. */
  title: string
  dueDate?: string
  urgent: boolean
  /** `@` names, in first-seen order. */
  mentions: string[]
  /** `^` names, in first-seen order. */
  projects: string[]
  /** `#` tags in lower case (tags are case-insensitive), in first-seen order. */
  tags: string[]
  tokens: QuickAddToken[]
}

export type QuickAddOptions = {
  today?: Date
  /** Token keys (`quickAddTokenKey`) the user turned back into text: they are not read. */
  ignore?: readonly string[]
  /** The record has a tags field (task, note): `#tag` tokens leave the title too. */
  cutTags?: boolean
  /** False for a record with no due date or urgency (a note): date and urgency words stay words. */
  readDueAndUrgency?: boolean
}

const mondayIndex = 1
const weekdayIndexes: Record<string, number> = {
  sunday: 0,
  monday: mondayIndex,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}

const weekdays = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat'
// A word alone is a date only when it is never an ordinary word: "Email Tom", "sun cream", "Sat
// exam" and "wed in May" keep their words. The slash menu's short forms (tod, tom) are for typing
// a command, not for reading a title. After next/this or `*` every short form is a date.
const loneWeekdays = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tue|tues|thu|thur|thurs|fri'
const months = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec'

const phraseDates = [
  String.raw`\d{4}-\d{2}-\d{2}`,
  String.raw`(?:next|this)\s+(?:${weekdays})`,
  String.raw`next\s+week`,
  String.raw`in\s+\d{1,3}\s+(?:days?|weeks?)`,
  String.raw`(?:${months})\s+\d{1,2}(?:st|nd|rd|th)?(?:,\s*\d{4})?`,
  String.raw`\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:${months})(?:,?\s+\d{4})?`,
]
const loneDate = `(?:${[...phraseDates, String.raw`today|tomorrow|${loneWeekdays}`].join('|')})[.,]?`
const markedDate = `(?:${[...phraseDates, String.raw`today|tomorrow|${weekdays}|tod|ton|tou|tow|tom`].join('|')})[.,]?`
// A date is the whole token (or follows 📅 or `*`). A boundary alone would also match inside a URL.
const datePattern = new RegExp(`(?:^|\\s)(?:📅\\uFE0F?\\s*|\\*)${markedDate}(?=$|\\s)|(?:^|\\s)${loneDate}(?=$|\\s)`, 'giu')

function rulePattern(id: keyof typeof quickCaptureRules.parsedFields): RegExp {
  const rule: { pattern: string; caseInsensitive?: boolean } = quickCaptureRules.parsedFields[id]
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- the pattern is the generated quick-capture rule, not user input.
  return new RegExp(rule.pattern, rule.caseInsensitive ? 'giu' : 'gu')
}

const urgencyPattern = rulePattern('urgency')
const urgentMarkPattern = rulePattern('urgentMark')
const mentionPattern = rulePattern('person')
const projectPattern = rulePattern('project')
const tagPattern = rulePattern('tags')

const monthIndexes: Record<string, number> = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sept: 8, sep: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
}

type Span = { start: number; end: number }

function matches(pattern: RegExp, text: string): RegExpMatchArray[] {
  pattern.lastIndex = 0
  return [...text.matchAll(pattern)]
}

function tidy(text: string): string {
  const spaced = dropSpaceBefore(text.replace(/[ \t]{2,}/gu, ' '), /[,.;]/gu, { requireSpace: true, keep: true })
  return trimLeadingAny(trimTrailingAny(spaced, ' \t,;'), ' \t,;').trim()
}

function omitSpans(text: string, spans: readonly Span[]): string {
  const kept: Span[] = []
  for (const span of [...spans].sort((left, right) => left.start - right.start || right.end - left.end)) {
    const last = kept.at(-1)
    if (last && span.start < last.end) continue
    kept.push(span)
  }
  let out = ''
  let cursor = 0
  for (const span of kept) {
    out += text.slice(cursor, span.start)
    cursor = span.end
  }
  return tidy(out + text.slice(cursor))
}

function thisWeekday(today: Date, weekday: number): Date {
  const days = (weekday - today.getDay() + 7) % 7
  return addLocalDays(today, days)
}

/** `next <weekday>` is that weekday in the next week (the date-phrase normalizer's rule). */
function weekdayInNextWeek(today: Date, weekday: number): Date {
  const untilMonday = (mondayIndex - today.getDay() + 7) % 7 || 7
  const fromMonday = (weekday - mondayIndex + 7) % 7
  return addLocalDays(today, untilMonday + fromMonday)
}

function canonicalWeekday(word: string): number | undefined {
  const lower = word.toLowerCase()
  const full = dateKeywordAbbreviations[lower] ?? lower
  return weekdayIndexes[full]
}

function calendarDate(year: number, month: number, day: number): string | undefined {
  const key = localDateKey(new Date(year, month, day))
  const [keyYear, keyMonth, keyDay] = key.split('-').map((part) => Number(part))
  if (keyYear !== year || keyMonth !== month + 1 || keyDay !== day) return undefined
  return isCalendarDateKey(key) ? key : undefined
}

/** A month day with no year is the next one: "May 3" on 31 October is next May, never a past day. */
function monthDayDate(month: number | undefined, day: number, year: string | undefined, today: Date): string | undefined {
  if (month === undefined) return undefined
  if (year) return calendarDate(Number(year), month, day)
  const thisYear = calendarDate(today.getFullYear(), month, day)
  return thisYear && thisYear < localDateKey(today) ? calendarDate(today.getFullYear() + 1, month, day) : thisYear
}

function monthDate(token: string, today: Date): string | undefined {
  const monthFirst = new RegExp(`^(${months})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,\\s*(\\d{4}))?$`, 'iu').exec(token)
  if (monthFirst) {
    const [, monthName = '', dayText = '', yearText] = monthFirst
    return monthDayDate(monthIndexes[monthName.toLowerCase()], Number(dayText), yearText, today)
  }
  const dayFirst = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${months})(?:,?\\s+(\\d{4}))?$`, 'iu').exec(token)
  if (!dayFirst) return undefined
  const [, dayText = '', monthName = '', yearText] = dayFirst
  return monthDayDate(monthIndexes[monthName.toLowerCase()], Number(dayText), yearText, today)
}

function keywordDate(word: string, today: Date): string | undefined {
  const lower = trimTrailingAny(word.toLowerCase(), '.,')
  const canonical = dateKeywordAbbreviations[lower] ?? lower
  if (canonical === 'today') return localDateKey(today)
  if (canonical === 'tomorrow') return localDateKey(addLocalDays(today, 1))
  const weekday = weekdayIndexes[canonical]
  if (weekday === undefined) return undefined
  return localDateKey(thisWeekday(today, weekday))
}

function resolveDateToken(token: string, today: Date): string | undefined {
  const text = trimTrailingAny(token.trimStart().replace(/^(?:📅️?\s*|\*)?/u, ''), '.,').trim()
  if (!text) return undefined
  if (isCalendarDateKey(text)) return text
  const shifted = /^(next|this)\s+(\w+)$/iu.exec(text)
  if (shifted) {
    const [, direction = '', unit = ''] = shifted
    if (direction.toLowerCase() === 'next' && unit.toLowerCase() === 'week') return localDateKey(weekdayInNextWeek(today, mondayIndex))
    const weekday = canonicalWeekday(unit)
    if (weekday === undefined) return undefined
    const date = direction.toLowerCase() === 'next' ? weekdayInNextWeek(today, weekday) : thisWeekday(today, weekday)
    return localDateKey(date)
  }
  const later = /^in\s+(\d{1,3})\s+(day|week)s?$/iu.exec(text)
  if (later) {
    const [, count = '', unit = ''] = later
    return localDateKey(addLocalDays(today, Number(count) * (unit.toLowerCase() === 'week' ? 7 : 1)))
  }
  return monthDate(text, today) ?? keywordDate(text, today)
}

/** The key that names a token for `ignore`: its kind and its text, in lower case. */
export function quickAddTokenKey(token: Pick<QuickAddToken, 'kind' | 'text'>): string {
  return `${token.kind}:${token.text.toLowerCase()}`
}

function namedTokens(kind: 'person' | 'project' | 'tag', pattern: RegExp, text: string): QuickAddToken[] {
  return matches(pattern, text).flatMap((match) => match.index === undefined || !match[1] ? [] : [{
    kind,
    start: match.index,
    end: match.index + match[0].length,
    text: match[0],
    value: kind === 'tag' ? match[1].toLowerCase() : match[1],
  }])
}

function uniqueValues(tokens: readonly QuickAddToken[], kind: QuickAddTokenKind): string[] {
  return [...new Set(tokens.filter((token) => token.kind === kind).map((token) => token.value))]
}

/** Every quick-add token in `text`: dates and urgency cut from the title, the named tokens listed. */
export function parseQuickAdd(text: string, options: QuickAddOptions = {}): QuickAddParse {
  const today = options.today ?? nowDate()
  const ignored = new Set(options.ignore ?? [])
  const tokens: QuickAddToken[] = []
  const dueAndUrgency = options.readDueAndUrgency !== false
  for (const match of dueAndUrgency ? matches(datePattern, text) : []) {
    const value = resolveDateToken(match[0], today)
    if (!value || match.index === undefined) continue
    tokens.push({ kind: 'date', start: match.index, end: match.index + match[0].length, text: match[0].trim(), value })
  }
  for (const pattern of dueAndUrgency ? [urgencyPattern, urgentMarkPattern] : []) {
    for (const match of matches(pattern, text)) {
      if (match.index === undefined) continue
      tokens.push({ kind: 'urgency', start: match.index, end: match.index + match[0].length, text: match[0], value: 'true' })
    }
  }
  tokens.push(...namedTokens('person', mentionPattern, text), ...namedTokens('project', projectPattern, text), ...namedTokens('tag', tagPattern, text))
  const read = tokens.filter((token) => !ignored.has(quickAddTokenKey(token))).sort((left, right) => left.start - right.start)
  const dueDate = read.find((token) => token.kind === 'date')?.value
  return {
    title: omitSpans(text, read.filter((token) => token.kind === 'date' || token.kind === 'urgency' || (options.cutTags && token.kind === 'tag'))),
    ...(dueDate ? { dueDate } : {}),
    urgent: read.some((token) => token.kind === 'urgency'),
    mentions: uniqueValues(read, 'person'),
    projects: uniqueValues(read, 'project'),
    tags: uniqueValues(read, 'tag'),
    tokens: read,
  }
}

/** Drops the `^name` tokens of the given project names (a project picked for them). */
export function withoutProjectTokens(text: string, names: readonly string[]): string {
  if (names.length === 0) return text
  const wanted = new Set(names)
  return omitSpans(text, namedTokens('project', projectPattern, text).filter((token) => wanted.has(token.value)))
}

/** Drops @mentions whose names resolved to a person. Emails are not mentions. */
export function withoutResolvedMentions(text: string, names: readonly string[]): string {
  if (names.length === 0) return text
  const wanted = new Set(names)
  return omitSpans(text, namedTokens('person', mentionPattern, text).filter((token) => wanted.has(token.value)))
}
