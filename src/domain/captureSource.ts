import { companionNoteIdForSource, planBrowserClipImport, type BrowserClipImportInput, type BrowserClipImportPlan } from './browserClipImport'
import { nowDate } from './dateKeys'
import { inspectIntakeByName, inspectIntakeBytes } from './fileIntake'
import { createShortId } from './ids'
import type { MediaType } from './mediaTypes'
import { recordWithDefaults } from './newRecord'
import { sanitizeSourceFileName } from './sourceFiles'
import { createBlankSourceRecord } from './sourceCreation'
import { sha256Hex, sourceAssetRoot } from './sources'
import type { NoteRecord, SourceRecord } from './types'
import { dragPlainTextType, dragUriListType } from './objectReferenceLinks'
import { joinVaultPath } from './vaultPathIdentity'

/** Where a capture came from. Web clips and a URL dropped on Sources share the planner. */
export type CaptureWebOrigin = 'extension' | 'in-app-browser' | 'sources-drop'

/** A file capture. Dock, Mac share, the Sources list, Import file, New Source, and a drop or paste on an object. */
export type CaptureFileOrigin = 'dock' | 'mac-share' | 'sources-drop' | 'import' | 'new-source' | 'object-drop' | 'sandbox-agent' | 'chat'

export type CaptureSourceLinks = {
  projectId?: string
  taskId?: string
  people?: readonly string[]
  chatId?: string
}

export type CaptureSourceRequest =
  | { origin: CaptureWebOrigin; clip: BrowserClipImportInput }
  | {
    origin: CaptureFileOrigin
    name: string
    byteSize: number
    bytes?: Uint8Array
    note?: string
    /** What the source is linked to. A task, people or chat link makes the id fresh (never deduped). */
    links?: CaptureSourceLinks
    /** Omitted: the clock owner (`nowDate`). */
    now?: string
  }

type CapturedFile = {
  source: SourceRecord
  note?: NoteRecord
  /** Vault-relative path of the file kept under the source's asset folder. */
  assetRelativePath: string
  /** Present when this process holds the bytes. A staged file is moved instead. */
  bytes?: Uint8Array
}

/**
 * An image file: the planned source (id, name, links, the original file's hash) without pages. The
 * caller normalizes the bytes (D4) and saves them as the source's one page through the page store
 * (src/services/sourcePageStore.ts); an image source keeps no `assetPath` (D3).
 */
export type CapturedImage = Omit<CapturedFile, 'assetRelativePath'>

export type CaptureSourceResult =
  | { ok: true; shape: 'web'; plan: BrowserClipImportPlan }
  | ({ ok: true; shape: 'file' } & CapturedFile)
  | ({ ok: true; shape: 'image' } & CapturedImage)
  | { ok: false; message: string }

/**
 * The one owner of making a source (R30a). A web clip is planned by `planBrowserClipImport`.
 * Every file is a source: a PDF, email, image, Office or text file is of that type, anything else
 * (an archive, audio, video, JSON) is `other`. Only the size cap and the intake safety checks refuse
 * a file, and a refusal does not say it was attached. No text is extracted here.
 */
export async function captureSource(request: CaptureSourceRequest): Promise<CaptureSourceResult> {
  if ('clip' in request) return { ok: true, shape: 'web', plan: await planBrowserClipImport(request.clip) }
  return captureFile(request)
}

/** An http(s) URL dragged onto Sources, or '' when the drag is a file or an object link. */
export function captureUrlFromDrop(data: { types: ArrayLike<string>; getData: (type: string) => string }): string {
  if (Array.from(data.types).includes('Files')) return ''
  const raw = data.getData(dragUriListType) || data.getData(dragPlainTextType)
  const line = raw.split(/\r?\n/u).map((part) => part.trim()).find((part) => part !== '' && !part.startsWith('#')) ?? ''
  return /^https?:\/\/\S+$/iu.test(line) ? line : ''
}

function sourceMediaTypeOf(media: MediaType): SourceRecord['mediaType'] {
  const extension = media.extension
  if (extension === 'pdf') return 'pdf'
  if (extension === 'eml' || extension === 'msg') return 'email'
  if (media.kind === 'image') return 'image'
  if (extension === 'docx' || extension === 'xlsx' || extension === 'pptx' || extension === 'csv') return 'office'
  // Plain text, including a file whose name has no known extension. JSON stays out.
  if (media.kind === 'text' && extension !== 'json') return 'text'
  return 'other'
}

/** A task, people or chat link is a field of one source, so a shared content id would carry the first drop's links. */
function hasPerObjectLinks(links: CaptureSourceLinks): boolean {
  return Boolean(links.taskId?.trim() || links.chatId?.trim() || links.people?.some((person) => person.trim()))
}

const mediaWithoutText: Partial<Record<SourceRecord['mediaType'], string>> = {
  other: 'No text is extracted from this kind of file.',
}

async function captureFile(request: Extract<CaptureSourceRequest, { name: string }>): Promise<CaptureSourceResult> {
  const nowIso = request.now ?? nowDate().toISOString()
  const now = new Date(nowIso)
  const bytes = request.bytes
  const byteSize = bytes ? bytes.byteLength : request.byteSize
  if (!Number.isFinite(byteSize) || byteSize < 0) {
    return { ok: false, message: `“${request.name || 'The file'}” couldn't be read.` }
  }
  const inspection = bytes
    ? await inspectIntakeBytes(request.name, bytes, 'source', now)
    : await inspectIntakeByName(request.name, byteSize, 'source', now)
  if (!inspection.ok) return { ok: false, message: inspection.message }
  const mediaType = sourceMediaTypeOf(inspection.mediaType)
  const links = request.links ?? {}
  const contentHash = bytes ? await sha256Hex(bytes) : ''
  const id = contentHash && !hasPerObjectLinks(links) ? `source_file_${contentHash.slice(0, 12)}` : createShortId('source')
  const fileName = sanitizeSourceFileName(inspection.name) || 'file'
  const assetRelativePath = joinVaultPath(sourceAssetRoot(id), fileName)
  const projectId = links.projectId?.trim() || undefined
  const taskId = links.taskId?.trim() || undefined
  const chatId = links.chatId?.trim() || undefined
  const people = [...new Set((links.people ?? []).map((person) => person.trim()).filter(Boolean))]
  const noText = mediaWithoutText[mediaType]
  const source: SourceRecord = {
    ...createBlankSourceRecord({ id, now: nowIso }),
    name: inspection.name,
    mediaType,
    originalFileName: inspection.name,
    mimeType: inspection.mediaType.mime,
    contentHash,
    ...(mediaType === 'image' ? {} : { assetPath: assetRelativePath }),
    byteSize,
    ...(noText ? { extractionStatus: 'unavailable' as const, extractionReason: noText, extractionExtractor: '', extractionExtractedAt: nowIso } : {}),
    readableExtractor: '',
    readableText: '',
    readableHtmlPath: '',
    readableMarkdownPath: '',
    screenshotHash: '',
    screenshotPath: '',
    screenshotThumbPath: '',
    people,
    ...(projectId ? { projectId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(chatId ? { chatId } : {}),
  }
  const noteText = request.note?.trim() ?? ''
  const note = noteText ? companionNoteForSource({ sourceId: id, text: noteText, projectId, now: nowIso }) : undefined
  const kept = { source, ...(note ? { note } : {}), ...(bytes ? { bytes } : {}) }
  return mediaType === 'image' ? { ok: true, shape: 'image', ...kept } : { ok: true, shape: 'file', ...kept, assetRelativePath }
}

/** A file captured again: the capture fields update and the person's fields stay (STORE-4). */
export function mergeCapturedFileSource(existing: SourceRecord, captured: SourceRecord): SourceRecord {
  return {
    ...existing,
    mediaType: captured.mediaType,
    mimeType: captured.mimeType,
    originalFileName: captured.originalFileName,
    contentHash: captured.contentHash,
    assetPath: captured.assetPath,
    updatedAt: captured.updatedAt,
  }
}

/** The note a capture's optional text becomes, linked to its source (the id is the source's companion id, so a re-capture finds it). */
export function companionNoteForSource(input: { sourceId: string; text: string; projectId?: string; now: string }): NoteRecord {
  return recordWithDefaults('note', {
    id: companionNoteIdForSource(input.sourceId),
    body: input.text,
    createdAt: input.now,
    updatedAt: input.now,
    pinned: false,
    archived: false,
    sequence: 0,
    sourceId: input.sourceId,
    people: [],
    sourceQuoteText: '',
    ...(input.projectId ? { projectId: input.projectId } : {}),
  })
}
