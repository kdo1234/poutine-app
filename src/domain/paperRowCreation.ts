import type { PaperRecord, PaperRow, PaperRowType } from './types'
import { isPoutineId } from './ids'
import { savedObjectFieldsForPaperRow } from './paperSourceLinks'
import { nowDate } from './dateKeys'

export type PaperRowCreateFields = Record<string, string>

function normalizedSavedFields(fields: PaperRowCreateFields) {
  return Object.fromEntries(
    Object.entries(fields)
      .map(([key, value]) => [key, value.trim()] as const)
      .filter(([, value]) => value.length > 0),
  )
}

export function paperRecordWithCreatedRow(
  page: PaperRecord,
  request: { rowId: string; rowType: PaperRowType; fields: PaperRowCreateFields },
  objectId: string,
  now = nowDate().toISOString(),
): PaperRecord {
  const existing = page.rows.find((row) => row.rowId === request.rowId)
  const title = (request.fields.title || request.fields.body || request.fields.extracted || '').trim()
  const body = (request.fields.body || request.fields.extracted || title).trim()
  const rawSavedObjectFields = normalizedSavedFields(request.fields)
  const assignee = (request.fields.assignee || '').trim()
  const assigneeId = isPoutineId(assignee, 'person') ? assignee : undefined
  const row: PaperRow = request.rowType === 'task'
    ? {
        rowId: request.rowId,
        type: 'task',
        objectId,
        height: existing?.height ?? 88,
        title,
        body,
        assigneeId,
        dueDate: request.fields.dueDate || undefined,
        urgent: request.fields.urgent === 'true',
      }
    : {
        rowId: request.rowId,
        type: 'note',
        objectId,
        height: existing?.height ?? 88,
        title,
        body,
      }
  const savedObjectFields = Object.keys(rawSavedObjectFields).length ? rawSavedObjectFields : savedObjectFieldsForPaperRow(row)
  const linkedRow = savedObjectFields ? { ...row, savedObjectFields } : row

  return {
    ...page,
    rows: existing
      ? page.rows.map((item) => item.rowId === request.rowId ? linkedRow : item)
      : [...page.rows, linkedRow],
    updatedAt: now,
  }
}
