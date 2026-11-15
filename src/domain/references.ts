import { levenshteinDistance } from './editDistance'
import { randomIdText } from './ids'
import { formatLocalDate } from './dateDisplay'
import { addDaysToDateKey } from './dateKeys'
import { localCompactDateTime } from './localTimestamps'
import { objectKinds } from './objectKindConfig'
import { markdownLinkSpans, objectReferencePathFromUrl, objectReferenceUrlPrefix } from './objectReferenceLinks'
import { foldSearch } from './textFold'
import type { ObjectKind, PaperRecord, TaskRecord, TranscriptRecord } from './types'
import { compareText } from './appLocale'
import { kindNewLabel, kindUntitledLabel } from './kindLabels'
import { replaceAngleSpans, replaceMarkdownLinks, replaceWikiLinks } from './textSpans.ts'

export const newNoteTitle = 'New Note'

const slashReferencePrefixes = Object.freeze({
  ...Object.fromEntries(objectKinds.map((kind) => [kind, kind])),
  chat: 'chat',
}) as Readonly<Record<ObjectKind | 'chat', string>>

export function currentUserReferencePersonId(value: string, currentUserId: string) {
  const normalized = value.trim().toLowerCase()
  return currentUserId && (normalized === 'me' || normalized === 'i') ? currentUserId : ''
}

export function normalizedSlashReferenceValue(kind: ObjectKind | 'chat', value: string) {
  let trimmed = value.trim()
  const spans = markdownLinkSpans(trimmed)
  const [firstSpan] = spans
  const onlyLink = spans.length === 1 && firstSpan?.start === 0 && firstSpan.end === trimmed.length ? firstSpan : undefined
  if (onlyLink) trimmed = objectReferencePathFromUrl(onlyLink.href) || onlyLink.href
  else if (trimmed.startsWith(objectReferenceUrlPrefix)) trimmed = objectReferencePathFromUrl(trimmed) || trimmed
  const lower = trimmed.toLowerCase()
  const prefix = slashReferencePrefixes[kind]
  if (!lower.startsWith(`${prefix}:`)) return trimmed
  return prefix ? trimmed.slice(prefix.length + 1).trim() : trimmed
}

export function noteDisplayTitle(body: string | undefined | null, fallback = newNoteTitle) {
  return markdownBodyTitle(String(body ?? '')).slice(0, 48) || fallback
}

/** The longest markdown body title (the index's stored note title, PF1) and excerpt (PF2), in characters. */
const markdownTitleMaxLength = 200
export const markdownExcerptMaxLength = 300

/** The first `max` characters (code points) of `text`. */
function leadingChars(text: string, max: number) {
  if (text.length <= max) return text
  return Array.from(text.slice(0, max * 2)).slice(0, max).join('')
}

/** A markdown body's stored title: its first non-empty line as plain text (`markdownPlainLine`), at most 200 chars. */
export function markdownBodyTitle(body: string): string {
  const start = body.search(/\S/u)
  if (start < 0) return ''
  const end = body.indexOf('\n', start)
  return leadingChars(markdownPlainLine(body.slice(start, end < 0 ? undefined : end)), markdownTitleMaxLength)
}

/**
 * One markdown line as plain text (a note's title line): its block markers (heading `#`s, quote `>`,
 * list bullets and numbers, task boxes `[ ]` / `[x]`, with or without a bullet) and its inline syntax
 * (emphasis, code, links, wiki links, images, HTML tags) are removed.
 */
function markdownPlainLine(line: string): string {
  const head = line
    .replace(/^(?:[ \t]*(?:#+|>|[-*+](?=[ \t])|\d+[.)](?=[ \t])|\[[ xX]?\](?=[ \t]|$)))+/u, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
  return replaceAngleSpans(replaceMarkdownLinks(replaceWikiLinks(head)), '', true)
    .replace(/(\*\*|~~|[*`])(?=\S)([^\n]*?\S)\1/gu, '$2')
    .replace(/(?<![\p{L}\p{N}_])(__?)(?=\S)([^\n]*?\S)\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** A note row's excerpt line (PF2): the stored excerpt without its title line (`markdownBodyTitle`'s line), as plain text (`markdownPlainExcerpt`). */
export function markdownExcerptAfterTitle(excerpt: string): string {
  const start = excerpt.search(/\S/u)
  if (start < 0) return ''
  const end = excerpt.indexOf('\n', start)
  return end < 0 ? '' : markdownPlainExcerpt(excerpt.slice(end + 1))
}

/** Whether a stored excerpt may be shorter than its body (it is at the excerpt length). */
export function excerptMayBeCut(excerpt: string) {
  return excerpt.length >= markdownExcerptMaxLength && Array.from(excerpt).length >= markdownExcerptMaxLength
}

/** A markdown body's stored excerpt: its first 300 chars, leading and trailing space trimmed. */
/** A body's length in UTF-16 units, 0 when it is blank: the stored `body_length` (a transcript's duration reads it). */
export function bodyTextLength(body: string): number {
  return body.trim() ? body.length : 0
}

export function markdownBodyExcerpt(body: string): string {
  const start = body.search(/\S/u)
  if (start < 0) return ''
  return leadingChars(body.slice(start, start + markdownExcerptMaxLength * 2), markdownExcerptMaxLength).trimEnd()
}

/**
 * A stored markdown excerpt as one line of plain text (N13): fenced blocks (a poutine-view block's
 * YAML, one the 300-char cut left open too) are dropped, markers and link syntax are removed, and
 * whitespace collapses. Block columns show this, never the raw markdown.
 */
export function markdownPlainExcerpt(markdown: string): string {
  const head = markdown
    .replace(/(^|\n)[ \t]*(```|~~~)[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*\2[^\n]*|$)|$)/gu, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
  return replaceAngleSpans(replaceMarkdownLinks(replaceWikiLinks(head)), '', true)
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+)/gmu, '')
    .replace(/(\*\*|__|~~|[*_`])(?=\S)([^\n]*?\S)\1/gu, '$2')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function uniqueSortedNames(values: Array<string | undefined>) {
  return Array.from(new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value))))
    .sort((a, b) => compareText(a, b))
}

export function uniqueInOrder(values: string[]) {
  return Array.from(new Set(values))
}

function canonicalReference(value: string, references: string[]) {
  const trimmed = value.trim()
  if (!trimmed) return ''
  return references.find((reference) => reference.toLowerCase() === trimmed.toLowerCase()) ?? ''
}

export function fuzzyReference(value: string, references: string[]) {
  const exact = canonicalReference(value, references)
  if (exact) return exact
  const normalizedValue = normalizeReferenceText(value)
  if (!normalizedValue) return ''
  let best = { reference: '', score: 0 }
  for (const reference of references) {
    const normalizedReference = normalizeReferenceText(reference)
    if (!normalizedReference) continue
    const score = fuzzyReferenceScore(normalizedValue, normalizedReference)
    if (score > best.score) best = { reference, score }
  }
  return best.score >= 0.68 ? best.reference : ''
}

/** The reference-matching key of `value`: the shared search fold (L10N-2), so a name in any script resolves. */
export function normalizeReferenceText(value: string) {
  return foldSearch(value)
}

function fuzzyReferenceScore(value: string, reference: string) {
  if (value === reference) return 1
  if (reference.includes(value) || value.includes(reference)) return Math.min(value.length, reference.length) / Math.max(value.length, reference.length)
  const distance = levenshteinDistance(value, reference)
  return 1 - distance / Math.max(value.length, reference.length)
}

export function taskReferenceLabel(value: string, tasks: readonly TaskRecord[]) {
  return tasks.find((task) => task.id === value)?.name || value
}

/** A transcript's dated reference label ("Sun, May 10 · Standup") from its record: pure formatting. */
export function transcriptReferenceLabel(value: string, records: TranscriptRecord[]) {
  const record = records.find((item) => item.id === value)
  if (!record) return value
  return datedReferenceLabel(record.date || transcriptTimestamp(record), record.name)
}

/** Separator between the date and the name in a dated reference label. */
export const datedReferenceLabelSeparator = ' · '

/** A reference label for an object of a dated kind (one with a date-only
 *  field: transcripts, papers): "Sun, May 10, 26 · Standup". The name is
 *  truncated; an unnamed object is labelled by its date alone. */
/**
 * The dates (`YYYY-MM-DD`) whose compact label (`compactWeekdayDate`, "Sun, May 10, 26") is
 * `label`: the label names its two-digit year in the app locale's order, so the candidates are
 * the days of each year a two-digit number in the label can name.
 */
export function datesForCompactDateLabel(label: string): string[] {
  const trimmed = label.trim()
  const years = new Set([...trimmed.matchAll(/(?<!\d)\d{2}(?!\d)/gu)].map((match) => Number(match[0])))
  const dates: string[] = []
  for (const year of years) {
    for (const century of [2000, 1900]) {
      const fullYear = century + year
      for (let day = `${fullYear}-01-01`; day.startsWith(`${fullYear}-`); day = addDaysToDateKey(day, 1)) {
        if (formatLocalDate(day, 'compactWeekdayDate') === trimmed) dates.push(day)
      }
    }
  }
  return dates
}

export function datedReferenceLabel(date: string | undefined, name: string | undefined, fallback = 'Untitled') {
  const timestamp = formatLocalDate(date ?? '', 'compactWeekdayDate')
  const trimmed = (name ?? '').trim()
  return [timestamp, trimmed ? truncateReferenceName(trimmed) : ''].filter(Boolean).join(datedReferenceLabelSeparator) || trimmed || fallback
}

function truncateReferenceName(value: string, limit = 48) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

export function transcriptTimestamp(record: TranscriptRecord) {
  return record.createdAt || (record.date ? `${record.date}T00:00:00` : '')
}

export function transcriptTitle(record: TranscriptRecord, fallback = kindUntitledLabel('transcript')) {
  return record.name.trim() || fallback
}

export function transcriptDisplayName(record: TranscriptRecord) {
  const title = transcriptTitle(record, '')
  if (title) return title
  return transcriptCompactDateLabel(record) || transcriptTitle(record)
}

export function transcriptTabTitle(record: TranscriptRecord) {
  const name = transcriptTitle(record, '')
  if (name) return name.slice(0, 20)
  return transcriptCompactDateLabel(record) || kindNewLabel('transcript')
}

export function transcriptListTitle(record: TranscriptRecord) {
  const date = transcriptCompactDateLabel(record)
  return [date, transcriptTitle(record)].filter(Boolean).join(' · ')
}

export function paperListTitle<T extends Pick<PaperRecord, 'date' | 'name'>>(record: T) {
  const date = formatLocalDate(record.date, 'compactWeekdayDate')
  const name = record.name.trim() || kindUntitledLabel('paper')
  return [date, name].filter(Boolean).join(' · ')
}

function transcriptCompactDateLabel(record: TranscriptRecord) {
  return formatLocalDate(record.date || transcriptTimestamp(record), 'compactWeekdayDate')
}

function transcriptIdDatePart(date: Date) {
  return localCompactDateTime(date, '_')
}

/** Ids already taken: a list, or a predicate (e.g. a whole-vault read-model existence check). */
export type TakenIds = Iterable<string> | ((id: string) => boolean)

function takenIdPredicate(taken: TakenIds): (id: string) => boolean {
  if (typeof taken === 'function') return taken
  const ids = new Set(taken)
  return (id) => ids.has(id)
}

/**
 * `base` (a local time stamp) plus a crypto-random `_<4 base36>` part (W5): two devices that mint
 * one in the same second never pick the same id, and a clash with a local id draws again.
 */
function freshStampedId(base: string, taken: TakenIds) {
  const isTaken = takenIdPredicate(taken)
  for (;;) {
    const id = `${base}_${randomIdText(4)}`
    if (!isTaken(id)) return id
  }
}

export function createTranscriptIdForTime(date: Date, existingIds: TakenIds) {
  return freshStampedId(`transcript_${transcriptIdDatePart(date)}`, existingIds)
}

export function createPageIdForTime(date: Date, existingIds: TakenIds) {
  return freshStampedId(`paper_${localCompactDateTime(date, '_')}`, existingIds)
}

export function splitPeopleDraft(value: string) {
  return value.split(',').map((name) => name.trim()).filter(Boolean)
}

export function dateOnly(value: string | undefined) {
  return value?.slice(0, 10) ?? ''
}
