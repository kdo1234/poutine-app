import type { ObjectKind } from './types'
import { idStartsWithPrefix } from './ids'
import { configuredObjectReferencePattern, isConfiguredObjectId } from './objectStorage'
import { objectKindForId } from './objectKindConfig'
import { safeExternalUrl } from './safeExternalUrl'
import { taskChecklistDropMarkdown } from './taskChecklistDrop'
import { decodeJsonOrThrow, isPartialRecord } from './jsonDecode'
import { escapeRegExp } from './regExpEscape'

export const objectReferenceDragMime = 'application/x-poutine-object-reference'
/** HTML5 drag types an object reference and a dropped link share. */
export const dragUriListType = 'text/uri-list'
export const dragPlainTextType = 'text/plain'
export const objectReferenceUrlPrefix = 'poutine://object/'

/** Characters that change what a markdown link label means (B16). */
const linkTextEscapes = new Set(['\\', '[', ']', '*', '_', '`'])

export function escapeMarkdownLinkText(value: string) {
  let out = ''
  for (const char of value) out += linkTextEscapes.has(char) ? `\\${char}` : char
  return out
}

function unescapeMarkdownLinkText(value: string) {
  return value.replace(/\\([\\[\]*_`])/gu, '$1')
}

export type ObjectReferenceLinkKind = ObjectKind | 'chat' | 'day'

export type ObjectReferenceLinkPayload = {
  id: string
  kind: ObjectReferenceLinkKind
  title: string
}

type DragDataReader = {
  getData: (format: string) => string
  types?: ArrayLike<string>
}

type DragDataWriter = {
  setData: (format: string, value: string) => void
}

/** `poutine://object/<id>`; with a vault id (a link that leaves the vault, such as a copied one) `?vault=<id>`. */
export function objectReferenceUrl(id: string, vaultId?: string) {
  const url = `${objectReferenceUrlPrefix}${encodeURIComponent(id)}`
  return vaultId ? `${url}?vault=${encodeURIComponent(vaultId)}` : url
}

export function objectReferenceMarkdown(payload: ObjectReferenceLinkPayload) {
  const title = payload.title.trim() || payload.id
  return `[${escapeMarkdownLinkText(title)}](${objectReferenceUrl(payload.id)})`
}

/**
 * A dropped object. A task dropped on a checklist becomes a linked task line, not a bare link
 * (TIN12, src/domain/taskChecklistDrop.ts). Anywhere else it stays the inline link, with the same
 * surrounding spaces as before.
 */
export function markdownForDroppedObject(payload: ObjectReferenceLinkPayload, onChecklist: boolean): string {
  const link = objectReferenceMarkdown(payload)
  return taskChecklistDropMarkdown(payload.kind, link, onChecklist) ?? ` ${link} `
}

export function setObjectReferenceDragData(dataTransfer: DragDataWriter, payload: ObjectReferenceLinkPayload) {
  dataTransfer.setData(objectReferenceDragMime, JSON.stringify(payload))
  dataTransfer.setData(dragUriListType, objectReferenceUrl(payload.id))
  dataTransfer.setData(dragPlainTextType, objectReferenceMarkdown(payload))
}

export type MarkdownLinkSpan = {
  /** Unescaped label. */
  text: string
  /** Label as written, escapes included. */
  rawText: string
  href: string
  start: number
  end: number
}

function escapedAt(text: string, index: number) {
  let slashes = 0
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) slashes += 1
  return slashes % 2 === 1
}

/** Counts the characters markdownLinkSpans visits, so a test can bound the work (SEC-R4). */
export const markdownLinkScanWork = { steps: 0 }

/**
 * Inline markdown links, including a label that contains `\[` or `\]` (B1).
 * Linear (SEC-R4, READ-2): every '[' that sits inside one label scan shares that scan's closing ']', an
 * unclosed label ends the search, and the href and title scans are cached the same way.
 */
export function markdownLinkSpans(markdown: string): MarkdownLinkSpan[] {
  const spans: MarkdownLinkSpan[] = []
  const length = markdown.length
  const quoteCache = new Map<string, { from: number; at: number }>()
  const nextQuote = (quote: string, from: number) => {
    const cached = quoteCache.get(quote)
    if (cached && cached.from <= from && (cached.at === -1 || from <= cached.at)) return cached.at
    markdownLinkScanWork.steps += 1
    const at = markdown.indexOf(quote, from)
    markdownLinkScanWork.steps += at === -1 ? length - from : at - from
    quoteCache.set(quote, { from, at })
    return at
  }
  let hrefCache: { from: number; end: number } | null = null
  for (let index = 0, step = 1; index < length; index += step, step = 1) {
    if (markdown[index] !== '[' || escapedAt(markdown, index)) continue
    let cursor = index + 1
    let closed = false
    while (cursor < length) {
      markdownLinkScanWork.steps += 1
      const char = markdown[cursor]
      if (char === '\\' && cursor + 1 < length) {
        cursor += 2
        continue
      }
      if (char === ']') {
        closed = true
        break
      }
      cursor += 1
    }
    // An unclosed label: every later unescaped '[' lies on the same scan path and is unclosed too.
    if (!closed) break
    const labelEnd = cursor
    const rawText = markdown.slice(index + 1, labelEnd)
    // Every other '[' before labelEnd shares this label end and fails or succeeds the same way.
    const skipLabel = () => {
      step += labelEnd - index
    }
    if (markdown[labelEnd + 1] !== '(') {
      skipLabel()
      continue
    }
    const hrefStart = labelEnd + 2
    let hrefEnd: number
    if (hrefCache && hrefCache.from <= hrefStart && hrefStart <= hrefCache.end) {
      hrefEnd = hrefCache.end
    } else {
      hrefEnd = hrefStart
      while (hrefEnd < length && markdown[hrefEnd] !== ')' && markdown[hrefEnd] !== ' ' && markdown[hrefEnd] !== '\n') {
        markdownLinkScanWork.steps += 1
        hrefEnd += 1
      }
      hrefCache = { from: hrefStart, end: hrefEnd }
    }
    let end: number
    if (markdown[hrefEnd] === ' ') {
      let titleCursor = hrefEnd
      while (markdown[titleCursor] === ' ' || markdown[titleCursor] === '\t') {
        markdownLinkScanWork.steps += 1
        titleCursor += 1
      }
      const quote = markdown[titleCursor]
      const closeAt = quote === '"' || quote === "'" ? nextQuote(quote, titleCursor + 1) : -1
      if (titleCursor === hrefEnd || closeAt === -1 || markdown[closeAt + 1] !== ')') {
        skipLabel()
        continue
      }
      end = closeAt + 2
    } else if (markdown[hrefEnd] !== ')') {
      skipLabel()
      continue
    } else {
      end = hrefEnd + 1
    }
    spans.push({
      text: unescapeMarkdownLinkText(rawText),
      rawText,
      href: markdown.slice(hrefStart, hrefEnd),
      start: index,
      end,
    })
    step += end - index - 1
  }
  return spans
}

export function objectReferenceIdsInMarkdown(markdown: string): string[] {
  return objectReferenceLinkLines(markdown).map((link) => link.id)
}

export type ObjectReferenceLinkLine = {
  id: string
  /** Zero-based line of the link (newline count before it). */
  line: number
  /** Zero-based index among links to this same id. */
  occurrence: number
}

/** Object links in document order, with the line and the occurrence of that id. The line is counted forward from the previous link, so a body is scanned once however many links it holds. */
export function objectReferenceLinkLines(markdown: string): ObjectReferenceLinkLine[] {
  const counts = new Map<string, number>()
  const lines: ObjectReferenceLinkLine[] = []
  let scannedTo = 0
  let line = 0
  for (const span of markdownLinkSpans(markdown)) {
    const id = objectReferenceIdFromUrl(span.href)
    if (!id) continue
    const target = Math.min(span.start, markdown.length)
    if (target < scannedTo) { scannedTo = 0; line = 0 }
    for (; scannedTo < target; scannedTo += 1) if (markdown.charCodeAt(scannedTo) === 10) line += 1
    const occurrence = counts.get(id) ?? 0
    counts.set(id, occurrence + 1)
    lines.push({ id, line, occurrence })
  }
  return lines
}

export function markdownMayContainObjectReference(value: string) {
  return value.includes(objectReferenceUrlPrefix)
}

/**
 * Rewrites object-link targets. A markdown label stays as written. A bare
 * `(poutine://object/<id>)` is the same target without a label. Unchanged
 * text is the same string.
 */
export function rewriteObjectLinksInMarkdown(body: string, redirectForId: (id: string) => string | undefined): string {
  const spans = markdownLinkSpans(body)
  const covered = spans.map((span) => [span.start, span.end] as [number, number])
  const edits: Array<{ start: number; end: number; text: string }> = []
  for (const span of spans) {
    const id = objectReferenceIdFromUrl(span.href)
    const redirect = id ? redirectForId(id) : undefined
    if (redirect && redirect !== id) {
      edits.push({ start: span.start, end: span.end, text: `[${span.rawText}](${objectReferenceUrl(redirect)})` })
    }
  }
  const parenUrl = new RegExp(`\\(${escapeRegExp(objectReferenceUrlPrefix)}([^)\\s]+)\\)`, 'gu')
  for (const match of body.matchAll(parenUrl)) {
    const start = match.index ?? 0
    if (rangeCovers(covered, start)) continue
    let id = match[1] ?? ''
    try { id = decodeURIComponent(id) } catch {
      // best-effort: a malformed percent-encoding keeps the raw path
    }
    if (!isObjectReferenceId(id)) continue
    const redirect = redirectForId(id)
    if (!redirect || redirect === id) continue
    edits.push({ start, end: start + match[0].length, text: `(${objectReferenceUrl(redirect)})` })
  }
  if (edits.length === 0) return body
  edits.sort((left, right) => left.start - right.start)
  let out = ''
  let cursor = 0
  for (const edit of edits) {
    out += body.slice(cursor, edit.start) + edit.text
    cursor = edit.end
  }
  return out + body.slice(cursor)
}

/**
 * Share/export text (X14). An object link becomes its live title, or the label it
 * was written with. An external link becomes its URL. No `poutine://` link remains.
 */
export function toPortableMarkdown(body: string, titleForId: (id: string) => string | undefined = () => undefined): string {
  const spans = markdownLinkSpans(body)
  let out = ''
  let cursor = 0
  for (const span of spans) {
    out += body.slice(cursor, span.start)
    const id = objectReferenceIdFromUrl(span.href)
    if (id) out += titleForId(id)?.trim() || span.text.trim() || id
    else {
      const safe = safeExternalUrl(span.href)
      const external = Boolean(safe && (safe.startsWith('http:') || safe.startsWith('https:') || safe.startsWith('mailto:')))
      out += external ? safe! : span.text.trim()
    }
    cursor = span.end
  }
  out += body.slice(cursor)
  return out.replace(new RegExp(`${escapeRegExp(objectReferenceUrlPrefix)}[^\\s)]+`, 'gu'), (raw) => {
    const id = objectReferenceIdFromUrl(raw)
    if (!id) return ''
    return titleForId(id)?.trim() || id
  })
}

function isRawObjectAddress(value: string) {
  return value.startsWith(objectReferenceUrlPrefix) || Boolean(objectReferenceIdFromUrl(value))
}

/**
 * Hover preview in the link popover. An object link shows its live title, then
 * the label it was written with, then its id. Never the raw poutine:// address.
 * Any other link still shows its address.
 */
export function objectLinkPreviewLabel(
  href: string,
  writtenLabel: string,
  titleForId?: (id: string) => string | undefined,
): string {
  const id = objectReferenceIdFromUrl(href)
  if (!id) return href
  const live = titleForId?.(id)?.trim() ?? ''
  if (live && live !== id && !isRawObjectAddress(live)) return live
  const written = writtenLabel.trim()
  if (written && written !== id && !isRawObjectAddress(written)) return written
  return id
}

function rangeCovers(ranges: Array<[number, number]>, index: number) {
  return ranges.some(([start, end]) => index >= start && index < end)
}

/**
 * Turns bare object ids in chat text into links (B2, B3). Skips fenced code, inline
 * code, URLs and existing links, including a label that contains `\]`. `idExists`
 * omitted links every configured id; a caller that knows the vault passes false for
 * an id that is not in it.
 */
export function linkBareObjectIds(text: string, idExists?: (id: string) => boolean): string {
  const ranges: Array<[number, number]> = []
  const add = (start: number, end: number) => {
    if (end > start) ranges.push([start, end])
  }
  for (const match of text.matchAll(/```[\s\S]*?```|~~~[\s\S]*?~~~/gu)) add(match.index ?? 0, (match.index ?? 0) + match[0].length)
  for (const match of text.matchAll(/`[^`\n]+`/gu)) {
    const start = match.index ?? 0
    if (!rangeCovers(ranges, start)) add(start, start + match[0].length)
  }
  for (const match of text.matchAll(/https?:\/\/[^\s<>)]+/gu)) {
    const start = match.index ?? 0
    if (!rangeCovers(ranges, start)) add(start, start + match[0].length)
  }
  for (const span of markdownLinkSpans(text)) add(span.start, span.end)
  return text.replace(configuredObjectReferencePattern(), (match, id: string, offset: number) => {
    if (rangeCovers(ranges, offset)) return match
    if (!isObjectReferenceId(id)) return match
    const kind = kindFromObjectReferenceId(id)
    if (!kind || (idExists && !idExists(id))) return match
    return objectReferenceMarkdown({ id, kind, title: id })
  })
}

const dayReferenceIdPattern = /^(?:day|date):\d{4}-\d{2}-\d{2}$/u

/** An id a `poutine://object/` link may name: an object or chat id of a configured kind, or a day (Y14). */
export function isObjectReferenceId(id: string) {
  return isConfiguredObjectId(id) || dayReferenceIdPattern.test(id)
}

export type ObjectReferenceTarget = {
  id: string
  /** The vault the link was made in, when it names one (`?vault=<vault id>`); in-vault links do not. */
  vaultId: string | null
}

/**
 * A `poutine://object/<id>[?vault=<vault id>]` link's target, or null when it is not one or its
 * id is not a valid object, chat or day id (Y14): no path is ever built from an unchecked id.
 */
/** The decoded path of a `poutine://object/` URL, raw when `%` is malformed. Empty when it is not one. */
export function objectReferencePathFromUrl(value: string): string {
  if (!value.startsWith(objectReferenceUrlPrefix)) return ''
  const rest = value.slice(objectReferenceUrlPrefix.length)
  const queryAt = rest.indexOf('?')
  const path = queryAt < 0 ? rest : rest.slice(0, queryAt)
  try {
    return decodeURIComponent(path)
  } catch {
    // best-effort: a malformed percent-encoding keeps the raw path
    return path
  }
}

export function objectReferenceTargetFromUrl(value: string): ObjectReferenceTarget | null {
  if (!value.startsWith(objectReferenceUrlPrefix)) return null
  const id = objectReferencePathFromUrl(value)
  if (!id || !isObjectReferenceId(id)) return null
  const rest = value.slice(objectReferenceUrlPrefix.length)
  const queryAt = rest.indexOf('?')
  const vaultId = queryAt < 0 ? '' : new URLSearchParams(rest.slice(queryAt + 1)).get('vault')?.trim() ?? ''
  return { id, vaultId: vaultId || null }
}

export function objectReferenceIdFromUrl(value: string) {
  return objectReferenceTargetFromUrl(value)?.id ?? ''
}

export function objectReferencePayloadFromDrag(dataTransfer: DragDataReader): ObjectReferenceLinkPayload | null {
  const rawPayload = dataTransfer.getData(objectReferenceDragMime)
  if (rawPayload) {
    try {
      const parsed = decodeJsonOrThrow(rawPayload, isPartialRecord<ObjectReferenceLinkPayload>)
      if (parsed.id && parsed.kind && parsed.title) {
        return { id: parsed.id, kind: parsed.kind, title: parsed.title }
      }
    } catch {
      // best-effort: a drag payload that does not parse is not a reference
      return null
    }
  }
  const uriId = objectReferenceIdFromUrl(dataTransfer.getData(dragUriListType))
  const uriKind = uriId ? kindFromObjectReferenceId(uriId) : null
  if (uriId && uriKind) return { id: uriId, kind: uriKind, title: uriId }
  return null
}

export function hasObjectReferenceDragData(dataTransfer: DragDataReader) {
  return Array.from(dataTransfer.types ?? []).includes(objectReferenceDragMime)
    || Boolean(objectReferencePayloadFromDrag(dataTransfer))
}

/**
 * A paste that is only an object link or an object id. A live label that is
 * not the id replaces the written title. Ordinary text, including an id inside
 * a sentence, stays null so the editor pastes it unchanged.
 */
export function objectLinkFromPastedText(
  text: string,
  titleForId?: (id: string) => string | undefined,
): ObjectReferenceLinkPayload | null {
  const trimmed = text.trim()
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return null
  const pasted = pastedObjectLink(trimmed)
  if (!pasted) return null
  const live = titleForId?.(pasted.id)?.trim() ?? ''
  const title = live && live !== pasted.id ? live : pasted.title.trim() || pasted.id
  return { ...pasted, title }
}

function pastedObjectLink(trimmed: string): ObjectReferenceLinkPayload | null {
  const fromUrl = objectReferenceTargetFromUrl(trimmed)
  if (fromUrl) {
    const kind = kindFromObjectReferenceId(fromUrl.id)
    return kind ? { id: fromUrl.id, kind, title: fromUrl.id } : null
  }
  const spans = markdownLinkSpans(trimmed)
  const span = spans.length === 1 ? spans[0] : undefined
  if (span && span.start === 0 && span.end === trimmed.length) {
    const id = objectReferenceIdFromUrl(span.href)
    const kind = id ? kindFromObjectReferenceId(id) : null
    if (!id || !kind) return null
    return { id, kind, title: span.text.trim() || id }
  }
  if (!isObjectReferenceId(trimmed)) return null
  const kind = kindFromObjectReferenceId(trimmed)
  return kind ? { id: trimmed, kind, title: trimmed } : null
}

/** The object kind of a workspace object id (never chat or day), or null. */
export function workspaceObjectKindFromId(id: string): ObjectKind | null {
  const kind = kindFromObjectReferenceId(id)
  return kind === 'chat' || kind === 'day' || kind === null ? null : kind
}

/** Kind of an id. Chat and day ids are decided here. An unknown id is null, never a task (C3, B6). */
export function kindFromObjectReferenceId(id: string): ObjectReferenceLinkKind | null {
  const normalized = id.trim()
  const objectKind = objectKindForId(normalized)
  if (objectKind) return objectKind
  if (idStartsWithPrefix(normalized, 'chat')) return 'chat'
  if (normalized.startsWith('day:') || normalized.startsWith('date:')) return 'day'
  return null
}

/** Nested values are walked through this depth by both the reference index and the person-merge rewrite, so they agree on which links exist. */
export const maxObjectReferenceDepth = 8
