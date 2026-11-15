import { daysSinceWeekStart, formatLocalDate } from '../domain/dateDisplay'
import { searchHighlightRanges, searchHighlightTerms } from '../services/readModel/searchQuery'
import { nowMs } from '../domain/dateKeys'

export function objectAutosaveDelayMs() {
  const testDelay = typeof window !== 'undefined'
    ? (window as typeof window & { __poutineAutosaveDelayMs?: unknown }).__poutineAutosaveDelayMs
    : undefined
  return typeof testDelay === 'number' && Number.isFinite(testDelay) ? testDelay : 2000
}

export function indexedStatusLabel(lastRunAt: string) {
  return `Indexed ${formatLocalDate(lastRunAt, 'time')}`
}

/** The sidebar index button's tooltip (CW6): what the button does, then how many changes the last run indexed (when known). */
export function reindexButtonTooltip(baseTooltip: string, deltaCount: number | undefined) {
  return deltaCount ? `${baseTooltip}. ${deltaCount.toLocaleString()} changes indexed` : baseTooltip
}

export function chatSearchPreview(text: string, query: string) {
  const normalized = text.replace(/\s+/g, ' ').trim()
  // The matcher's own terms (X4), so the preview opens at what the search matched.
  if (!normalized || searchHighlightTerms(query).length === 0) return ''
  const firstMatch = searchHighlightRanges(normalized, query)[0]?.[0] ?? 0
  const start = Math.max(0, firstMatch - 36)
  const end = Math.min(normalized.length, firstMatch + 96)
  return `${start > 0 ? '...' : ''}${normalized.slice(start, end)}${end < normalized.length ? '...' : ''}`
}

export function joinMeta(parts: Array<string | false | null | undefined>) {
  return parts.filter((part): part is string => Boolean(part)).join(' · ')
}

export { localDateKey } from '../domain/dateKeys'

export function monthGridDates(anchor: Date) {
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  start.setDate(start.getDate() - daysSinceWeekStart(start))
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start)
    date.setDate(start.getDate() + index)
    return date
  })
}

export function cx(...classes: unknown[]) {
  return classes.filter((item): item is string => typeof item === 'string' && item.length > 0).join(' ')
}

export function currentTimestampMs() {
  return nowMs()
}
