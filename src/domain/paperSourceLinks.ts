import type { NoteRecord, PaperRecord, PaperRow, TaskRecord } from './types'
import { nowDate } from './dateKeys'

function paperRowSource(page: Pick<PaperRecord, 'id'>, row: Pick<PaperRow, 'rowId'>) {
  return { sourcePaperId: page.id, sourcePaperRowId: row.rowId }
}

export function savedObjectFieldsForPaperRow(row: Pick<PaperRow, 'type' | 'title' | 'body' | 'assigneeId' | 'dueDate' | 'urgent'>) {
  const fields: Record<string, string> = {}
  if (row.title?.trim()) fields.title = row.title.trim()
  if (row.body?.trim()) fields.body = row.body.trim()
  if (row.assigneeId?.trim()) fields.assignee = row.assigneeId.trim()
  if (row.dueDate?.trim()) fields.dueDate = row.dueDate.trim()
  if (row.type === 'task') fields.urgent = row.urgent ? 'true' : 'false'
  return Object.keys(fields).length ? fields : undefined
}

export function paperRowWithSyncedObjectFields(row: PaperRow): PaperRow {
  const savedObjectFields = savedObjectFieldsForPaperRow(row)
  const { savedObjectFields: _previousSavedObjectFields, ...rest } = row
  void _previousSavedObjectFields
  return savedObjectFields ? { ...rest, savedObjectFields } : rest
}

function paperRowTaskPatch(task: TaskRecord, page: Pick<PaperRecord, 'id' | 'projectId'>, row: PaperRow, now: string): Partial<TaskRecord> {
  const name = row.title?.trim() || row.body?.trim() || task.name
  return {
    name,
    assignees: row.assigneeId ? [row.assigneeId] : task.assignees,
    dueDate: row.dueDate || undefined,
    urgent: Boolean(row.urgent),
    projectId: task.projectId ?? page.projectId,
    ...paperRowSource(page, row),
    updatedAt: now,
  }
}

function paperRowNotePatch(note: NoteRecord, page: Pick<PaperRecord, 'id' | 'projectId' | 'participants'>, row: PaperRow, now: string): Partial<NoteRecord> {
  const body = row.body?.trim() || row.title?.trim() || note.body
  return {
    body,
    people: note.people.length ? note.people : page.participants,
    projectId: note.projectId ?? page.projectId,
    ...paperRowSource(page, row),
    updatedAt: now,
  }
}

export function taskRecordWithPaperRowSource(task: TaskRecord, page: Pick<PaperRecord, 'id' | 'projectId'>, row: PaperRow, now = nowDate().toISOString()): TaskRecord {
  if (row.type !== 'task') return task
  return {
    ...task,
    ...paperRowTaskPatch(task, page, row, now),
  }
}

export function noteRecordWithPaperRowSource(note: NoteRecord, page: Pick<PaperRecord, 'id' | 'projectId' | 'participants'>, row: PaperRow, now = nowDate().toISOString()): NoteRecord {
  if (row.type !== 'note') return note
  return {
    ...note,
    ...paperRowNotePatch(note, page, row, now),
  }
}

export function taskRecordWithPaperRowSourceFromInk(task: TaskRecord, page: Pick<PaperRecord, 'id' | 'projectId'>, row: PaperRow, now = nowDate().toISOString()): TaskRecord {
  return taskRecordWithPaperRowSource(task, page, row, now)
}

export function noteRecordWithPaperRowSourceFromInk(note: NoteRecord, page: Pick<PaperRecord, 'id' | 'projectId' | 'participants'>, row: PaperRow, now = nowDate().toISOString()): NoteRecord {
  return noteRecordWithPaperRowSource(note, page, row, now)
}

export function paperRecordClearingObjectLink(page: PaperRecord, type: PaperRow['type'], objectId: string, now = nowDate().toISOString()): PaperRecord {
  let changed = false
  const rows = page.rows.map((row) => {
    if (row.type !== type || row.objectId !== objectId) return row
    changed = true
    const { objectId: _removedObjectId, ...rest } = row
    void _removedObjectId
    return rest
  })
  return changed ? { ...page, rows, updatedAt: now } : page
}
