import { comparePinnedFirst } from './objectSortModel'
import type { NoteRecord, TaskRecord } from './types'
import { compareCodePoints } from './compareCodePoints'

export type TaskOrderContext = { kind: 'parentTask'; id: string } | { kind: 'project'; id: string }

export function compareNotesByTaskSequence(left: NoteRecord, right: NoteRecord) {
  return comparePinnedFirst(left, right)
    || (left.sequence ?? 0) - (right.sequence ?? 0)
    || compareCodePoints(left.createdAt, right.createdAt)
    || compareCodePoints(left.id, right.id)
}

export function compareTasksBySequence(left: TaskRecord, right: TaskRecord) {
  return comparePinnedFirst(left, right)
    || (left.sequence ?? 0) - (right.sequence ?? 0)
    || compareCodePoints(left.createdAt, right.createdAt)
    || compareCodePoints(left.id, right.id)
}

export function taskMatchesOrderContext(task: TaskRecord, context: TaskOrderContext) {
  if (context.kind === 'parentTask') return task.parentTaskId === context.id
  return task.projectId === context.id
}

export function sameTaskOrderContext(left: TaskOrderContext, right: TaskOrderContext) {
  return left.kind === right.kind && left.id === right.id
}
