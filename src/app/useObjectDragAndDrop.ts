import { useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { canReparentProject } from '../domain/inboxProject'
import { projectDropTargetReason } from './projectLocation'
import { parentAssignmentBlocked, type ObjectReferenceResolution } from '../domain/referenceResolution'
import { setObjectReferenceDragData, type ObjectReferenceLinkKind } from '../domain/objectReferenceLinks'
import type { NoteRecord, ObjectKind, ProjectRecord, TaskRecord, WorkspaceObject } from '../domain/types'
import { saveManySaveMutation, type ObjectMutationReport, type SaveManyRequest, throwIfMutationFailed } from './objectMutationCoordinator'
import { resolveReferences } from './objectReferenceResolution'
import type { ReadModelReader } from '../services/readModel/client/types'
import type { DockRowMove } from './types'
import { partialRowRecordFields } from '../services/readModel/partialRowRecords'
import { dropNotSavedNotice } from '../domain/appNotices'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { playHaptic } from '../platform/haptics'
import { reportUiPromiseFailure, publishAppNotice } from './appNoticeStore'
import { requestObjectFileDrag } from './objectFileDrag'
import { logRuntimeError } from '../services/logger'
import type { TaskOrderContext } from '../domain/taskOrdering'
import { nowDate } from '../domain/dateKeys'

type DraggedKind = 'task' | 'project' | 'note'

export type { TaskOrderContext }

export type UseObjectDragAndDropDeps = {
  workspaceReady: boolean
  /** Reparenting cycle checks over the whole vault, render-time: a drag-over's drop feedback. */
  references: ObjectReferenceResolution
  /** The primary vault's reader: a drop re-checks the cycle through it before it writes (fail closed). */
  readModel: ReadModelReader
  objectFieldDrafts: Record<string, Record<string, unknown>>
  clearOpenPanelMenuTimer: () => void
  taskMatchesOrderContext: (task: TaskRecord, context: TaskOrderContext) => boolean
  sameTaskOrderContext: (left: TaskOrderContext, right: TaskOrderContext) => boolean
  /** Event-time (a drop): the order context's tasks in order, from the read model (objectStateHelpers). */
  tasksForOrderContext: (context: TaskOrderContext) => TaskRecord[] | Promise<TaskRecord[]>
  /** Event-time (a drop): the task's notes in order, from the read model (objectStateHelpers). */
  notesForTaskInSequence: (taskId: string) => NoteRecord[] | Promise<NoteRecord[]>
  /**
   * The dragged object, read from its file (READ-1, READ-3): resolved when its drag starts (or
   * first passes over a row, a drag from another window), so any object of the vault drags,
   * never only one a capped page or the loaded records hold; a drop writes from it.
   */
  resolveWorkspaceObject: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  patchDraft: (objectKey: string, field: string, value: unknown) => void
  /** Primary vault root. Mac drag-out resolves the object file inside it (SM15). */
  vaultPath: string
}

export function useObjectDragAndDrop(deps: UseObjectDragAndDropDeps) {
  const {
    workspaceReady, references, readModel, objectFieldDrafts,
    clearOpenPanelMenuTimer, taskMatchesOrderContext, sameTaskOrderContext, tasksForOrderContext,
    notesForTaskInSequence, resolveWorkspaceObject, saveManyObjectMutations, patchDraft, vaultPath,
  } = deps

  const [draggedTaskId, setDraggedTaskId] = useState('')
  const [taskDropTargetId, setTaskDropTargetId] = useState('')
  const [draggedProjectId, setDraggedProjectId] = useState('')
  const [projectDropTargetId, setProjectDropTargetId] = useState('')
  const [draggedNoteId, setDraggedNoteId] = useState('')
  const [noteDropTarget, setNoteDropTarget] = useState<{ taskId: string; noteId: string; position: 'before' | 'after' } | null>(null)
  const [taskOrderDropTarget, setTaskOrderDropTarget] = useState<{ context: TaskOrderContext; taskId: string; position: 'before' | 'after' } | null>(null)
  // The objects being dragged, read from their files (`kind:id` → object; null: unreadable).
  const [draggedObjects, setDraggedObjects] = useState<Record<string, WorkspaceObject | null>>({})
  const draggedObjectsRef = useRef(draggedObjects)
  draggedObjectsRef.current = draggedObjects
  const resolvingRef = useRef(new Set<string>())

  /** Mac file drag (SM15). The in-app drop data is already on the event; this does not cancel it. */
  function offerObjectFileDrag(kind: string, id: string) {
    if (!vaultPath || !id) return
    requestObjectFileDrag({ root: vaultPath, kind, id })
  }

  function draggedObject<T extends WorkspaceObject>(kind: DraggedKind, id: string): T | undefined {
    return (draggedObjects[`${kind}:${id}`] ?? undefined) as T | undefined
  }

  /** Starts reading a dragged object from its file (once per drag); drag-over answers once it lands. */
  function resolveDraggedObject(kind: DraggedKind, id: string) {
    const key = `${kind}:${id}`
    if (!id || key in draggedObjectsRef.current || resolvingRef.current.has(key)) return
    resolvingRef.current.add(key)
    void (async () => {
      try {
        const object = await resolveWorkspaceObject(kind, id).catch((error: unknown) => { logRuntimeError('vault.dragged_object_read_failed', error); return null })
        if (!resolvingRef.current.delete(key)) return
        setDraggedObjects((current) => ({ ...current, [key]: object && object.id === id ? object : null }))
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
  }

  /** A drop's source: the object read when its drag started, else read now (a drop from another window). */
  async function dropSource<T extends WorkspaceObject>(kind: DraggedKind, id: string): Promise<T | undefined> {
    const known = draggedObjectsRef.current[`${kind}:${id}`]
    if (known !== undefined) return (known ?? undefined) as T | undefined
    const object = await resolveWorkspaceObject(kind, id).catch((error: unknown) => { logRuntimeError('vault.dragged_object_read_failed', error); return null })
    return object && object.id === id ? object as T : undefined
  }

  function forgetDraggedObjects() {
    resolvingRef.current.clear()
    setDraggedObjects((current) => (Object.keys(current).length ? {} : current))
  }

  /**
   * The object a drop writes, as its file holds it: the rows a drag shows come from the read
   * model, which leaves fields out (a task's sourceQuoteText, completedAt, …), so writing a row
   * back would overwrite them (STORE-4, READ-3). Null (the drop writes nothing) when a row's
   * file can't be read.
   */
  async function wholeRecord<T extends WorkspaceObject>(kind: ObjectKind, record: T): Promise<T | null> {
    const loaded = await resolveWorkspaceObject(kind, record.id).catch((error: unknown) => { logRuntimeError('vault.drop_record_read_failed', error); return null })
    if (loaded) return loaded as T
    return partialRowRecordFields(record) ? null : record
  }

  /** A drop's writes, all or nothing (Z6): a failure leaves none applied and throws its reason. */
  async function persistOptimisticUpdates(updates: SaveManyRequest['mutations']) {
    const report = await saveManyObjectMutations({ source: 'drag-drop', allOrNothing: true, mutations: updates })
    throwIfMutationFailed(report)
  }

  /** A drop that saved nothing says why through the notify owner (Z6, UI-4), never silently. */
  function tellDropNotSaved(error: unknown) {
    publishAppNotice(dropNotSavedNotice(plainErrorCause(error)))
  }

  /**
   * A reorder's writes: each record whose sequence changes, as its file holds it. Null (and a
   * notice) when a row's file can't be read, so the drop writes nothing rather than part.
   */
  async function sequenceUpdates<T extends TaskRecord | NoteRecord>(kind: 'task' | 'note', ordered: readonly T[]): Promise<SaveManyRequest['mutations'] | null> {
    const now = nowDate().toISOString()
    const updates: SaveManyRequest['mutations'] = []
    for (const [index, record] of ordered.entries()) {
      const sequence = index + 1
      if ((record.sequence ?? 0) === sequence) continue
      const whole = await wholeRecord(kind, record)
      if (!whole) {
        tellDropNotSaved(new Error(`One of the ${kind}s couldn't be read from its file, so the order was left as it was.`))
        return null
      }
      updates.push(saveManySaveMutation(kind, { ...whole, sequence, updatedAt: now }, whole))
    }
    return updates
  }

  async function persistReorder<T extends TaskRecord | NoteRecord>(kind: 'task' | 'note', ordered: readonly T[]) {
    const updates = await sequenceUpdates(kind, ordered)
    if (updates && updates.length > 0) await persistOptimisticUpdates(updates).catch(tellDropNotSaved)
  }

  /**
   * `sourceTask`: the dragged task as read from its file; the target is a task row of the
   * primary vault (the dock gives only those a drop). `resolution`: the render-time references
   * for drag-over feedback, resolved ones for a drop.
   */
  function canDropTaskOnTask(sourceTask: TaskRecord | undefined, targetTaskId: string, resolution: ObjectReferenceResolution = references) {
    if (!workspaceReady || !sourceTask || !targetTaskId || sourceTask.id === targetTaskId) return false
    if (sourceTask.parentTaskId === targetTaskId) return false
    return !parentAssignmentBlocked(resolution.parentCheck('task', sourceTask.id, targetTaskId))
  }

  function beginTaskRowDrag(event: DragEvent<HTMLElement>, taskId: string, title: string) {
    clearOpenPanelMenuTimer()
    if (!taskId) return
    playHaptic('light')
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('application/x-poutine-task', taskId)
    event.dataTransfer.setData('text/plain', taskId)
    setObjectReferenceDragData(event.dataTransfer, { id: taskId, kind: 'task', title })
    setDraggedTaskId(taskId)
    resolveDraggedObject('task', taskId)
    offerObjectFileDrag('task', taskId)
  }

  function taskIdFromDragEvent(event: DragEvent<HTMLElement>) {
    return event.dataTransfer.getData('application/x-poutine-task') || draggedTaskId
  }

  function dragTaskOverTask(event: DragEvent<HTMLElement>, targetTaskId: string) {
    const sourceTaskId = taskIdFromDragEvent(event)
    resolveDraggedObject('task', sourceTaskId)
    if (!canDropTaskOnTask(draggedObject<TaskRecord>('task', sourceTaskId), targetTaskId)) {
      event.dataTransfer.dropEffect = 'none'
      if (taskDropTargetId === targetTaskId) setTaskDropTargetId('')
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (taskDropTargetId !== targetTaskId) setTaskDropTargetId(targetTaskId)
  }

  function leaveTaskDropTarget(event: DragEvent<HTMLElement>, targetTaskId: string) {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && event.currentTarget.contains(nextTarget)) return
    if (taskDropTargetId === targetTaskId) setTaskDropTargetId('')
  }

  async function reparentTaskFromDrop(sourceTaskId: string, targetTaskId: string) {
    const sourceTask = await dropSource<TaskRecord>('task', sourceTaskId)
    forgetDraggedObjects()
    // The cycle check a write relies on is answered through the client, never a render answer.
    if (!sourceTask || !(await resolveReferences(readModel, (resolution) => canDropTaskOnTask(sourceTask, targetTaskId, resolution)))) return
    writeTaskParent(sourceTask, targetTaskId)
  }

  /** Writes a task's new parent (none: `undefined`) and mirrors it into an open draft. */
  function writeTaskParent(sourceTask: TaskRecord, parentTaskId: string | undefined) {
    const updatedTask: TaskRecord = {
      ...sourceTask,
      parentTaskId,
      updatedAt: nowDate().toISOString(),
    }
    const updates: SaveManyRequest['mutations'] = [saveManySaveMutation('task', updatedTask, sourceTask)]
    if (objectFieldDrafts[sourceTask.id]) patchDraft(sourceTask.id, 'parentTaskId', parentTaskId ?? '')
    void persistOptimisticUpdates(updates).catch((error: unknown) => {
      if (objectFieldDrafts[sourceTask.id]) patchDraft(sourceTask.id, 'parentTaskId', sourceTask.parentTaskId ?? '')
      tellDropNotSaved(error)
    })
  }

  /** Outdent: the task moves up one level, to its parent's parent (or to no parent task). */
  async function outdentTask(taskId: string, parentTaskId: string) {
    const [sourceTask, parentTask] = await Promise.all([dropSource<TaskRecord>('task', taskId), dropSource<TaskRecord>('task', parentTaskId)])
    if (!sourceTask || !parentTask || sourceTask.parentTaskId !== parentTaskId) return
    writeTaskParent(sourceTask, parentTask.parentTaskId || undefined)
  }

  /**
   * X8, J12-1: the keyboard path of every row drag, with the same writes. Up and Down reorder
   * among the row's siblings (`siblingIds`, in list order), Indent makes the task a subtask of
   * the sibling above it, and Outdent moves a subtask up one level. Returns whether it moved.
   */
  function moveTaskWithKeyboard(taskId: string, context: TaskOrderContext, siblingIds: readonly string[], move: DockRowMove): boolean {
    const index = siblingIds.indexOf(taskId)
    if (index < 0) return false
    const before = siblingIds[index - 1]
    const after = siblingIds[index + 1]
    if (move === 'up' && before) void reorderTaskFromDrop(taskId, before, context, 'before')
    else if (move === 'down' && after) void reorderTaskFromDrop(taskId, after, context, 'after')
    else if (move === 'indent' && before) void reparentTaskFromDrop(taskId, before)
    else if (move === 'outdent' && context.kind === 'parentTask') void outdentTask(taskId, context.id)
    else return false
    return true
  }

  /** The keyboard path of a note's drag inside its task: Up and Down among the task's notes. */
  function moveNoteWithKeyboard(noteId: string, taskId: string, siblingIds: readonly string[], move: DockRowMove): boolean {
    const index = siblingIds.indexOf(noteId)
    const target = move === 'up' ? siblingIds[index - 1] : move === 'down' ? siblingIds[index + 1] : undefined
    if (index < 0 || !target) return false
    void reorderTaskNoteFromDrop(noteId, target, taskId, move === 'up' ? 'before' : 'after')
    return true
  }

  function dropTaskOnTask(event: DragEvent<HTMLElement>, targetTaskId: string) {
    event.preventDefault()
    event.stopPropagation()
    const sourceTaskId = taskIdFromDragEvent(event)
    setDraggedTaskId('')
    setTaskDropTargetId('')
    void reparentTaskFromDrop(sourceTaskId, targetTaskId)
  }

  /** The target row is listed in `context` (the dock gives its rows the list's order context). */
  function canDropTaskNearTask(sourceTask: TaskRecord | undefined, targetTaskId: string, context: TaskOrderContext) {
    if (!workspaceReady || !sourceTask || !targetTaskId || sourceTask.id === targetTaskId) return false
    return taskMatchesOrderContext(sourceTask, context)
  }

  function taskDropPosition(event: DragEvent<HTMLElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const height = bounds.height || event.currentTarget.offsetHeight || 100
    const top = bounds.height ? bounds.top : 0
    const clientY = Number.isFinite(event.clientY) ? event.clientY : top
    return clientY < top + height / 2 ? 'before' : 'after'
  }

  function dragTaskNearTask(event: DragEvent<HTMLElement>, targetTaskId: string, context: TaskOrderContext) {
    const sourceTaskId = taskIdFromDragEvent(event)
    resolveDraggedObject('task', sourceTaskId)
    if (!canDropTaskNearTask(draggedObject<TaskRecord>('task', sourceTaskId), targetTaskId, context)) {
      event.dataTransfer.dropEffect = 'none'
      if (taskOrderDropTarget?.taskId === targetTaskId) setTaskOrderDropTarget(null)
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const position = taskDropPosition(event)
    if (!taskOrderDropTarget || taskOrderDropTarget.taskId !== targetTaskId || taskOrderDropTarget.position !== position || !sameTaskOrderContext(taskOrderDropTarget.context, context)) {
      setTaskOrderDropTarget({ context, taskId: targetTaskId, position })
    }
  }

  function leaveTaskOrderDropTarget(event: DragEvent<HTMLElement>, targetTaskId: string) {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && event.currentTarget.contains(nextTarget)) return
    if (taskOrderDropTarget?.taskId === targetTaskId) setTaskOrderDropTarget(null)
  }

  async function reorderTaskFromDrop(sourceTaskId: string, targetTaskId: string, context: TaskOrderContext, position: 'before' | 'after') {
    const sourceTask = await dropSource<TaskRecord>('task', sourceTaskId)
    forgetDraggedObjects()
    if (!sourceTask || !canDropTaskNearTask(sourceTask, targetTaskId, context)) return
    const ordered = (await tasksForOrderContext(context)).filter((task) => task.id !== sourceTaskId)
    const targetIndex = ordered.findIndex((task) => task.id === targetTaskId)
    if (targetIndex < 0) return
    ordered.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, sourceTask)
    await persistReorder('task', ordered)
  }

  function dropTaskNearTask(event: DragEvent<HTMLElement>, targetTaskId: string, context: TaskOrderContext) {
    event.preventDefault()
    event.stopPropagation()
    const sourceTaskId = taskIdFromDragEvent(event)
    const position = taskDropPosition(event)
    setDraggedTaskId('')
    setTaskDropTargetId('')
    setTaskOrderDropTarget(null)
    void reorderTaskFromDrop(sourceTaskId, targetTaskId, context, position)
  }

  /** `sourceProject`: read from its file; the target is a project row. `resolution`: as for tasks. */
  function projectTargetAllowsDrop(sourceProject: ProjectRecord | undefined, target: { id: string; system?: boolean } | null | undefined, resolution: ObjectReferenceResolution) {
    if (!workspaceReady || !sourceProject || !target?.id || sourceProject.id === target.id) return false
    if (projectDropTargetReason(target)) return false
    if (sourceProject.parentProjectId === target.id || !canReparentProject(sourceProject)) return false
    return !parentAssignmentBlocked(resolution.parentCheck('project', sourceProject.id, target.id))
  }

  function canDropProjectOnProject(sourceProject: ProjectRecord | undefined, targetProjectId: string, resolution: ObjectReferenceResolution = references) {
    return projectTargetAllowsDrop(sourceProject, draggedObject<ProjectRecord>('project', targetProjectId), resolution)
  }

  function beginProjectRowDrag(event: DragEvent<HTMLElement>, projectId: string, title: string) {
    clearOpenPanelMenuTimer()
    // The Inbox never moves; a system flag on the file refuses the drop once it is read.
    if (!canReparentProject({ id: projectId })) return
    playHaptic('light')
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('application/x-poutine-project', projectId)
    event.dataTransfer.setData('text/plain', projectId)
    setObjectReferenceDragData(event.dataTransfer, { id: projectId, kind: 'project', title })
    setDraggedProjectId(projectId)
    resolveDraggedObject('project', projectId)
    offerObjectFileDrag('project', projectId)
  }

  function projectIdFromDragEvent(event: DragEvent<HTMLElement>) {
    return event.dataTransfer.getData('application/x-poutine-project') || draggedProjectId
  }

  function dragProjectOverProject(event: DragEvent<HTMLElement>, targetProjectId: string) {
    const sourceProjectId = projectIdFromDragEvent(event)
    resolveDraggedObject('project', sourceProjectId)
    resolveDraggedObject('project', targetProjectId)
    if (!canDropProjectOnProject(draggedObject<ProjectRecord>('project', sourceProjectId), targetProjectId)) {
      event.dataTransfer.dropEffect = 'none'
      if (projectDropTargetId === targetProjectId) setProjectDropTargetId('')
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (projectDropTargetId !== targetProjectId) setProjectDropTargetId(targetProjectId)
  }

  function leaveProjectDropTarget(event: DragEvent<HTMLElement>, targetProjectId: string) {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && event.currentTarget.contains(nextTarget)) return
    if (projectDropTargetId === targetProjectId) setProjectDropTargetId('')
  }

  async function reparentProjectFromDrop(sourceProjectId: string, targetProjectId: string) {
    const sourceProject = await dropSource<ProjectRecord>('project', sourceProjectId)
    const targetProject = await dropSource<ProjectRecord>('project', targetProjectId)
    forgetDraggedObjects()
    // The cycle check a write relies on is answered through the client, never a render answer.
    if (!sourceProject || !targetProject || !(await resolveReferences(readModel, (resolution) => projectTargetAllowsDrop(sourceProject, targetProject, resolution)))) return
    const updatedProject: ProjectRecord = {
      ...sourceProject,
      parentProjectId: targetProjectId,
      updatedAt: nowDate().toISOString(),
    }
    const updates: SaveManyRequest['mutations'] = [saveManySaveMutation('project', updatedProject, sourceProject)]
    // An open panel's Parent draft holds the parent's id (KIND-3), never its name.
    const sourceProjectDraftKey = sourceProject.id
    const hasDraft = Boolean(objectFieldDrafts[sourceProjectDraftKey])
    if (hasDraft) patchDraft(sourceProjectDraftKey, 'parentProjectId', targetProjectId)
    await persistOptimisticUpdates(updates).catch((error: unknown) => {
      if (hasDraft) patchDraft(sourceProjectDraftKey, 'parentProjectId', sourceProject.parentProjectId ?? '')
      tellDropNotSaved(error)
    })
  }

  function dropProjectOnProject(event: DragEvent<HTMLElement>, targetProjectId: string) {
    event.preventDefault()
    event.stopPropagation()
    const sourceProjectId = projectIdFromDragEvent(event)
    setDraggedProjectId('')
    setProjectDropTargetId('')
    void reparentProjectFromDrop(sourceProjectId, targetProjectId)
  }

  /** `sourceNote`: read from its file; the target is a row of the task's notes (the dock gives it `taskId`). */
  function canDropNoteNearNote(sourceNote: NoteRecord | undefined, targetNoteId: string, taskId: string) {
    if (!workspaceReady || !sourceNote || !targetNoteId || !taskId || sourceNote.id === targetNoteId) return false
    return sourceNote.taskId === taskId
  }

  function beginNoteRowDrag(event: DragEvent<HTMLElement>, noteId: string, title: string) {
    clearOpenPanelMenuTimer()
    if (!noteId) return
    playHaptic('light')
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('application/x-poutine-note', noteId)
    event.dataTransfer.setData('text/plain', noteId)
    setObjectReferenceDragData(event.dataTransfer, { id: noteId, kind: 'note', title })
    setDraggedNoteId(noteId)
    resolveDraggedObject('note', noteId)
    offerObjectFileDrag('note', noteId)
  }

  function noteIdFromDragEvent(event: DragEvent<HTMLElement>) {
    return event.dataTransfer.getData('application/x-poutine-note') || draggedNoteId
  }

  function beginObjectReferenceDrag(event: DragEvent<HTMLElement>, payload: { id: string; kind: ObjectReferenceLinkKind; title: string }) {
    clearOpenPanelMenuTimer()
    playHaptic('light')
    event.dataTransfer.effectAllowed = 'copy'
    setObjectReferenceDragData(event.dataTransfer, payload)
    offerObjectFileDrag(payload.kind, payload.id)
  }

  function noteDropPosition(event: DragEvent<HTMLElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after'
  }

  function dragNoteOverNote(event: DragEvent<HTMLElement>, targetNoteId: string, taskId: string) {
    const sourceNoteId = noteIdFromDragEvent(event)
    resolveDraggedObject('note', sourceNoteId)
    if (!canDropNoteNearNote(draggedObject<NoteRecord>('note', sourceNoteId), targetNoteId, taskId)) {
      event.dataTransfer.dropEffect = 'none'
      if (noteDropTarget?.noteId === targetNoteId) setNoteDropTarget(null)
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const position = noteDropPosition(event)
    if (noteDropTarget?.noteId !== targetNoteId || noteDropTarget.position !== position) {
      setNoteDropTarget({ taskId, noteId: targetNoteId, position })
    }
  }

  function leaveNoteDropTarget(event: DragEvent<HTMLElement>, targetNoteId: string) {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && event.currentTarget.contains(nextTarget)) return
    if (noteDropTarget?.noteId === targetNoteId) setNoteDropTarget(null)
  }

  async function reorderTaskNoteFromDrop(sourceNoteId: string, targetNoteId: string, taskId: string, position: 'before' | 'after') {
    const sourceNote = await dropSource<NoteRecord>('note', sourceNoteId)
    forgetDraggedObjects()
    if (!sourceNote || !canDropNoteNearNote(sourceNote, targetNoteId, taskId)) return
    const ordered = (await notesForTaskInSequence(taskId)).filter((note) => note.id !== sourceNoteId)
    const targetIndex = ordered.findIndex((note) => note.id === targetNoteId)
    if (targetIndex < 0) return
    ordered.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, sourceNote)
    await persistReorder('note', ordered)
  }

  function dropNoteNearNote(event: DragEvent<HTMLElement>, targetNoteId: string, taskId: string) {
    event.preventDefault()
    event.stopPropagation()
    const sourceNoteId = noteIdFromDragEvent(event)
    const position = noteDropPosition(event)
    setDraggedNoteId('')
    setNoteDropTarget(null)
    void reorderTaskNoteFromDrop(sourceNoteId, targetNoteId, taskId, position)
  }

  function resetDragState() {
    forgetDraggedObjects()
    setDraggedTaskId('')
    setTaskDropTargetId('')
    setTaskOrderDropTarget(null)
    setDraggedProjectId('')
    setProjectDropTargetId('')
    setDraggedNoteId('')
    setNoteDropTarget(null)
  }

  return {
    draggedTaskId, taskDropTargetId, draggedProjectId, projectDropTargetId, draggedNoteId, noteDropTarget, taskOrderDropTarget,
    beginTaskRowDrag, dragTaskOverTask, leaveTaskDropTarget, dropTaskOnTask,
    dragTaskNearTask, leaveTaskOrderDropTarget, dropTaskNearTask,
    beginProjectRowDrag, dragProjectOverProject, leaveProjectDropTarget, dropProjectOnProject,
    beginNoteRowDrag, beginObjectReferenceDrag, dragNoteOverNote, leaveNoteDropTarget, dropNoteNearNote,
    resetDragState, moveTaskWithKeyboard, moveNoteWithKeyboard,
  }
}
