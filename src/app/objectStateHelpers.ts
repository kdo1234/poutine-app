import type { EditorStatesFor, ObjectEditorStates, ObjectStateHelpersDeps } from './objectStateHelperDeps'
import { makeEditorStates } from './kindHooks/kindEditorStates'
import { compareNotesByTaskSequence, compareTasksBySequence, taskMatchesOrderContext } from '../domain/taskOrdering'
import { nextNoteSequenceInTask, nextTaskSequenceInContext, notesInTask, tasksInOrderContext } from './objectSequenceReadModel'
import { objectReferenceResolutionFor } from './objectReferenceResolution'
import type { TaskOrderContext } from './useObjectDragAndDrop'
import { taskEditorDraftFromField } from './appHelpers'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import type {
  
  NoteRecord,
  TaskRecord,
} from '../domain/types'

export interface ObjectStateHelpers extends ObjectEditorStates {
  editorStatesFor: EditorStatesFor
  /** Event-time (a drag reorder): the read model's page of the task's notes, the loaded over them. */
  notesForTaskInSequence: (taskId: string, sourceNotes?: NoteRecord[]) => Promise<NoteRecord[]>
  /** Event-time (save / create): one past the vault-wide highest note sequence of the task. */
  nextNoteSequenceForTask: (taskId: string, excludedNoteId?: string) => Promise<number>
  /** Event-time (a drag reorder): the order context's tasks in order. */
  tasksForOrderContext: (context: TaskOrderContext, sourceTasks?: TaskRecord[]) => Promise<TaskRecord[]>
  /** Event-time (save / create): one past the vault-wide highest task sequence of the context. */
  nextTaskSequenceForContext: (context: TaskOrderContext, excludedTaskId?: string) => Promise<number>
}

export function makeObjectStateHelpers(deps: ObjectStateHelpersDeps): ObjectStateHelpers {
  const renderStates = editorStatesOver(deps, deps.readModelView)
  /** A task's notes in order: the given notes, else the read model's with the loaded over them (READ-1). */
  async function notesForTaskInSequence(taskId: string, sourceNotes?: NoteRecord[]) {
    const notes = sourceNotes ?? await readOverView(deps.readModel, (view) => notesInTask(view, taskId, deps.records.note))
    return [...notes.filter((note) => note.taskId === taskId)].sort(compareNotesByTaskSequence)
  }

  function nextNoteSequenceForTask(taskId: string, excludedNoteId = '') {
    return nextNoteSequenceInTask(deps.readModel, taskId, deps.records.note, excludedNoteId)
  }

  /** An order context's tasks in order: the given tasks, else the read model's with the loaded over them (READ-1). */
  async function tasksForOrderContext(context: TaskOrderContext, sourceTasks?: TaskRecord[]) {
    const tasks = sourceTasks ?? await readOverView(deps.readModel, (view) => tasksInOrderContext(view, context, deps.records.task))
    return [...tasks.filter((task) => taskMatchesOrderContext(task, context))].sort(compareTasksBySequence)
  }

  function nextTaskSequenceForContext(context: TaskOrderContext, excludedTaskId = '') {
    return nextTaskSequenceInContext(deps.readModel, context, deps.records.task, excludedTaskId)
  }

  return {
    ...renderStates,
    editorStatesFor: (view, draftField) => editorStatesOver(draftField ? {
      ...deps,
      draftField,
      // The task draft from the same frozen drafts (what `taskEditorDraft` reads live).
      taskEditorDraft: (task) => taskEditorDraftFromField(task, draftField),
      transcriptDraftValuesFor: (valuesView) => deps.transcriptDraftValuesFor(valuesView, draftField),
    } : deps, view),
    notesForTaskInSequence, nextNoteSequenceForTask, tasksForOrderContext, nextTaskSequenceForContext,
  }
}

/** `compute` over a view whose every answer was fetched through `reader` (no reader: the unavailable view). */
function readOverView<T>(reader: ReadModelReader | null | undefined, compute: (view: ReadModelView | null) => T): Promise<T> {
  return reader ? resolveReadModelView(reader, compute) : Promise.resolve(compute(null))
}

function editorStatesOver(deps: ObjectStateHelpersDeps, view: ReadModelView | null | undefined): ObjectEditorStates {
  // Parent checks over the whole vault (never the loaded/capped lists); reference drafts hold ids (KIND-3).
  return { editorStates: makeEditorStates({ deps, view, references: objectReferenceResolutionFor(view) }) }
}
