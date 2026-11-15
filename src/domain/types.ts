export type ProviderKind = 'openai' | 'openaiCompatible' | 'ollama' | 'mlx' | 'anthropic' | 'azure' | 'claude-code' | 'copilot' | 'codex' | 'agent' | 'apple-fm'
export type TranscriptBackend = 'apple-speech' | 'whisper-cpp' | 'mlx-whisper' | 'distil-whisper' | 'canary' | 'granite-speech'
export type TranscriptLanguage = 'en' | 'auto'
export type VaultChangeSource =
  | 'local-ui'
  | 'local-native'
  | 'sync'
  | 'conflict-resolution'
  | 'restore'
  | 'import'
  | 'git'
  | 'external'
  | 'unknown'

export type VaultChangeEvent = {
  root: string
  /** Vault-relative, with `/`. The vault root is `root`; events carry no absolute file path (PORT-1). */
  relativePath: string
  event: 'add' | 'change' | 'unlink'
  source: VaultChangeSource
  contentHash?: string
  generation?: number
  mutationId?: string
  /** Durable id of the vault the change belongs to (tagged by the watcher owner). */
  vaultId?: string
}

/**
 * A field a file holds out of shape (FR33): the record is read without it and holds `shown`
 * (its default, '' for a required text, or nothing) meanwhile. The panel shows `message`, and a
 * save keeps the file's own value until the field is edited; it is never saved over silently.
 */
type InvalidObjectField = { message: string; shown?: unknown }
export type InvalidObjectFields = Record<string, InvalidObjectField>

export interface ObjectBase {
  id: string
  createdAt: string
  updatedAt: string
  pinned?: boolean
  archived?: boolean
  /** The fields this object's file holds out of shape (FR33); absent when every field reads. */
  invalidFields?: InvalidObjectFields
}

/** Flat `[external]` TOML table recording where externally managed person
 *  fields came from (people-email-keyed.md §2.2; the generic REST directory
 *  lookup writes `source = "rest"`). Flat on purpose: the Swift merger handles
 *  `[table]` dotted keys but rejects array-of-tables. Unknown keys written by
 *  newer builds are kept. */
export interface PersonExternalProvenance {
  /** Where the managed fields came from, e.g. "rest". */
  source?: string
  /** The source's own id for this person. */
  externalId?: string
  /** When the managed fields were last fetched (ISO instant). */
  fetchedAt?: string
  /** Fields owned by the source; the UI shows them read-only. Local-only
   *  fields (favorite, pinned, archived) are never listed. */
  managedFields?: string[]
  /** Source validator (etag or similar) for conditional refetches. */
  etag?: string
  [key: string]: string | number | boolean | string[] | undefined
}

/** A suggestion the user resolved stays in the file so a later extraction never offers it again. */
export type TranscriptTaskSuggestionStatus = 'dismissed' | 'created'

export interface TranscriptTaskSuggestion {
  title: string
  assignees: string[]
  dueDate?: string
  dueDateEvidence?: string
  urgent: boolean
  /** Absent while it is offered; set once dismissed or made into a task. */
  status?: TranscriptTaskSuggestionStatus
  /** The title the extractor gave it, kept when the user edits the title (dedupe key). */
  extractedTitle?: string
}

export type PaperRowType = 'task' | 'note'

export interface PaperRow {
  rowId: string
  type: PaperRowType
  objectId?: string
  savedObjectFields?: Record<string, string>
  height: number
  title?: string
  assigneeId?: string
  urgent?: boolean
  dueDate?: string
  body?: string
}

/** One page of an image source (`pages`, docs/camera-capture-ocr-design.md "Data model"). Its files
 *  derive from `id` (src/domain/sourcePages.ts); `ocrAt` stamps the last write of the OCR fields, which
 *  merge as one clock group. */
export interface SourcePage {
  id: string
  width: number
  height: number
  ocrStatus: PageOcrStatus
  /** The engine whose text is chosen; absent until a run is chosen. */
  ocrEngine?: OcrEngine
  /** A failure or review sentence; absent when there is none. */
  ocrReason?: string
  /** When the OCR fields were last written (UTC ISO with milliseconds); absent on a page never read. */
  ocrAt?: string
}

type PaperInkTool = 'pen' | 'pencil' | 'marker' | 'eraser'
export type PaperInkCellKey = 'rowType' | 'date' | 'title' | 'name' | 'project' | 'task' | 'participants' | 'assignee' | 'urgent' | 'dueDate' | 'body' | 'extracted' | 'create'

type PaperColumnKey = 'type' | 'title' | 'body' | 'assignee' | 'dueDate' | 'urgent' | 'extracted' | 'create'

interface PaperColumn {
  key: PaperColumnKey
  label: string
  width: number
  minimumWidth: number
}

export interface PaperTableLayout {
  columns: PaperColumn[]
}

interface PaperInkPoint {
  x: number
  y: number
  pressure: number
  tiltX: number
  tiltY: number
  timestamp: string
}

export interface PaperInkStroke {
  strokeId: string
  /** Freeform only: native key used to keep `strokeId` stable across lasso moves. */
  identityKey?: string
  tool: PaperInkTool
  color: string
  points: PaperInkPoint[]
}

export interface PaperInkCell {
  key: PaperInkCellKey
  extractedText: string
  generatedText?: string
  recognitionStatus: 'idle' | 'recognizing' | 'recognized' | 'error'
  recognitionPhase?: 'htrWait' | 'htr' | 'normWait' | 'norm'
  recognitionError?: string
  strokes: PaperInkStroke[]
  updatedAt: string
}

export interface PaperInkRow {
  rowId: string
  type: PaperRowType
  objectId?: string
  savedObjectFields?: Record<string, string>
  startOffset: number
  endOffset: number
  height: number
  cells: PaperInkCell[]
}

interface PaperInkRegion {
  id: string
  groupId: string
  groupType: PaperRowType
  attribute: 'title' | 'body' | 'assignee' | 'dueDate' | 'urgent' | 'sketch'
  strokeIds: string[]
  boundingPath: PaperInkPoint[]
  extractedText: string
  generatedText?: string
  recognitionStatus: 'idle' | 'recognizing' | 'recognized' | 'error'
  recognitionPhase?: 'htrWait' | 'htr' | 'normWait' | 'norm'
  recognitionError?: string
  updatedAt: string
}

export interface PaperInkDocument {
  /** Grid and freeform pages both use this one format. `layout` says which. */
  format: 'poutine.paperInk.v2'
  paperId: string
  createdAt: string
  updatedAt: string
  /** Omitted on read means grid. */
  layout?: PaperLayout
  tableLayout?: PaperTableLayout
  headerCells: PaperInkCell[]
  rows: PaperInkRow[]
  /** Page-level stroke store used by freeform pages. */
  strokes?: PaperInkStroke[]
  regions?: PaperInkRegion[]
}

export interface ObjectSummary {
  kind: ObjectKind
  id: string
  title: string
  createdAt: string
  updatedAt: string
  path: string
  pinned: boolean
  archived: boolean
  fields: Record<string, unknown>
}

export interface SessionDocument {
  id: string
  title: string
  path?: string
  createdAt: string
  updatedAt: string
  tags: string[]
  things: Array<NoteRecord | TaskRecord>
  raw: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  attachments?: ChatAttachment[]
  createdAt: string
  provider?: ProviderKind
  model?: string
}

/**
 * A message's attachment on its way to a model. The chat stores only the attachment record it
 * names (`sourceId`, `fileName`; slice B); `text` or `image` is filled for one request by
 * the resolver (src/app/chatAttachmentResolver.ts) from the vault file and the model's input
 * capability, and is never written back. A source chip's `sourceChip` is that snapshot: the
 * prompt it was attached with, not a later read of the source.
 */
export interface ChatAttachment {
  sourceId: string
  fileName: string
  name: string
  type: string
  contentType?: string
  text?: string
  image?: string
  sourceChip?: {
    sourceId: string
    title: string
    prompt: string
    note: string
  }
}

export interface UsageRecord {
  id: string
  source?: string
  provider: ProviderKind
  model: string
  baseUrl?: string
  inputTokens: number
  outputTokens: number
  cachedTokens?: number
  latencyMs: number
  durationMs?: number
  loadDurationMs?: number
  promptEvalDurationMs?: number
  evalDurationMs?: number
  prompt: string
  promptCharacters?: number
  response: string
  responseCharacters?: number
  status: 'ok' | 'error'
  error?: string
  startedAt?: string
  completedAt?: string
  openParallelRequestsAtStart?: number
  openParallelRequestsPeak?: number
  openParallelRequestsAtEnd?: number
  requestOptions?: Record<string, unknown>
  contextWindow?: Record<string, unknown>
  /** The exact model that answered, when the harness reports one (AiResponse.servedModel). */
  servedModel?: string
  createdAt: string
  sessionId?: string
  taskId?: string
}

export interface UsageTotals {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  cachedTokenRecords: number
}

export interface ModelConfig {
  provider: ProviderKind
  model: string
  baseUrl?: string
}

export type {
  ObjectKind,
  RecordName,
  TaskStatus,
  PaperLayout,
  ReportStatus,
  ReportTrigger,
  PersonRecord,
  ProjectRecord,
  TaskRecord,
  NoteRecord,
  TranscriptRecord,
  PaperRecord,
  SourceExtractionStatus,
  SourceRecord,
  RoutineRecord,
  ReportRecord,
  CardRecord,
  StudyRecord,
  TeamRecord,
  LearndayRecord,
  LearnpackRecord,
  ObjectKindRecordMap,
  WorkspaceObject,
  KindRecord,
  NewRecord,
  AnyObjectSummary,
} from './kindTypes.generated'
import type { NoteRecord, ObjectKind, PaperLayout, TaskRecord } from './kindTypes.generated'
import type { OcrEngine, PageOcrStatus } from './ocrTypes'

/** The object each kind's panel has selected: a kind with none has no entry. */
export type SelectedObjectIds = Partial<Record<ObjectKind, string>>
