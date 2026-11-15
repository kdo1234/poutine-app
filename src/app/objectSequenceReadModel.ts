import type { NoteRecord, TaskRecord } from '../domain/types'
import { taskMatchesOrderContext } from '../domain/taskOrdering'
import { readModelRead, readModelValue } from '../services/readModel/readFailures'
import type { ReadModelListKind } from '../services/readModel/types'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { TaskOrderContext } from './useObjectDragAndDrop'
import { mergeRecordsById, objectRecordsFromConfiguredReadModelRows, READ_MODEL_RELATED_LIST_LIMIT, type ReadModelListQuerySource } from './readModelListRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { localDateKey } from '../domain/dateKeys'

/** What the render-time (`…FromView`) forms read through: the read-model view. */
export type SequenceReadModelSource = ReadModelView

type Sequenced = { id: string; sequence?: number }

/**
 * One past the highest `sequence` any object in a context holds. The read
 * model answers for the whole vault (a SQL MAX); the loaded records still
 * count, so an object saved a moment ago that the index has not caught up with
 * is not handed its own number again. With no read model (or a failing one)
 * the loaded records alone decide, which can repeat a number held by an object
 * that is not loaded; a repeat only ties the order, it never overwrites.
 */
function nextSequence(
  view: ReadModelView | null | undefined,
  kind: ReadModelListKind,
  where: Readonly<Record<string, string>>,
  loadedInContext: readonly Sequenced[],
  excludedId: string,
): number {
  const fromIndex = readModelValue(readModelRead(() => view?.read('maxColumnValue', { kind, column: 'sequence', where, excludeIds: excludedId ? [excludedId] : [] })), null)
  const loaded = loadedInContext.filter((record) => record.id !== excludedId).map((record) => record.sequence ?? 0)
  return Math.max(fromIndex ?? 0, ...loaded, 0) + 1
}

/** The task field a task-order context is keyed by. */
function taskOrderContextField(context: TaskOrderContext): 'parentTaskId' | 'projectId' {
  return context.kind === 'parentTask' ? 'parentTaskId' : 'projectId'
}

/** The render-time form of `nextTaskSequenceInContext`: a view with no answer yet counts the loaded tasks only. */
export function nextTaskSequenceInContextFromView(view: SequenceReadModelSource | null | undefined, context: TaskOrderContext, loadedTasks: readonly TaskRecord[], excludedTaskId = ''): number {
  const loaded = loadedTasks.filter((task) => taskMatchesOrderContext(task, context))
  return nextSequence(view, 'task', { [taskOrderContextField(context)]: context.id }, loaded, excludedTaskId)
}

/** The render-time form of `nextNoteSequenceInTask`: a view with no answer yet counts the loaded notes only. */
export function nextNoteSequenceInTaskFromView(view: SequenceReadModelSource | null | undefined, taskId: string, loadedNotes: readonly NoteRecord[], excludedNoteId = ''): number {
  const loaded = loadedNotes.filter((note) => note.taskId === taskId)
  return nextSequence(view, 'note', { taskId }, loaded, excludedNoteId)
}

/** The next task sequence of a context at save time: the vault-wide MAX fetched through the read model. */
export async function nextTaskSequenceInContext(readModel: ReadModelReader | null | undefined, context: TaskOrderContext, loadedTasks: readonly TaskRecord[], excludedTaskId = ''): Promise<number> {
  if (!readModel) return nextTaskSequenceInContextFromView(null, context, loadedTasks, excludedTaskId)
  return resolveReadModelView(readModel, (view) => nextTaskSequenceInContextFromView(view, context, loadedTasks, excludedTaskId))
}

/** The next note sequence of a task at save time: the vault-wide MAX fetched through the read model. */
export async function nextNoteSequenceInTask(readModel: ReadModelReader | null | undefined, taskId: string, loadedNotes: readonly NoteRecord[], excludedNoteId = ''): Promise<number> {
  if (!readModel) return nextNoteSequenceInTaskFromView(null, taskId, loadedNotes, excludedNoteId)
  return resolveReadModelView(readModel, (view) => nextNoteSequenceInTaskFromView(view, taskId, loadedNotes, excludedNoteId))
}

/**
 * The tasks of an order context (a project's or a parent task's), for a drag reorder: the
 * read model's page of them (READ-1, not the app shell's capped list) with the loaded ones,
 * fresher, over it. Unordered; the caller sorts by sequence.
 */
export function tasksInOrderContext(index: ReadModelListQuerySource | null | undefined, context: TaskOrderContext, loadedTasks: readonly TaskRecord[]): TaskRecord[] {
  const rows = queryTaskReadModelRows(index, {
    today: localDateKey(),
    extraFilters: { [taskOrderContextField(context)]: context.id },
    filters: { archive: 'withArchived', status: 'all', mode: 'list' },
    limit: READ_MODEL_RELATED_LIST_LIMIT,
  }).rows
  return mergeRecordsById(objectRecordsFromConfiguredReadModelRows('task', rows), loadedTasks.filter((task) => taskMatchesOrderContext(task, context)))
}

/** A task's notes, for a drag reorder: the read model's page of them with the loaded ones over it (READ-1). */
export function notesInTask(index: ReadModelListQuerySource | null | undefined, taskId: string, loadedNotes: readonly NoteRecord[]): NoteRecord[] {
  const rows = queryNoteReadModelRows(index, {
    extraFilters: { taskId },
    filters: { archive: 'withArchived' },
    limit: READ_MODEL_RELATED_LIST_LIMIT,
  }).rows
  return mergeRecordsById(objectRecordsFromConfiguredReadModelRows('note', rows), loadedNotes.filter((note) => note.taskId === taskId))
}
