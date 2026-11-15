import dateKeywordAbbreviationsJson from '../../shared/contracts/dates/abbreviations.json' with { type: 'json' }
import fuzzyDateKeywordsJson from '../../shared/contracts/dates/fuzzy-keywords.json' with { type: 'json' }
import { addLocalDays, localDateKey, nowDate } from './dateKeys'
import { levenshteinDistance } from './editDistance'
import { trimTrailingAny } from './trailingTrim.ts'

const fridayIndex = 5
const weekdayIndexes: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: fridayIndex,
  saturday: 6,
}

// Exact short-form → canonical mappings ("fri" → "friday"). Applied per-word.
// The one table is shared/contracts/dates/abbreviations.json (RULE-1).
export const dateKeywordAbbreviations: Record<string, string> = dateKeywordAbbreviationsJson

// Canonical keyword set for Levenshtein-based typo correction. The one table is
// shared/contracts/dates/fuzzy-keywords.json (RULE-1).
const fuzzyDateKeywords: readonly string[] = fuzzyDateKeywordsJson

/**
 * The whitespace a due phrase is split and trimmed on: space, tab, line feed, vertical tab, form feed,
 * carriage return and no-break space. Swift (`digitalPageNormalizeDueDatePhrase`) names the same set,
 * pinned by shared/contracts/dates/due-phrases.json; JavaScript's `\s` and Swift's trim sets differ beyond it.
 */
const dateWhitespaceClass = '[ \\t\\n\\v\\f\\r\\u00a0]'
const dateWhitespaceRun = new RegExp(`(${dateWhitespaceClass}+)`)
const dateWhitespaceOnly = new RegExp(`^${dateWhitespaceClass}+$`)
const dateWhitespaceEnds = new RegExp(`^${dateWhitespaceClass}+|${dateWhitespaceClass}+$`, 'g')

export function trimDateWhitespace(text: string): string {
  return text.replace(dateWhitespaceEnds, '')
}

/**
 * Expand date abbreviations and likely-typos in a phrase per-word so a
 * regex-based normalizer downstream sees only canonical forms.
 *
 * Each whitespace-separated alpha word in `text` is replaced with either its
 * canonical abbreviation ("fri" → "friday", "tod" → "today") or, failing that, its
 * fuzzy Levenshtein match ("frday" → "friday"). Non-alpha words and words
 * that aren't close to any keyword pass through unchanged.
 *
 * The function intentionally preserves whitespace and casing of non-keyword
 * words so the surrounding phrase ("by next FRIDAY morning") still matches
 * downstream patterns that anchor on words like "by", "next", "morning".
 */
export function expandDateAbbreviations(text: string): string {
  return text.split(dateWhitespaceRun).map((token) => {
    if (!token || dateWhitespaceOnly.test(token)) return token
    const lower = token.toLowerCase()
    if (!/^[a-z]+$/.test(lower)) return token
    const abbreviation = dateKeywordAbbreviations[lower]
    if (abbreviation) return abbreviation
    if (fuzzyDateKeywords.includes(lower)) return lower
    return fuzzyDateKeyword(lower) ?? token
  }).join('')
}

export function resolveTaskDueDateKeyword(value: string | undefined, today = nowDate()) {
  const raw = value?.trim() ?? ''
  if (!raw) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw

  const normalized = normalizeDateKeyword(raw)
  const keyword = resolveDateKeywordAbbreviation(normalized) ?? fuzzyDateKeyword(normalized) ?? normalized
  if (keyword === 'today') return localDateKey(today)
  if (keyword === 'tomorrow') return localDateKey(addLocalDays(today, 1))
  if (normalized === 'this week') return localDateKey(thisWeekday(today, fridayIndex))

  const weekday = weekdayIndexes[keyword]
  if (weekday !== undefined) return localDateKey(thisWeekday(today, weekday))

  return raw
}

function normalizeDateKeyword(value: string) {
  return trimTrailingAny(value.trim().toLowerCase(), '.,').replace(/\s+/g, ' ')
}

function resolveDateKeywordAbbreviation(value: string) {
  return dateKeywordAbbreviations[value]
}

function fuzzyDateKeyword(value: string) {
  if (!/^[a-z]+$/.test(value)) return undefined

  let best: { keyword: string; distance: number } | undefined
  for (const keyword of fuzzyDateKeywords) {
    const distance = levenshteinDistance(value, keyword)
    if (!best || distance < best.distance) best = { keyword, distance }
  }
  if (!best) return undefined

  const maxDistance = value.length <= 4 ? 1 : 2
  return best.distance <= maxDistance ? best.keyword : undefined
}

function thisWeekday(anchor: Date, weekday: number) {
  const days = (weekday - anchor.getDay() + 7) % 7
  return addLocalDays(anchor, days)
}
