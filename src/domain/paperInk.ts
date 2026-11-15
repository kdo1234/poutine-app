import type { PaperInkCell, PaperInkDocument, PaperInkRow, PaperRecord, PaperTableLayout } from './types'
import { objectKindForId } from './objectKindConfig'
import { savedObjectFieldsForPaperRow } from './paperSourceLinks'
import { nowDate } from './dateKeys'

/** The one page-ink format. Grid and freeform both write it; `layout` says which. */
const paperInkFormat = 'poutine.paperInk.v2' as const

const paperInkFormatNumber = Number(paperInkFormat.slice(paperInkFormat.lastIndexOf('v') + 1))

export function paperInkVaultPath(paperId: string) {
  return `paper/${paperId}.ink.json`
}

export const defaultPageTableLayout = {
  columns: [
    { key: 'type', label: 'Type', width: 88, minimumWidth: 76 },
    { key: 'title', label: 'Title/Body', width: 480, minimumWidth: 240 },
    { key: 'assignee', label: 'Assignee', width: 140, minimumWidth: 104 },
    { key: 'dueDate', label: 'Due Date', width: 132, minimumWidth: 104 },
    { key: 'urgent', label: 'Urgent', width: 82, minimumWidth: 72 },
  ],
} satisfies PaperInkDocument['tableLayout']

function normalizePageTableLayout(input: PaperInkDocument['tableLayout'] | undefined): PaperTableLayout {
  if (!input || !Array.isArray(input.columns)) throw new Error('Invalid page ink table layout.')
  const provided = new Map(input.columns.map((column) => [column.key, column]))
  const missingColumn = defaultPageTableLayout.columns.find((column) => !provided.has(column.key))
  if (missingColumn) throw new Error(`Missing page ink table column: ${missingColumn.key}.`)
  return {
    columns: defaultPageTableLayout.columns.map((column) => ({
      ...column,
      ...(provided.get(column.key) ?? {}),
    })),
  }
}

function emptyInkCell(key: PaperInkCell['key'], extractedText: string, updatedAt: string): PaperInkCell {
  return {
    key,
    extractedText,
    recognitionStatus: extractedText ? 'recognized' : 'idle',
    strokes: [],
    updatedAt,
  }
}

export function paperRecordToInkDocument(page: PaperRecord): PaperInkDocument {
  const updatedAt = page.updatedAt || nowDate().toISOString()
  return {
    format: paperInkFormat,
    paperId: page.id,
    createdAt: page.createdAt,
    updatedAt,
    layout: page.layout === 'freeform' ? 'freeform' : 'grid',
    tableLayout: defaultPageTableLayout,
    headerCells: [
      emptyInkCell('date', page.date ?? '', updatedAt),
      emptyInkCell('name', page.name, updatedAt),
      emptyInkCell('project', page.projectId ?? '', updatedAt),
      emptyInkCell('task', page.taskId ?? '', updatedAt),
      emptyInkCell('participants', page.participants.join(', '), updatedAt),
    ],
    rows: page.rows.map((row, index): PaperInkRow => {
      const startOffset = page.rows.slice(0, index).reduce((sum, previous) => sum + previous.height, 0)
      const endOffset = startOffset + row.height
      return {
        rowId: row.rowId,
        type: row.type,
        objectId: row.objectId,
        savedObjectFields: row.savedObjectFields,
        startOffset,
        endOffset,
        height: row.height,
        cells: row.type === 'task'
          ? [
              emptyInkCell('rowType', row.objectId ?? 'task', updatedAt),
              emptyInkCell('title', row.title ?? '', updatedAt),
              emptyInkCell('body', row.body ?? '', updatedAt),
              emptyInkCell('assignee', row.assigneeId ?? '', updatedAt),
              emptyInkCell('urgent', row.urgent ? 'true' : '', updatedAt),
              emptyInkCell('dueDate', row.dueDate ?? '', updatedAt),
            ]
          : [
              emptyInkCell('rowType', row.objectId ?? 'note', updatedAt),
              emptyInkCell('title', row.title ?? '', updatedAt),
              emptyInkCell('body', row.body ?? '', updatedAt),
            ],
      }
    }),
  }
}

/**
 * The sidecar Swift writes (`DigitalPaperInkDocument`) has one paper-id key,
 * `pageId`, and one row-id key, `id`. Map those onto the TS names. A sidecar
 * that names the paper `paperId` or a row `rowId` is not that file: those
 * keys are not read.
 */
function withTsSidecarKeys(input: object): Partial<PaperInkDocument> {
  const raw = input as Partial<PaperInkDocument> & { pageId?: unknown }
  const { pageId, paperId: _ignoredPaperId, ...rest } = raw
  const paperId = typeof pageId === 'string' ? pageId : undefined
  const rows = Array.isArray(raw.rows)
    ? raw.rows.map((row) => {
        const swiftRow = row as PaperInkRow & { id?: unknown }
        const { id, rowId: _ignoredRowId, ...rowRest } = swiftRow
        if (typeof id !== 'string') return rowRest
        return { ...rowRest, rowId: id }
      })
    : raw.rows
  return { ...rest, ...(paperId === undefined ? {} : { paperId }), ...(rows === undefined ? {} : { rows }) } as Partial<PaperInkDocument>
}
/** A page-ink format this build does not read. A higher paperInk number is a newer build; any other name is refused unread. */
function refusedPaperInkFormat(format: unknown): Error {
  if (typeof format === 'string') {
    const match = /^poutine\.paperInk\.v(\d+)$/u.exec(format)
    const number = match ? Number(match[1]) : null
    if (number != null && number > paperInkFormatNumber) {
      return new Error(`This drawing was saved by a newer version of Poutine (${format}). Update Poutine to view it.`)
    }
  }
  return new Error(`Expected page ink format "${paperInkFormat}".`)
}

export function normalizePaperInkDocument(input: unknown, fallbackPage: PaperRecord): PaperInkDocument {
  const fallback = paperRecordToInkDocument(fallbackPage)
  if (!input || typeof input !== 'object') throw new Error('Invalid page ink document.')
  const record = withTsSidecarKeys(input)
  if (record.format !== paperInkFormat) throw refusedPaperInkFormat(record.format)
  if (record.paperId !== fallbackPage.id) throw new Error(`Page ink document belongs to ${record.paperId ?? 'unknown page'}, expected ${fallbackPage.id}.`)
  if (!Array.isArray(record.rows)) throw new Error('Invalid page ink rows.')
  const freeform = record.layout === 'freeform'
  if (!freeform && !Array.isArray(record.headerCells)) throw new Error('Invalid page ink header cells.')
  const rows = record.rows.map((row) => {
    const raw = row
    if (!raw.rowId) throw new Error('Invalid page ink row: missing rowId.')
    if (!Array.isArray(raw.cells)) throw new Error(`Invalid page ink row ${raw.rowId}: missing cells.`)
    return raw
  })
  return {
    ...fallback,
    ...record,
    ...(freeform
      ? { tableLayout: undefined, strokes: record.strokes ?? [], regions: record.regions ?? [] }
      : { tableLayout: normalizePageTableLayout(record.tableLayout) }),
    headerCells: record.headerCells ?? [],
    rows,
  }
}

function firstHeaderText(document: PaperInkDocument, key: PaperInkCell['key']) {
  const cell = document.headerCells.find((item) => item.key === key)
  return (cell?.generatedText || cell?.extractedText || '').trim()
}

function rowTextIfCellExists(row: PaperInkRow, key: PaperInkCell['key']) {
  const cell = row.cells.find((item) => item.key === key)
  if (!cell) return undefined
  return (cell.generatedText || cell.extractedText || '').trim()
}

function optionalText(value: string) {
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function savedOrCurrentField(row: PaperInkRow, key: PaperInkCell['key']) {
  const current = rowTextIfCellExists(row, key)
  if (current !== undefined) return optionalText(current)
  return optionalText(row.savedObjectFields?.[key] ?? '')
}

function participantIds(value: string) {
  return value.split(',').map((item) => item.trim()).filter(Boolean)
}

export function paperRecordWithInkDocument(page: PaperRecord, input: unknown): PaperRecord {
  const document = normalizePaperInkDocument(input, page)
  const projectId = optionalText(firstHeaderText(document, 'project')) ?? page.projectId
  const taskId = optionalText(firstHeaderText(document, 'task')) ?? page.taskId
  const participantsText = firstHeaderText(document, 'participants')
  const participants = participantsText ? participantIds(participantsText) : page.participants
  return {
    ...page,
    ...(projectId ? { projectId } : { projectId: undefined }),
    ...(taskId ? { taskId } : { taskId: undefined }),
    participants,
    rows: document.rows.map((row) => {
      const title = savedOrCurrentField(row, 'title') ?? savedOrCurrentField(row, 'extracted')
      const body = savedOrCurrentField(row, 'body')
      const assignee = savedOrCurrentField(row, 'assignee')
      const dueDate = savedOrCurrentField(row, 'dueDate')
      const urgentSource = savedOrCurrentField(row, 'urgent')?.toLowerCase()
      const paperRow = {
        rowId: row.rowId,
        type: row.type,
        ...(row.objectId ? { objectId: row.objectId } : {}),
        height: row.height,
        ...(title ? { title } : {}),
        ...(body ? { body } : {}),
        ...(assignee && objectKindForId(assignee) === 'person' ? { assigneeId: assignee } : {}),
        ...(dueDate ? { dueDate } : {}),
        ...(row.type === 'task' ? { urgent: urgentSource === 'true' || urgentSource === 'yes' || urgentSource === 'y' } : {}),
      }
      const savedObjectFields = savedObjectFieldsForPaperRow(paperRow)
      return {
        ...paperRow,
        ...(savedObjectFields ? { savedObjectFields } : {}),
      }
    }),
    updatedAt: document.updatedAt || page.updatedAt,
  }
}

/**
 * Apply a native `paperSaved` event to the paper record. A sidecar this build
 * cannot read (newer format, foreign paper) only bumps `updatedAt`; it must
 * never throw out of the event listener.
 */
export function paperRecordAfterNativeSave(page: PaperRecord, event: { updatedAt: string; inkDocument?: unknown }): PaperRecord {
  if (event.inkDocument) {
    try {
      return paperRecordWithInkDocument(page, event.inkDocument)
    } catch {
      // best-effort: ink that does not apply falls through to the timestamp-only update
    }
  }
  return { ...page, updatedAt: event.updatedAt }
}

export function paperInkExtractedText(document: Pick<PaperInkDocument, 'headerCells' | 'rows'>) {
  return [
    ...document.headerCells.map((cell) => cell.extractedText),
    ...document.rows.flatMap((row) => row.cells.map((cell) => cell.extractedText)),
  ].map((text) => text.trim()).filter(Boolean).join('\n')
}

export function paperRelatedTaskIds(page: Pick<PaperRecord, 'rows'>) {
  return page.rows
    .filter((row) => row.type === 'task' && row.objectId != null && objectKindForId(row.objectId) === 'task')
    .map((row) => row.objectId!)
}

export function paperRelatedNoteIds(page: Pick<PaperRecord, 'rows'>) {
  return page.rows
    .filter((row) => row.type === 'note' && row.objectId != null && objectKindForId(row.objectId) === 'note')
    .map((row) => row.objectId!)
}

export function paperRowsNeedingObjectCreation(page: Pick<PaperRecord, 'rows'>) {
  return page.rows.filter((row) => !row.objectId)
}
