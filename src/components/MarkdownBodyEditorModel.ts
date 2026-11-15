import { safeExternalUrl } from '../domain/safeExternalUrl'
import type { ToMarkdownOptions } from '@mdxeditor/editor'
import { vaultWriteCoordinatorFor } from '../services/vaultWriteCoordinatorRegistry'
import { scopedShortcutKey, shortcutHint } from '../app/keyboardMatch'
import type { DeviceClass } from '../app/deviceClass'
import type { editorShortcuts } from '../menu/editorShortcuts.gen'
import { platformApi } from '../platform/platformApi'
import { detectMarkdownStyle, type MarkdownStyle } from '../domain/markdownStructure'
import { imageFormatFromBlob } from '../domain/imageFormat'
import { inspectIntakeFile } from '../domain/fileIntake'
import { AssetManager } from './markdownAssetManager'
import { recordNoteDraftAssetFiles } from '../app/noteDraftAssets'
import { objectReferenceUrlPrefix } from '../domain/objectReferenceLinks'
import { foldSearch } from '../domain/textFold'
import { atxHeading, fencedBlockBody, fencedBlockRanges, removeAngleSpans, replaceLinkLabels } from '../domain/lineScan'
import { trimTrailingChar } from '../domain/trailingTrim'

type NoteEditorShortcutId = Extract<(typeof editorShortcuts)[number], { scope: 'editor:note' }>['id']

/** The document an editor shows (vault and note): a change of it replaces the editor's text. */
export function markdownDocumentKey(vaultPath: string, noteId: string) {
  return `${vaultPath}\u0000${noteId}`
}

export type NoteHeading = {
  id: string
  text: string
  level: 1 | 2 | 3 | 4 | 5 | 6
  lineIndex: number
}

export type MarkdownCommandId =
  // The toolbar's two-step buttons: each opens a row of the commands below it.
  | 'format-menu'
  | 'heading'
  | 'list-menu'
  | 'insert-menu'
  // Format
  | 'bold'
  | 'italic'
  | 'strikethrough'
  | 'quote'
  | 'code'
  // Heading (the text style of the caret's line)
  | 'style-body'
  | 'style-h1'
  | 'style-h2'
  | 'style-h3'
  | 'style-h4'
  | 'style-code-block'
  // List
  | 'numbered-list'
  | 'bullet-list'
  | 'check-list'
  | 'indent'
  | 'outdent'
  // Insert
  | 'link'
  | 'image'
  | 'attach'
  | 'object-link'
  | 'insert-view'
  | 'table'
  | 'divider'
  // A table cell's row and column commands (the keyboard pill while the caret is in a table)
  | 'table-add-row'
  | 'table-add-column'
  | 'table-remove-row'
  | 'table-remove-column'
  | 'undo'
  | 'redo'
  | 'promote-task'
  // The view group: always in reach, in either view mode
  | 'dictation'
  | 'copy'
  | 'source-toggle'
  | 'contents'
  // Touch only: the keyboard pill and the bar shown while the keyboard is hidden
  | 'dismiss-keyboard'
  | 'capture'
  | 'new-note'

export type MarkdownCommand = {
  id: MarkdownCommandId
  label: string
  /** The hint as the Mac writes it; markdownCommandById re-writes it for the device class. */
  shortcut?: string
  accelerator?: string
}

function markdownCommand(id: MarkdownCommandId, label: string, shortcutId?: NoteEditorShortcutId): MarkdownCommand {
  // The tooltip hint is the registry's key (S1): menu-actions.yaml shortcuts, scope editor:note.
  const accelerator = shortcutId ? scopedShortcutKey(shortcutId) : undefined
  return { id, label, shortcut: accelerator ? shortcutHint(accelerator) : undefined, accelerator }
}

/**
 * Every note editor command, on every platform (docs/ui-component-strategy.md "Note Editor
 * Toolbar"). The toolbars below only arrange these ids; markdown-only formatting, so no
 * underline or highlight.
 */
export const markdownCommands: MarkdownCommand[] = [
  markdownCommand('format-menu', 'Format'),
  markdownCommand('heading', 'Heading', 'note.heading'),
  markdownCommand('list-menu', 'List'),
  markdownCommand('insert-menu', 'Insert'),
  markdownCommand('bold', 'Bold', 'note.bold'),
  markdownCommand('italic', 'Italic', 'note.italic'),
  markdownCommand('strikethrough', 'Strikethrough'),
  markdownCommand('quote', 'Quote'),
  markdownCommand('code', 'Code', 'note.code'),
  markdownCommand('style-body', 'Normal text'),
  markdownCommand('style-h1', 'Heading 1'),
  markdownCommand('style-h2', 'Heading 2'),
  markdownCommand('style-h3', 'Heading 3'),
  markdownCommand('style-h4', 'Heading 4'),
  markdownCommand('style-code-block', 'Code block'),
  markdownCommand('numbered-list', 'Numbered list'),
  markdownCommand('bullet-list', 'Bulleted list'),
  markdownCommand('check-list', 'Checklist', 'note.check-list'),
  markdownCommand('indent', 'Indent'),
  markdownCommand('outdent', 'Outdent'),
  markdownCommand('link', 'Link', 'note.link'),
  markdownCommand('image', 'Image'),
  markdownCommand('attach', 'Attach'),
  markdownCommand('object-link', 'Object link'),
  markdownCommand('insert-view', 'Insert view'),
  markdownCommand('table', 'Table'),
  markdownCommand('divider', 'Divider'),
  markdownCommand('table-add-row', 'Add row'),
  markdownCommand('table-add-column', 'Add column'),
  markdownCommand('table-remove-row', 'Delete row'),
  markdownCommand('table-remove-column', 'Delete column'),
  markdownCommand('undo', 'Undo', 'note.undo'),
  markdownCommand('redo', 'Redo', 'note.redo'),
  // Acts on the checklist item under the caret: the touch/keyboard path to the hover-only
  // Promote affordance. Hidden when the editor has no handler.
  markdownCommand('promote-task', 'Promote to task', 'note.promote-task'),
  markdownCommand('dictation', 'Dictate'),
  markdownCommand('copy', 'Copy markdown'),
  markdownCommand('source-toggle', 'Markdown source'),
  markdownCommand('contents', 'Contents'),
  markdownCommand('dismiss-keyboard', 'Hide keyboard'),
  markdownCommand('capture', 'Capture'),
  markdownCommand('new-note', 'New note'),
]

const commandById = new Map(markdownCommands.map((command) => [command.id, command]))

/** A command with its tooltip hint written for the device class (Ctrl+B on Windows, ⌘B on the Mac). */
export function markdownCommandById(id: MarkdownCommandId, deviceClass?: DeviceClass): MarkdownCommand {
  const command = commandById.get(id)
  if (!command) throw new Error(`Unknown markdown command ${id}`)
  return command.accelerator && deviceClass ? { ...command, shortcut: shortcutHint(command.accelerator, deviceClass) } : command
}

export type MarkdownMenuId = 'format-menu' | 'heading' | 'list-menu' | 'insert-menu'

/** The commands a two-step toolbar button opens, in the order its row shows them. One set on every platform. */
export const markdownMenuCommandIds = {
  'format-menu': ['bold', 'italic', 'strikethrough', 'quote', 'code'],
  heading: ['style-body', 'style-h1', 'style-h2', 'style-h3', 'style-h4', 'style-code-block'],
  'list-menu': ['numbered-list', 'bullet-list', 'check-list', 'indent', 'outdent'],
  'insert-menu': ['link', 'image', 'attach', 'object-link', 'insert-view', 'table', 'divider'],
} as const satisfies Record<MarkdownMenuId, readonly MarkdownCommandId[]>

export function isMarkdownMenuId(id: MarkdownCommandId): id is MarkdownMenuId {
  return id in markdownMenuCommandIds
}

/**
 * The note editor's toolbars (docs/ui-component-strategy.md "Note Editor Toolbar"), each a list
 * of button groups with a divider between groups:
 * - `bar`: the top toolbar (Mac, iPad at regular width), whose `bar-pinned` group stays at its end;
 * - `pill`: the strip above the on-screen keyboard (iPhone, iPad in a narrow window), with
 *   `pill-table` in a table cell and `pill-source` in the markdown source view;
 * - `bottom`: the bar shown with the pill while the keyboard is hidden.
 * Promote to task is on the pill only while the caret is in a checklist item.
 */
export type NoteToolbarSurface = 'bar' | 'bar-pinned' | 'pill' | 'pill-table' | 'pill-source' | 'bottom'

export const noteToolbarLayout: Record<NoteToolbarSurface, readonly (readonly MarkdownCommandId[])[]> = {
  bar: [['format-menu', 'heading', 'list-menu', 'insert-menu'], ['undo', 'redo'], ['promote-task']],
  'bar-pinned': [['dictation', 'copy', 'source-toggle', 'contents']],
  pill: [['format-menu', 'heading', 'list-menu', 'insert-menu'], ['undo', 'promote-task'], ['dictation', 'dismiss-keyboard']],
  'pill-table': [['table-add-row', 'table-add-column', 'table-remove-row', 'table-remove-column'], ['dismiss-keyboard']],
  'pill-source': [['source-toggle'], ['dismiss-keyboard']],
  bottom: [['source-toggle', 'contents'], ['check-list', 'attach', 'capture', 'new-note']],
}

/** Every command a surface shows, in order (tests, and a surface's flat list). */
export function noteToolbarCommandIds(surface: NoteToolbarSurface): MarkdownCommandId[] {
  return noteToolbarLayout[surface].flat()
}

/** Commands only a touch device offers: the camera and photo library, and the keyboard and capture controls. */
export const touchOnlyMarkdownCommandIds: ReadonlySet<MarkdownCommandId> = new Set(['attach', 'dismiss-keyboard', 'capture', 'new-note'])

export function removeMarkdownImageSource(markdown: string, source: string) {
  return AssetManager.removeMarkdownImageSource(markdown, source)
}

/**
 * mdast-util-to-markdown escapes every `[` in prose, so typing `[bank]` saved
 * `\[bank]`. Undo that for a balanced `\[text]` pair when the unescaped form
 * cannot become markdown syntax: not a task marker (`[ ]`/`[x]`/`[]`), not a
 * footnote (`[^…]`), not an image (`![`), and not followed by `(`, `[` or `:`
 * (inline link, full/collapsed reference, definition). Link labels keep their
 * escapes. `after` is the character that follows this text node's output.
 */
export function unescapePlainMarkdownBrackets(value: string, after = '') {
  return unescapeWikilinkOpeners(value, after).replace(/(?<!\\)(\\+)\[([^[\]\\\n]*)\](?=([\s\S]?))/gu, (match, run: string, content: string, next: string, offset: number) => {
    const backslashes = run.slice(0, -1)
    if (backslashes.length % 2 === 1) return match
    const following = next || (offset + match.length === value.length ? after : '')
    if (/^[ xX]?$/u.test(content) || content.startsWith('^')) return match
    if (following === '(' || following === '[' || following === ':') return match
    if (offset > 0 && value[offset - 1] === '!') return match
    return `${backslashes}[${content}]`
  })
}

/**
 * Wikilink text (R4d A2b): `[[Acme launch]]`, or a typed `[[Acm` prefix, serialized as `\[[…` or
 * `\[\[…`. Write the `[[` as typed, unless the `]]` that closes it is followed by `(` or `[`, where
 * the brackets would turn into a link label.
 */
function unescapeWikilinkOpeners(value: string, after: string) {
  return value.replace(/(?<!\\)(\\+)\[\\?\[/gu, (match, run: string, offset: number) => {
    const backslashes = run.slice(0, -1)
    if (backslashes.length % 2 === 1) return match
    const rest = value.slice(offset + match.length)
    const close = rest.indexOf(']]')
    const following = close < 0 ? '' : (rest[close + 2] ?? after)
    if (following === '(' || following === '[') return match
    return `${backslashes}[[`
  })
}

type MarkdownTextHandler =NonNullable<NonNullable<ToMarkdownOptions['handlers']>['text']>

/** Escapes an object link's label keeps: the link codec's (B16, `escapeMarkdownLinkText`) plus `<` and `&` (HTML, entities). */
const objectLinkLabelEscapes = new Set(['\\', '[', ']', '*', '_', '`', '<', '&'])

/**
 * An object link's label as the `[[` picker and the link codec write it (A2b): mdast's other
 * escapes (`2+2\=4`) are dropped, so a picked title is saved as typed. `\\` pairs stay pairs.
 */
function objectLinkLabelMarkdown(safe: string) {
  return safe.replace(/\\(.)/gu, (match, char: string) => (objectLinkLabelEscapes.has(char) ? match : char))
}

function isObjectLink(node: unknown) {
  const link = node as { type?: string; url?: unknown } | undefined
  return link?.type === 'link' && typeof link.url === 'string' && link.url.startsWith(objectReferenceUrlPrefix)
}

const plainBracketTextHandler: MarkdownTextHandler = (node, parent, state, info) => {
  const safe = state.safe((node as { value: string }).value, info)
  if (state.stack.includes('label') || state.stack.includes('reference')) return isObjectLink(parent) ? objectLinkLabelMarkdown(safe) : safe
  return unescapePlainMarkdownBrackets(safe, info.after)
}

/** Serializer options for the rich editor (MDXEditor's default plus bracket handling). */
export const markdownEditorToMarkdownOptions: ToMarkdownOptions = {
  listItemIndent: 'one',
  handlers: { text: plainBracketTextHandler },
}

/**
 * Serializer options that write a note back in the style it already uses
 * (bullet, emphasis, strong, fence and rule markers), so editing one word does
 * not rewrite every `- item` as `* item`. Notes without lists/rules get `-`.
 */
export function markdownEditorToMarkdownOptionsFor(markdown: string): ToMarkdownOptions {
  return markdownEditorToMarkdownOptionsForStyle(detectMarkdownStyle(markdown))
}

export function markdownEditorToMarkdownOptionsForStyle(style: MarkdownStyle): ToMarkdownOptions {
  return {
    ...markdownEditorToMarkdownOptions,
    bullet: style.bullet ?? '-',
    rule: style.rule ?? '-',
    ...(style.emphasis ? { emphasis: style.emphasis } : {}),
    ...(style.strong ? { strong: style.strong } : {}),
    ...(style.fence ? { fence: style.fence } : {}),
  }
}

const compactTableDelimiterRow = /^\|(?:[ \t]*:?-:?[ \t]*\|)+[ \t]*$/gmu

export function normalizeVaultMarkdown(markdown: string) {
  return markdown
    .replace(/&#x20;|&#32;/gi, ' ')
    // A Tab after the first character of a line (the serializer escapes one before a line end): not at line start, where a raw Tab is an indented code block.
    .replace(/(?<=[^\n])&#x0*9;|(?<=[^\n])&#0*9;/gi, '\t')
    // Compact (unaligned) table serialization writes `| - |`; keep the conventional `| --- |` (N1).
    .replace(compactTableDelimiterRow, (row) => row.replace(/(:?)-(:?)/gu, '$1---$2'))
}

const defaultMarkdownCodeBlockLanguage = 'text'

function fencedCodeBlockMarkdown(value: string) {
  return `\`\`\`${defaultMarkdownCodeBlockLanguage}\n${trimTrailingChar(value, '\n')}\n\`\`\``
}

export function toggleMarkdownCodeBlockInDocument(markdown: string, selectedMarkdown: string) {
  const selected = selectedMarkdown.trim()
  if (!selected) return { markdown, changed: false }
  const fenceBody = fencedBlockBody(selected)
  const selectedFence = fenceBody !== null
  const replacement = fenceBody !== null ? trimTrailingChar(fenceBody, '\n') : fencedCodeBlockMarkdown(selected)
  const fencedRanges = fencedBlockRanges(markdown)
  const overlapsFence = (start: number, end: number) => fencedRanges.some((range) => start < range.end && end > range.start)
  const replaceAt = (index: number, search: string) => ({
    markdown: `${markdown.slice(0, index)}${replacement}${markdown.slice(index + search.length)}`,
    changed: true,
  })
  const exactIndex = markdown.indexOf(selectedMarkdown)
  if (exactIndex >= 0) {
    if (!selectedFence && overlapsFence(exactIndex, exactIndex + selectedMarkdown.length)) return { markdown, changed: false }
    return replaceAt(exactIndex, selectedMarkdown)
  }
  const trimmedIndex = markdown.indexOf(selected)
  if (trimmedIndex >= 0) {
    if (!selectedFence && overlapsFence(trimmedIndex, trimmedIndex + selected.length)) return { markdown, changed: false }
    return replaceAt(trimmedIndex, selected)
  }
  if (!selectedFence && fencedRanges.length > 0) {
    for (const range of fencedRanges) {
      const fencedMarkdown = markdown.slice(range.start, range.end)
      if (fencedMarkdown.includes(selected)) return { markdown, changed: false }
    }
  }
  if (selectedFence) {
    const fenceIndex = markdown.indexOf(selected)
    if (fenceIndex >= 0) return replaceAt(fenceIndex, selected)
  }
  return { markdown, changed: false }
}

function headingAnchorId(text: string) {
  // In-document id (D10): the D2 fold keeps letters and digits of every script, so a CJK heading stays readable.
  return foldSearch(text).replace(/ /gu, '-') || 'heading'
}

function stripMarkdownHeadingLabel(value: string) {
  const withoutImages = value
    .replace(/\\([\\`*_[\]{}()#+\-.!>])/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
  return removeAngleSpans(replaceLinkLabels(withoutImages)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~]+/g, ''))
    .trim()
}

/**
 * Each heading's number in the note's Contents, by structure: 1, 1.1, 1.2, 2. The shallowest level
 * the note uses is the top, and a skipped level counts as one step down (an H3 under an H1 is 1.1).
 */
export function noteHeadingNumbers(headings: readonly Pick<NoteHeading, 'level'>[]): string[] {
  const levels: number[] = []
  const counters: number[] = []
  return headings.map(({ level }) => {
    while (levels.length > 0 && (levels[levels.length - 1] ?? 0) >= level) levels.pop()
    levels.push(level)
    const depth = levels.length - 1
    counters.length = depth + 1
    counters[depth] = (counters[depth] ?? 0) + 1
    return counters.join('.')
  })
}

export function parseNoteHeadings(markdown: string): NoteHeading[] {
  const headings: NoteHeading[] = []
  const occurrences = new Map<string, number>()
  let fenced = false
  for (const [lineIndex, line] of markdown.split(/\r?\n/).entries()) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const match = atxHeading(line)
    if (!match) continue
    const text = stripMarkdownHeadingLabel(match.text)
    if (!text) continue
    const baseId = headingAnchorId(text)
    const nextOccurrence = (occurrences.get(baseId) ?? 0) + 1
    occurrences.set(baseId, nextOccurrence)
    headings.push({
      id: nextOccurrence === 1 ? baseId : `${baseId}-${nextOccurrence}`,
      text,
      level: match.hashes.length as NoteHeading['level'],
      lineIndex,
    })
  }
  return headings
}

async function blobToBytes(blob: Blob) {
  const buffer = await blob.arrayBuffer()
  return new Uint8Array(buffer)
}

async function imageElementFromFile(file: File) {
  const objectUrl = URL.createObjectURL(file)
  const image = new Image()
  image.decoding = 'async'
  image.src = objectUrl
  try {
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function scaledSize(width: number, height: number, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function compressedImageBlob(file: File, maxEdge: number, quality: number, mime: string = AssetManager.compressedMime) {
  const image = await imageElementFromFile(file)
  const size = scaledSize(image.naturalWidth || image.width, image.naturalHeight || image.height, maxEdge)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Unable to prepare image canvas.')
  context.drawImage(image, 0, 0, size.width, size.height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality))
  if (!blob) throw new Error('Unable to compress image.')
  return blob
}

/**
 * `'inline'` (default): pasted/dropped images, 700 px full + 360 px thumbnail, WebP where the
 * platform's canvas encodes it and otherwise what it returned (PNG on iOS), named by the bytes.
 * `'photo'` (N1, the iPhone/iPad attach/camera path): full image downscaled to a
 * 2048 px long edge (never upscaled), HEIC when the platform's canvas encoder
 * produces HEIC and JPEG otherwise; the 360 px thumbnail is JPEG, which every
 * platform decodes, so the note shows it inline everywhere.
 */
export type NoteImageProfile = 'inline' | 'photo'

async function encodedImageFormat(blob: Blob) {
  const format = await imageFormatFromBlob(blob)
  if (!format) throw new Error('Unable to identify the compressed image format.')
  return format
}

async function savePhotoNoteImage(options: { file: File; vaultPath: string; noteId: string }, write: (path: string, bytes: Uint8Array) => Promise<unknown>) {
  const baseName = `${AssetManager.assetId()}-${AssetManager.sanitizeAssetName(options.file.name)}`
  const heic = await compressedImageBlob(options.file, AssetManager.photoMaxEdge, 0.8, 'image/heic')
  // Sniff the bytes, not blob.type: WebKit on iOS labels its PNG fallback "image/heic".
  const isHeic = (await imageFormatFromBlob(heic))?.extension === 'heic'
  const fullBlob = isHeic ? heic : await compressedImageBlob(options.file, AssetManager.photoMaxEdge, 0.85, 'image/jpeg')
  const thumbBlob = await compressedImageBlob(options.file, AssetManager.thumbnailMaxEdge, 0.78, 'image/jpeg')
  const fullRelative = `${baseName}.${isHeic ? 'heic' : 'jpg'}`
  const thumbRelative = `${baseName}${isHeic ? '_thumb-heic' : '_thumb'}.jpg`
  const fullPath = AssetManager.markdownSourceToVaultPath(options.vaultPath, options.noteId, fullRelative)
  const thumbPath = AssetManager.markdownSourceToVaultPath(options.vaultPath, options.noteId, thumbRelative)
  await write(fullPath, await blobToBytes(fullBlob))
  await write(thumbPath, await blobToBytes(thumbBlob))
  return { fullRelative, thumbRelative, fullPath, thumbPath }
}

/**
 * A downloaded remote image, re-encoded before it is cached (SEC-2): drawing it to a canvas
 * keeps only pixels (no metadata, never a script), downscaled to a 2048 px long edge. WebP
 * where the canvas encodes it, otherwise what it returned (PNG on iOS); named by its bytes.
 */
export async function encodeRemoteImage(bytes: Uint8Array, mimeType: string): Promise<{ bytes: Uint8Array; extension: string }> {
  const file = new File([bytes.slice().buffer], 'remote-image', { type: mimeType })
  const blob = await compressedImageBlob(file, AssetManager.photoMaxEdge, 0.86)
  const format = await encodedImageFormat(blob)
  return { bytes: await blobToBytes(blob), extension: format.extension }
}

export async function saveCompressedNoteImage(options: { file: File; vaultPath: string; noteId: string; profile?: NoteImageProfile }) {
  const api = platformApi()
  if (!api?.writeBinaryFile) throw new Error('Binary vault writes are unavailable.')
  // Intake checks the size before the image is decoded (F3); the refusal is the error's message.
  const intake = await inspectIntakeFile(options.file, 'note')
  if (!intake.ok) throw new Error(intake.message)
  // Asset bytes are write-coordinator jobs, like every vault write (STORE-9).
  const coordinator = vaultWriteCoordinatorFor(options.vaultPath)
  // Asset names carry a fresh random id: every file written here is created by this session
  // (noteDraftAssets.ts deletes them if the note's draft is discarded unsaved).
  const writeAsset = async (path: string, bytes: Uint8Array) => {
    await coordinator.writeVaultFile(options.vaultPath, path, bytes)
    recordNoteDraftAssetFiles(options.vaultPath, options.noteId, [path])
  }
  if (options.profile === 'photo') return savePhotoNoteImage(options, writeAsset)
  const baseName = `${AssetManager.assetId()}-${AssetManager.sanitizeAssetName(options.file.name)}`
  // WebP is requested, but WebKit on iOS cannot encode it and returns PNG bytes (possibly labelled
  // "image/webp"), so each file is named by the format its bytes actually are. The thumbnail asks
  // for the format the full image came back in, keeping the `x_thumb.<ext>` → `x.<ext>` pairing.
  const fullBlob = await compressedImageBlob(options.file, AssetManager.fullImageMaxEdge, 0.86)
  const fullFormat = await encodedImageFormat(fullBlob)
  const thumbBlob = await compressedImageBlob(options.file, AssetManager.thumbnailMaxEdge, 0.78, fullFormat.mime)
  const thumbFormat = await encodedImageFormat(thumbBlob)
  const fullRelative = `${baseName}.${fullFormat.extension}`
  const thumbRelative = `${baseName}_thumb.${thumbFormat.extension}`
  const fullPath = AssetManager.markdownSourceToVaultPath(options.vaultPath, options.noteId, fullRelative)
  const thumbPath = AssetManager.markdownSourceToVaultPath(options.vaultPath, options.noteId, thumbRelative)
  await writeAsset(fullPath, await blobToBytes(fullBlob))
  await writeAsset(thumbPath, await blobToBytes(thumbBlob))
  return { fullRelative, thumbRelative, fullPath, thumbPath }
}

/** A link address the editor accepts: the one app-wide allowlist (`safeExternalUrl`), so credentials in the URL are refused. */
export function isAllowedMarkdownLinkUri(value: string) {
  return safeExternalUrl(value) !== null
}

/** An image address the editor accepts: http(s) through `safeExternalUrl`, plus inline `data:image/` and `blob:`. */
export function isAllowedMarkdownImageUri(value: string) {
  try {
    const uri = new URL(value)
    if (uri.protocol === 'http:' || uri.protocol === 'https:') return safeExternalUrl(value) !== null
    if (uri.protocol === 'blob:') return true
    return uri.protocol === 'data:' && uri.href.startsWith('data:image/')
  } catch {
    // best-effort: a link or image address that is not a URL is refused
    return false
  }
}
