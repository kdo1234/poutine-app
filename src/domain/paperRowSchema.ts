import { isCalendarDateKey } from './dateKeys'
import { isPoutineId } from './ids'
import type { PaperRow } from './types'

const paperRowKeys = new Set(['rowId', 'type', 'objectId', 'savedObjectFields', 'height', 'title', 'assigneeId', 'urgent', 'dueDate', 'body'])

/**
 * A paper's `rows` field (`paperRow[]`): one stored row normalized, or the reason it is
 * invalid. A paper row is a task or note line drawn on the page (KIND-2: paper-owned, declared
 * under the paper descriptor's `[handWritten] modules`).
 */
export function normalizePaperRow(value: unknown): PaperRow | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'contains an invalid row.'
  const row = value as Record<string, unknown>
  const rowId = typeof row.rowId === 'string' ? row.rowId.trim() : ''
  if (!rowId) return 'contains a row without a rowId.'
  const unknownKey = Object.keys(row).find((key) => !paperRowKeys.has(key))
  if (unknownKey) return `contains row ${rowId} with a key this version does not know: ${unknownKey}.`
  if (row.urgent !== undefined && typeof row.urgent !== 'boolean') return `contains row ${rowId} with an urgent value that is not true or false.`
  if (row.title !== undefined && typeof row.title !== 'string') return `contains row ${rowId} with a title that is not text.`
  if (row.body !== undefined && typeof row.body !== 'string') return `contains row ${rowId} with a body that is not text.`
  const type = row.type === 'task' || row.type === 'note' ? row.type : ''
  if (!type) return `contains row ${rowId} with an invalid type.`
  const objectId = typeof row.objectId === 'string' && row.objectId.trim() ? row.objectId.trim() : undefined
  if (objectId && !isPoutineId(objectId, type)) return `contains row ${rowId} with an invalid ${type} objectId.`
  const height = Number(row.height ?? 72)
  if (!Number.isFinite(height) || height < 32) return `contains row ${rowId} with an invalid height.`
  // Same rule as the date field schema (objectSchemas.ts), called on the shared date-key
  // owner directly so this module does not import the schema layer (CH15 cycle break).
  const dueDate = typeof row.dueDate === 'string' && row.dueDate.trim() ? row.dueDate.trim() : undefined
  if (dueDate && (!/^\d{4}-\d{2}-\d{2}$/u.test(dueDate) || !isCalendarDateKey(dueDate))) {
    return `contains row ${rowId} with an invalid due date.`
  }
  const assigneeId = typeof row.assigneeId === 'string' && row.assigneeId.trim() ? row.assigneeId.trim() : undefined
  if (assigneeId && !isPoutineId(assigneeId, 'person')) return `contains row ${rowId} with an invalid assignee.`
  const savedObjectFields = normalizeStringMap(row.savedObjectFields)
  return {
    rowId,
    type,
    objectId,
    ...(savedObjectFields ? { savedObjectFields } : {}),
    height,
    title: typeof row.title === 'string' ? row.title : undefined,
    assigneeId,
    urgent: row.urgent === true,
    dueDate,
    body: typeof row.body === 'string' ? row.body : undefined,
  }
}

function normalizeStringMap(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value as Record<string, unknown>)
    .map(([key, item]) => [key, typeof item === 'string' ? item.trim() : ''] as const)
    .filter(([key, item]) => key.trim() && item)
  return entries.length ? Object.fromEntries(entries) : undefined
}
