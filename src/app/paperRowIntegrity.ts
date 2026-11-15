import { recordsByKind } from '../domain/workspaceObjects'
import type { WorkspaceObject } from '../domain/types'
import type { IntegrityFinding } from './integrityFinding'

type ObjectFinding = (object: WorkspaceObject, category: 'orphaned-page-row', severity: 'error' | 'warning', title: string, detail: string) => IntegrityFinding

/**
 * Paper (page) row integrity: a row's linked task or note and assignee must exist, and a
 * task or note made from a page row must be linked back by that row. Paper-owned (KIND-2:
 * declared under the paper descriptor's `[handWritten] modules`).
 */
export function orphanedPaperRowFindings(objects: readonly WorkspaceObject[], objectFinding: ObjectFinding) {
  const groups = recordsByKind(objects)
  const taskIds = new Set(groups.task.map((task) => task.id))
  const noteIds = new Set(groups.note.map((note) => note.id))
  const personIds = new Set(groups.person.map((person) => person.id))
  const paperById = new Map(groups.paper.map((page) => [page.id, page]))
  const output = groups.paper.flatMap((page) => page.rows.flatMap((row) => {
    const output: IntegrityFinding[] = []
    if (row.objectId) {
      const exists = row.type === 'task' ? taskIds.has(row.objectId) : noteIds.has(row.objectId)
      if (!exists) output.push(objectFinding(page, 'orphaned-page-row', 'error', 'Orphaned page row object link', `${page.id} row ${row.rowId} links to missing ${row.type} ${row.objectId}.`))
    }
    if (row.assigneeId && !personIds.has(row.assigneeId)) output.push(objectFinding(page, 'orphaned-page-row', 'error', 'Orphaned page row assignee', `${page.id} row ${row.rowId} assigns missing person ${row.assigneeId}.`))
    return output
  }))
  for (const task of groups.task) {
    if (!task.sourcePaperId || !task.sourcePaperRowId) continue
    const page = paperById.get(task.sourcePaperId)
    const row = page?.rows.find((item) => item.rowId === task.sourcePaperRowId)
    if (!row || row.type !== 'task' || row.objectId !== task.id) output.push(objectFinding(task, 'orphaned-page-row', 'warning', 'Task page source is not linked back', `${task.id} points to ${task.sourcePaperId} row ${task.sourcePaperRowId}, but that row does not link back to the task.`))
  }
  for (const note of groups.note) {
    if (!note.sourcePaperId || !note.sourcePaperRowId) continue
    const page = paperById.get(note.sourcePaperId)
    const row = page?.rows.find((item) => item.rowId === note.sourcePaperRowId)
    if (!row || row.type !== 'note' || row.objectId !== note.id) output.push(objectFinding(note, 'orphaned-page-row', 'warning', 'Note page source is not linked back', `${note.id} points to ${note.sourcePaperId} row ${note.sourcePaperRowId}, but that row does not link back to the note.`))
  }
  return output
}
