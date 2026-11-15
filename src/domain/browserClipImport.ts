import { asciiIdPart, createShortId } from './ids'
import { fnv1a32Hex } from './fnv1a'
import { localDateKey } from './dateKeys'
import { imageFormatFromBytes } from './imageFormat'
import { canonicalizeSourceUri, sourceAssetRoot, sourceIdForClipContent, sourceIdForWebUri, sha256Hex as defaultSha256Hex } from './sources'
import { createWebClipSourceRecord } from './sourceCreation'
import { extractReadableFromHtml } from './readableHtml'
import type { SourceRecord, NoteRecord, TaskRecord } from './types'
import { joinVaultPath } from './vaultPathIdentity'
import { recordWithDefaults } from './newRecord'
import { markdownTextLines } from './markdownLineEndings'

type BrowserClipScreenshotBytes = {
  bytes: Uint8Array
  extension?: string
}

export type BrowserClipImportInput = {
  title?: string
  url?: string
  excerpt?: string
  /** The companion note's body as the user wrote it (the extension popup's "Note Markdown"); never the page's text (F2). */
  noteMarkdown?: string
  pageHtml?: string
  screenshot?: {
    full?: BrowserClipScreenshotBytes
    thumbnail?: BrowserClipScreenshotBytes
  }
  task?: {
    title?: string
    dueDate?: string
    urgent?: boolean
    ownerId?: string
  }
  currentUserId?: string
  now: string
  createTaskId?: () => string
  hash?: (bytes: Uint8Array | string) => string | Promise<string>
}

type BrowserClipAssetPlan = {
  relativePath: string
  content: string | Uint8Array
  encoding?: 'utf8'
  commit: boolean
  skipIfExists?: boolean
}

/** @notObjectKind the objects one clip creates, one field each (not kind dispatch) */
export type BrowserClipImportPlan = {
  source: SourceRecord
  note: NoteRecord
  task?: TaskRecord
  assets: BrowserClipAssetPlan[]
}

export async function planBrowserClipImport(input: BrowserClipImportInput): Promise<BrowserClipImportPlan> {
  const hash = input.hash ?? defaultSha256Hex
  const taskTitle = input.task?.title?.trim() ?? ''
  const taskId = taskTitle ? input.createTaskId?.() ?? createShortId('task') : ''
  const pageHtmlRaw = input.pageHtml?.trim() ?? ''
  // F2: one extraction path. Whenever the page's HTML came (the extension always sends it, the
  // in-app browser too), readability runs on it, whatever note the user wrote: the extension and
  // the in-app browser make the same source for the same page.
  const readable = pageHtmlRaw ? extractReadableFromHtml(pageHtmlRaw) : null
  const excerpt = input.excerpt?.trim() ?? ''
  const pageUrl = input.url?.trim() ?? ''
  // F11: a clip without a URL (a selection only) is titled from the selection.
  const title = input.title?.trim() || readable?.title || selectionTitle(excerpt) || 'Untitled page'
  const linkLine = pageUrl ? `[${title}](${pageUrl})` : ''
  const readableBodyMarkdown = readable?.markdown ?? ''
  const readableMarkdown = readableBodyMarkdown
    ? [`# ${title}`, linkLine, readableBodyMarkdown].filter(Boolean).join('\n\n')
    : [`# ${title}`, linkLine, excerpt ? `> ${excerpt.replace(/\n/g, '\n> ')}` : ''].filter(Boolean).join('\n\n')
  const readableMarkdownHash = await hash(readableMarkdown)
  // F11: no URL, no made-up one: the source's uri stays empty and its id comes from its content.
  const canonicalUri = canonicalizeSourceUri(pageUrl)
  const sourceId = canonicalUri ? sourceIdForWebUri(canonicalUri) : sourceIdForClipContent(readableMarkdownHash)
  const assetRoot = sourceAssetRoot(sourceId)
  const readableMarkdownPath = `${assetRoot}/readable_${readableMarkdownHash.slice(0, 12)}.md`
  const assets: BrowserClipAssetPlan[] = [
    { relativePath: readableMarkdownPath, content: readableMarkdown, encoding: 'utf8', commit: true },
  ]

  // F10: the page's own HTML is never stored; the readable HTML is the inert document built
  // from the extracted text (`ReadableHtmlExtraction.html`).
  let readableHtmlPath = ''
  if (readable?.html) {
    const htmlHash = await hash(readable.html)
    readableHtmlPath = `${assetRoot}/readable_${htmlHash.slice(0, 12)}.html`
    assets.push({ relativePath: readableHtmlPath, content: readable.html, encoding: 'utf8', commit: true })
  }

  let screenshotHash = ''
  let screenshotPath = ''
  let screenshotThumbPath = ''
  if (input.screenshot?.full && input.screenshot.thumbnail) {
    screenshotHash = await hash(input.screenshot.full.bytes)
    // Each screenshot file is named by the hash of its own bytes, so a re-clip can tell that an
    // old one is still the file the clip wrote (`replacedClipAssets`).
    const thumbHash = await hash(input.screenshot.thumbnail.bytes)
    const name = safeAssetName(title)
    // The bytes decide the extension; the declared one (from a data-URL label) is only a fallback.
    const fullExtension = cleanExtension(imageFormatFromBytes(input.screenshot.full.bytes)?.extension ?? input.screenshot.full.extension ?? 'webp')
    const thumbExtension = cleanExtension(imageFormatFromBytes(input.screenshot.thumbnail.bytes)?.extension ?? input.screenshot.thumbnail.extension ?? fullExtension)
    screenshotPath = joinVaultPath(assetRoot, `screenshot_${screenshotHash.slice(0, 12)}-${name}.${fullExtension}`)
    screenshotThumbPath = joinVaultPath(assetRoot, `screenshot_${thumbHash.slice(0, 12)}-${name}_thumb.${thumbExtension}`)
    assets.push({ relativePath: screenshotPath, content: input.screenshot.full.bytes, commit: true, skipIfExists: true })
    assets.push({ relativePath: screenshotThumbPath, content: input.screenshot.thumbnail.bytes, commit: true, skipIfExists: true })
  }

  const source = createWebClipSourceRecord({
    id: sourceId,
    title,
    url: pageUrl,
    canonicalUri,
    contentHash: readableMarkdownHash,
    now: input.now,
    readableHtmlPath,
    readableMarkdownPath,
    // F2: while the page's HTML exists the readable text is the page's, never the title or excerpt.
    readableText: readable ? readable.text : excerpt || title,
    screenshotHash,
    screenshotPath,
    screenshotThumbPath,
  })

  const body = input.noteMarkdown?.trim() || [
    `# ${title}`,
    pageUrl ? `[Source](${pageUrl})` : '',
    excerpt ? `> ${excerpt.replace(/\n/g, '\n> ')}` : '',
  ].filter(Boolean).join('\n\n')
  const ownerId = input.task?.ownerId?.trim() || input.currentUserId?.trim() || ''
  const note: NoteRecord = recordWithDefaults('note', {
    id: companionNoteIdForSource(sourceId),
    body,
    createdAt: input.now,
    updatedAt: input.now,
    pinned: false,
    archived: false,
    sequence: 0,
    taskId: taskId || undefined,
    sourceId,
    sourceQuoteText: excerpt || undefined,
    people: ownerId ? [ownerId] : [],
  })
  const task: TaskRecord | undefined = taskId ? recordWithDefaults('task', {
    id: taskId,
    name: taskTitle,
    status: 'new',
    assignees: ownerId ? [ownerId] : [],
    sequence: 0,
    dueDate: isIsoDate(input.task?.dueDate) ? input.task?.dueDate : undefined,
    urgent: input.task?.urgent === true,
    sourceId,
    sourceQuoteText: excerpt || undefined,
    createdAt: input.now,
    updatedAt: input.now,
    pinned: false,
    archived: false,
  }) : undefined

  return { source, note, task, assets }
}

/** A selection's first line, cut to a title's length. */
function selectionTitle(selection: string) {
  const line = markdownTextLines(selection).map((part) => part.trim()).find(Boolean) ?? ''
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function safeAssetName(value: string) {
  return asciiIdPart(value.trim().replace(/\.[a-z0-9]+$/i, ''), '-').slice(0, 48) || 'screenshot'
}

function cleanExtension(value: string) {
  const normalized = value.trim().toLowerCase().replace(/^\./u, '')
  return /^[a-z0-9]{1,8}$/u.test(normalized) ? normalized : 'webp'
}

/** Fields a clip produces; everything else on an existing source is the user's. */
const reclippedSourceFields = [
  'contentHash',
  'readableExtractor',
  'readableExtractedAt',
  'readableHtmlPath',
  'readableMarkdownPath',
  'readableText',
  'screenshotHash',
  'screenshotPath',
  'screenshotThumbPath',
] as const satisfies ReadonlyArray<keyof SourceRecord>

/**
 * Re-clipping a page whose source already exists (the source id is derived from
 * the canonical URL) refreshes the clipped copy — readable text and HTML, the
 * screenshot and the content hash — and keeps everything else on the source: its
 * name, project, pin/archive state, createdAt and any other field (STORE-4).
 * The capture fields are one group (F7, plan B5): all of them are the new clip's, so a field
 * it did not produce (no screenshot this time) is cleared, never left from the earlier
 * capture, and that capture's files become replaced ones (`replacedClipAssets`).
 */
export function mergeReclippedSource(existing: SourceRecord, clipped: SourceRecord): SourceRecord {
  const next: SourceRecord = { ...existing, updatedAt: clipped.updatedAt }
  const fields = next as unknown as Record<string, unknown>
  for (const field of reclippedSourceFields) {
    const value = clipped[field]
    if (value !== undefined && value !== '') fields[field] = value
    else delete fields[field]
  }
  if (!next.uri && clipped.uri) next.uri = clipped.uri
  if (!next.canonicalUri && clipped.canonicalUri) next.canonicalUri = clipped.canonicalUri
  return next
}

/**
 * The companion note of a clip is named by its source (F7): clipping a page again finds the
 * note the first clip made instead of creating a second one. A note at this id that belongs
 * to another source (an fnv1a collision) is never touched; that clip gets a fresh note.
 */
export function companionNoteIdForSource(sourceId: string): string {
  return `note_${fnv1a32Hex(sourceId)}`
}

/**
 * A re-clip of a page whose companion note exists: the note is the user's (STORE-4), so its
 * body is only ever appended to, under a heading dated with the user's day (STORE-5), and only when the new clip's text is
 * not in it yet. A task the clip made is linked when the note has none. Null: nothing changes.
 */
export function mergeReclippedNote(existing: NoteRecord, clipped: NoteRecord): NoteRecord | null {
  const addition = clipped.body.trim()
  const addsBody = addition !== '' && !existing.body.includes(addition)
  const addsTask = !existing.taskId && Boolean(clipped.taskId)
  if (!addsBody && !addsTask) return null
  return {
    ...existing,
    ...(addsBody ? { body: `${existing.body.trimEnd()}\n\n## Clipped again ${localDateKey(new Date(clipped.updatedAt))}\n\n${addition}\n` } : {}),
    ...(addsTask ? { taskId: clipped.taskId } : {}),
    updatedAt: clipped.updatedAt,
  }
}

/** The capture files of a source, each written by the clip under its content hash. */
const clipAssetFields = [
  { field: 'readableMarkdownPath', name: /^readable_([^/]{12})\.md$/u },
  { field: 'readableHtmlPath', name: /^readable_([^/]{12})\.html$/u },
  { field: 'screenshotPath', name: /^screenshot_([^/]{12})-[^/]+\.[a-z0-9]{1,8}$/u },
  { field: 'screenshotThumbPath', name: /^screenshot_([^/]{12})-[^/]+_thumb\.[a-z0-9]{1,8}$/u },
] as const satisfies ReadonlyArray<{ field: keyof SourceRecord; name: RegExp }>

/** A capture file a re-clip replaced: `hashPart` is the content hash its name carries. */
export type ReplacedClipAsset = { path: string; hashPart: string; binary: boolean }

/**
 * The capture files of `existing` that `merged` (the re-clipped source) no longer names. Only
 * a file in the source's own asset folder whose name is the clip's own naming is listed: a
 * path the user pointed elsewhere is never a candidate. Whether the file still holds what the
 * clip wrote is the caller's check (its content hash against `hashPart`).
 */
export function replacedClipAssets(existing: SourceRecord, merged: SourceRecord): ReplacedClipAsset[] {
  const folder = `${sourceAssetRoot(existing.id)}/`
  const stillNamed = new Set(clipAssetFields.map(({ field }) => merged[field]).filter(Boolean))
  const replaced: ReplacedClipAsset[] = []
  for (const { field, name } of clipAssetFields) {
    const path = existing[field]
    if (!path || stillNamed.has(path) || !path.startsWith(folder)) continue
    const hashPart = name.exec(path.slice(folder.length))?.[1]
    if (hashPart) replaced.push({ path, hashPart, binary: field === 'screenshotPath' || field === 'screenshotThumbPath' })
  }
  return replaced
}
