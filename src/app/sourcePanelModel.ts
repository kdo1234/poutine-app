import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import { canonicalizeSourceUri, sourceDisplayTitle } from '../domain/sources'
import { formatLocalDate } from '../domain/dateDisplay'
import { formatBytes } from '../domain/appLocale'
import type { FilePreviewTarget } from '../domain/filePreview'
import type { SourceRecord } from '../domain/types'
import { sourceShownFilePath } from '../domain/sourcePages'
import { mimeTypeForFileName } from '../domain/mediaTypes'
import { pathBaseName } from '../domain/vaultPathIdentity'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import type { RelatedObjectSectionModel } from '../components/ObjectPanelShared'
import type { ReadModelView } from '../services/readModel/client/types'
import { embeddingMaxChunks, embeddingSourceMaxChars } from '../services/readModel/embeddingSource'
import { localDateKey } from './uiText'
import { sourceLinkedRelatedSectionModels } from './sourceLinkedRelatedSections'

export type DocumentTab = 'original' | 'readable' | 'pdf' | 'metadata' | 'linked'

const sourceTypeLabels: Record<SourceRecord['mediaType'], string> = {
  web: 'Web',
  pdf: 'PDF',
  text: 'Text',
  email: 'Email',
  image: 'Image',
  office: 'Office',
  other: 'Other',
}

/** One sentence for never extracted, not yet, and failed, until a reason is stored. It does not say text is on its way. */
export const sourceNoTextSentence = 'No text has been extracted.'

/** Not a chip cap and not a cut of the text. Search by meaning stops after this many chunks. */
export function sourceSearchLimitNote(text: string, overflow: boolean): string | null {
  if (!overflow && text.length <= embeddingSourceMaxChars) return null
  return `Search by meaning reads only the first ${embeddingMaxChunks} chunks of this text. The rest is found by its words.`
}

export function sourceTypeLabel(mediaType: SourceRecord['mediaType']): string {
  return sourceTypeLabels[mediaType]
}

/** The source list's type filter. Empty means every type, and it adds no SQL clause. */
export const sourceTypeFilterChoices: readonly { value: string; label: string }[] = [
  { value: '', label: 'All types' },
  ...(Object.keys(sourceTypeLabels) as SourceRecord['mediaType'][]).map((value) => ({ value, label: sourceTypeLabels[value] })),
]

/** The source list's origin filter (D1): every source, or only those a chat made and nobody kept. */
export const sourceOriginFilterChoices: readonly { value: 'all' | 'yes'; label: string }[] = [
  { value: 'all', label: 'All sources' },
  { value: 'yes', label: 'From chats' },
]

function shownText(value: string | undefined): string {
  return value?.trim() ?? ''
}

/** The name a person sees. A vault path is never the label. A web clip has no file name unless one was stored. */
export function sourceFileLabel(record: Pick<SourceRecord, 'id' | 'originalFileName' | 'assetPath' | 'mediaType' | 'pages'>): string {
  const named = pathBaseName(shownText(record.originalFileName))
  if (named) return named
  if (record.mediaType === 'web') return ''
  return pathBaseName(sourceShownFilePath(record))
}

/** The link the viewer shows: the canonical address, or the typed one with tracking parameters removed. */
export function sourceShownLink(record: Pick<SourceRecord, 'canonicalUri' | 'uri'>): string {
  const canonical = shownText(record.canonicalUri)
  if (canonical) return canonical
  const uri = shownText(record.uri)
  return uri ? canonicalizeSourceUri(uri) : ''
}

/**
 * The stored reason when the text on screen is still the record's text. A longer file
 * (the overflow beside the source) replaces that reason. Otherwise the one empty sentence.
 */
export function sourceReadableNotice(record: Pick<SourceRecord, 'readableText' | 'extractionReason'>, shown: string): string | null {
  const reason = shownText(record.extractionReason)
  const storedLength = record.readableText?.length ?? 0
  if (reason && shown.length <= storedLength) return reason
  if (shown.trim()) return null
  return sourceNoTextSentence
}

export function sourceHiddenFormFields(record: Pick<SourceRecord, 'mediaType'>): string[] {
  const hidden = ['mediaType']
  if (record.mediaType !== 'web') hidden.push('uri', 'canonicalUri')
  return hidden
}

/** The preview type: the declared type when it is already an image or a document, otherwise the media-type table's type for the file name. */
function previewMime(fileName: string, declared: string): string {
  const type = declared.trim().toLowerCase()
  if (type.startsWith('image/') || type.startsWith('application/')) return type
  return mimeTypeForFileName(fileName)
}

function previewTarget(relativePath: string, fileName: string, title: string, mimeType: string, kind: 'pdf' | 'image'): FilePreviewTarget {
  return { relativePath, mimeType, fileName, title, kind }
}

/** The source's own image or PDF asset, for the shared preview. Null for email, Office, and plain text. */
export function sourceAssetPreview(record: SourceRecord): FilePreviewTarget | null {
  const relativePath = sourceShownFilePath(record)
  if (!relativePath) return null
  const fileName = sourceFileLabel(record) || 'file'
  const title = shownText(record.name) || fileName
  if (record.mediaType === 'pdf') return previewTarget(relativePath, fileName, title, previewMime(fileName, record.mimeType), 'pdf')
  if (record.mediaType === 'image') return previewTarget(relativePath, fileName, title, previewMime(fileName, record.mimeType), 'image')
  return null
}

/**
 * A stored file with no inline preview (text, email, Office, other): the same preview component says so and
 * offers Open Externally and Show File. Null for a web clip, an image or a PDF (they preview inline), and
 * for a source with no stored file.
 */
export function sourceFileOnlyTarget(record: SourceRecord): FilePreviewTarget | null {
  const relativePath = shownText(record.assetPath)
  if (!relativePath || record.mediaType === 'web' || record.mediaType === 'pdf' || record.mediaType === 'image') return null
  const fileName = sourceFileLabel(record) || 'file'
  return { relativePath, mimeType: shownText(record.mimeType), fileName, title: shownText(record.name) || fileName, kind: null }
}

/** The stored file's size as a person reads it, or an empty string when the source has no recorded size. */
export function sourceSizeLabel(record: Pick<SourceRecord, 'byteSize'>): string {
  return typeof record.byteSize === 'number' && Number.isFinite(record.byteSize) && record.byteSize >= 0 ? formatBytes(record.byteSize) : ''
}

/** A web clip's screenshot, shown with the same image frame. Null when there is none. */
export function sourceScreenshotPreview(record: SourceRecord): FilePreviewTarget | null {
  const relativePath = shownText(record.screenshotPath)
  if (!relativePath || record.mediaType !== 'web') return null
  const fileName = pathBaseName(relativePath)
  return previewTarget(relativePath, fileName || 'screenshot', shownText(record.name) || 'Screenshot', previewMime(fileName, ''), 'image')
}

function sourceHasOriginal(record: SourceRecord): boolean {
  if (record.mediaType === 'image' && (record.pages?.length ?? 0) > 0) return true
  return Boolean(sourceShownLink(record) || sourceFileLabel(record) || sourceScreenshotPreview(record) || sourceAssetPreview(record) || sourceFileOnlyTarget(record))
}

/** Images and other files (an archive, audio, video) have no text to extract: they show the picture or the file, not an empty Readable tab. Every other type has one. */
function sourceShowsReadable(record: SourceRecord): boolean {
  if (shownText(record.readableText)) return true
  return record.mediaType !== 'image' && record.mediaType !== 'other'
}

export function sourceDocumentTabs(record: SourceRecord): ReadonlyArray<{ id: DocumentTab; label: string }> {
  const tabs: Array<{ id: DocumentTab; label: string }> = []
  if (sourceHasOriginal(record)) tabs.push({ id: 'original', label: 'Original' })
  if (sourceShowsReadable(record)) tabs.push({ id: 'readable', label: 'Readable' })
  if (record.mediaType === 'pdf') tabs.push({ id: 'pdf', label: 'PDF' })
  tabs.push({ id: 'metadata', label: 'Metadata' }, { id: 'linked', label: 'Linked' })
  return tabs
}

export function sourceDefaultTab(record: SourceRecord): DocumentTab {
  const tabs = sourceDocumentTabs(record).map((item) => item.id)
  if (record.mediaType === 'pdf' && tabs.includes('pdf')) return 'pdf'
  if ((record.mediaType === 'image' || record.mediaType === 'other') && tabs.includes('original')) return 'original'
  if (tabs.includes('readable')) return 'readable'
  return tabs[0] ?? 'metadata'
}

export type SourcePanelModel = {
  draft: Record<string, string>
  title: string
  fieldErrors: Record<string, string>
}

export function sourcePanelModel(record: SourceRecord, deps: {
  draftField: <T>(id: string, field: string, fallback: T) => T
  readModel?: ReadModelView | null | undefined
  today?: string
}): SourcePanelModel {
  // The project reference resolves through ObjectReferenceResolution (whole vault), not a capped list.
  const draft = {
    name: deps.draftField(record.id, 'name', record.name),
    mediaType: deps.draftField(record.id, 'mediaType', record.mediaType) as string,
    uri: deps.draftField(record.id, 'uri', record.uri),
    canonicalUri: deps.draftField(record.id, 'canonicalUri', record.canonicalUri ?? ''),
  }
  return {
    draft,
    title: sourceDisplayTitle({ ...record, name: draft.name, uri: draft.uri }),
    fieldErrors: validateObjectFields(objectSchemas.source, {
      ...record,
      ...draft,
    }),
  }
}

export function documentMetadataRows(record: SourceRecord): Array<[string, string | undefined]> {
  const extractedAt = record.extractionExtractedAt || record.readableExtractedAt
  const file = sourceFileLabel(record)
  return [
    ['Type', sourceTypeLabel(record.mediaType)],
    ['File', file || undefined],
    ['File type', shownText(record.mimeType) || undefined],
    ['Size', sourceSizeLabel(record) || undefined],
    ['Link', sourceShownLink(record) || undefined],
    ['Pages', record.pageCount == null ? undefined : String(record.pageCount)],
    ['Text extracted', extractedAt ? formatLocalDate(extractedAt, 'dateTime') : undefined],
  ]
}

export function documentRelatedSectionModels(record: SourceRecord, deps: {
  readModel: ReadModelView | null | undefined
  taskFilters: Record<string, string>
  noteFilters: Record<string, string>
  configs: readonly RelatedSectionConfig[]
  today?: string
}): RelatedObjectSectionModel[] {
  const today = deps.today ?? localDateKey()
  return sourceLinkedRelatedSectionModels({
    readModel: deps.readModel,
    parent: { kind: 'source', id: record.id },
    linkFilterKey: 'sourceId',
    taskFilters: deps.taskFilters,
    noteFilters: deps.noteFilters,
    configs: deps.configs,
    today,
    taskSection: {
      emptyLabel: 'No linked tasks.',
    },
    noteSection: {
      emptyLabel: 'No linked notes.',
    },
  })
}
