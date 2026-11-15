import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  applyTaskNamesToNoteCheckboxes,
  applyTaskStatusesToNoteCheckboxes,
  linkNoteCheckboxToTask,
  noteCheckboxItemAt,
  noteCheckboxSubItems,
  parseNoteCheckboxItems,
  relocateNoteCheckbox,
  taskStatusForCheckboxState,
} from '../domain/noteCheckboxTasks'
import { linkedTaskLineView, type LinkedTaskLineView } from '../domain/noteTaskRow'
import type { TaskRecord, TaskStatus } from '../domain/types'
import { taskStatusDraftPatch } from './appHelpers'
import { claimNoteCheckboxProjection, type BodyWriteIntent } from './noteCheckboxProjection'
import { saveObjectRequest, throwIfMutationFailed } from './objectMutationCoordinator'
import { objectMissingFromReadModel, objectRecordForIdFromReadModel } from './readModelListRows'
import { useDeleteObjectNow } from './actions/useDeleteObjectNow'
import { useRecordActions } from './contexts/RecordActionsContextHooks'
import { useReferences } from './contexts/ReferencesContextHooks'
import { useVaultRecords } from './contexts/VaultRecordsHooks'
import { useVaultSettings } from './contexts/VaultSettingsContextHooks'
import { useReadModelView } from './readModel/hooks'
import { errorMessage } from '../domain/errors.ts'
import { nowDate } from '../domain/dateKeys'

type NoteCheckboxPromoteRequest = { checkboxIndex: number; markdown: string; withSubItems?: boolean }
type NoteCheckboxPromoteRewrite = (markdown: string) => string

export type NoteCheckboxTaskMirror = {
  /**
   * Linked tasks of the body that no longer exist (the read model answered: no such task).
   * Their lines show a Missing state and can be promoted again (TIN5).
   */
  missingTaskIds: ReadonlySet<string>
  /** Live status, name, due date and assignee for each linked task line (TIN7). */
  linkedTaskLines: ReadonlyMap<string, LinkedTaskLineView>
  /** The row's name was edited: the task is renamed. The link text cache follows the task. */
  renameLinkedTask: (taskId: string, name: string) => Promise<void>
  /** The row's status box was clicked: the task's status flips, and the checkbox follows. */
  toggleLinkedTask: (taskId: string) => Promise<void>
  /**
   * Create a task from an unlinked checkbox item of `markdown` (the editor's
   * flushed body). Resolves to a rewrite the editor applies to its own latest
   * markdown to insert the task link, or null when nothing was created.
   */
  promoteCheckboxToTask: (request: NoteCheckboxPromoteRequest) => Promise<NoteCheckboxPromoteRewrite | null>
  /** Undo of a successful promote: delete the task the link created (TIN9). */
  undoPromotedTask: (taskId: string) => void
}

/**
 * Wires markdown checkbox ↔ task mirroring (src/domain/noteCheckboxTasks.ts)
 * into a note panel. Task objects are the source of truth:
 * - task → note: while the note is open, a linked task whose status changes
 *   has its checkbox re-projected (id-keyed task map with a SQLite read-model
 *   row fallback through the panel's tracked read-model view: a row that has not
 *   arrived yet is no status, and its arrival re-runs the projection; read-only,
 *   no vault scans). Opening a note never rewrites it.
 * - note → task is not done here: a tick reaches its task when the note's body is
 *   indexed, wherever it was made (TIN1, `reconcileNoteCheckboxTicks` in
 *   noteCheckboxProjection.ts). Promote creates each task through the checklist
 *   owner and applies one rewrite for the parent and its sub-items (one editor
 *   undo; TIN9's unlink rules are not here). When the line changed before it
 *   could be linked, the new task is removed at once (J3-1b).
 */
export function useNoteCheckboxTaskMirror(options: {
  noteId: string
  body: string
  projectId?: string
  /** Gate projection/patching until the note body is actually loaded and editable. */
  enabled: boolean
  /** `intent` 'mechanical': a projection from the linked task (status, renamed link text), not a user edit. */
  onBodyChange: (nextBody: string, intent?: BodyWriteIntent) => void
  /** Surfaces mirror failures (task load/save) to the user. */
  onError?: (message: string) => void
}): NoteCheckboxTaskMirror {
  const { noteId, body, projectId, enabled, onBodyChange, onError } = options
  const { byId: { task: taskById } } = useVaultRecords()
  const { personNamesForIds } = useReferences()
  const { saveObjectMutation, removeJustCreated, taskCreateFromChecklist } = useRecordActions()
  const deleteObjectWithoutConfirm = useDeleteObjectNow()
  const { vaultSettings, workspaceReady, vaultPath } = useVaultSettings()
  const readModel = useReadModelView()

  const bodyRef = useRef(body)
  const taskByIdRef = useRef(taskById)
  const readModelRef = useRef(readModel)
  const onBodyChangeRef = useRef(onBodyChange)
  const onErrorRef = useRef(onError)

  // Keep latest values available to the projection effect without re-running it.
  useEffect(() => {
    bodyRef.current = body
    taskByIdRef.current = taskById
    readModelRef.current = readModel
    onBodyChangeRef.current = onBodyChange
    onErrorRef.current = onError
  })

  // While this panel has the note open it owns task → note projection; the
  // background projection for closed notes (noteCheckboxProjection.ts) skips it, and a
  // rewrite of the note (Make plain checkbox) is applied to this editor's body.
  useEffect(() => claimNoteCheckboxProjection(vaultPath, noteId, (rewrite, intent) => {
    const next = rewrite(bodyRef.current)
    if (next === bodyRef.current) return
    bodyRef.current = next
    onBodyChangeRef.current(next, intent)
  }), [noteId, vaultPath])

  const resolveTask = useCallback((taskId: string): TaskRecord | undefined => {
    return taskByIdRef.current.get(taskId)
      ?? objectRecordForIdFromReadModel(readModelRef.current, { kind: 'task', id: taskId })
      ?? undefined
  }, [])

  const statusForTaskId = useCallback((taskId: string) => resolveTask(taskId)?.status, [resolveTask])

  const reportError = useCallback((message: string) => {
    onErrorRef.current?.(message)
  }, [])

  // Projection direction (task → note). Opening a note never rewrites it:
  // the first status seen for each linked task is only recorded. When a
  // linked task's status then changes while the note is open (task panel,
  // sync, AI), that checkbox is re-projected from the task, which wins.
  const observedStatusesRef = useRef<{ noteId: string; statuses: Map<string, TaskStatus> }>({ noteId: '', statuses: new Map() })
  useEffect(() => {
    if (!workspaceReady || !enabled) return
    if (observedStatusesRef.current.noteId !== noteId) observedStatusesRef.current = { noteId, statuses: new Map() }
    const observed = observedStatusesRef.current.statuses
    const changed = new Map<string, TaskStatus>()
    for (const item of parseNoteCheckboxItems(bodyRef.current)) {
      if (!item.taskId) continue
      const status = statusForTaskId(item.taskId)
      if (status === undefined) continue
      const before = observed.get(item.taskId)
      observed.set(item.taskId, status)
      if (before !== undefined && before !== status) changed.set(item.taskId, status)
    }
    if (changed.size === 0) return
    const result = applyTaskStatusesToNoteCheckboxes(bodyRef.current, (taskId) => changed.get(taskId))
    if (!result.changed) return
    bodyRef.current = result.body
    onBodyChangeRef.current(result.body, 'mechanical')
  }, [body, enabled, noteId, readModel, statusForTaskId, taskById, workspaceReady])

  const missingTaskIds = useMemo(() => {
    const missing = new Set<string>()
    for (const item of parseNoteCheckboxItems(body)) {
      if (item.taskId && !taskById.has(item.taskId) && objectMissingFromReadModel(readModel, { kind: 'task', id: item.taskId })) missing.add(item.taskId)
    }
    return missing
  }, [body, readModel, taskById])
  // Declared before the effects that read it, so they see this render's set.
  const missingTaskIdsRef = useRef(missingTaskIds)
  useEffect(() => {
    missingTaskIdsRef.current = missingTaskIds
  })

  const linkedTaskLines = useMemo(() => {
    const lines = new Map<string, LinkedTaskLineView>()
    for (const item of parseNoteCheckboxItems(body)) {
      if (!item.taskId || lines.has(item.taskId)) continue
      const missing = missingTaskIds.has(item.taskId)
      const task = missing ? undefined : taskById.get(item.taskId) ?? objectRecordForIdFromReadModel(readModel, { kind: 'task', id: item.taskId }) ?? undefined
      lines.set(item.taskId, linkedTaskLineView({
        taskId: item.taskId,
        exists: Boolean(task) && !missing,
        name: task?.name,
        status: task?.status,
        dueDate: task?.dueDate,
        assigneeIds: task?.assignees ?? [],
        assigneeNames: personNamesForIds(task?.assignees ?? []),
      }))
    }
    return lines
  }, [body, missingTaskIds, personNamesForIds, readModel, taskById])

  // Name cache while the note is open: the first name seen is only recorded.
  // A later rename of the task rewrites the link text. Opening a note with a
  // stale cache does not write; the row shows the live name until the task changes.
  const observedNamesRef = useRef<{ noteId: string; names: Map<string, string> }>({ noteId: '', names: new Map() })
  useEffect(() => {
    if (!workspaceReady || !enabled) return
    if (observedNamesRef.current.noteId !== noteId) observedNamesRef.current = { noteId, names: new Map() }
    const observed = observedNamesRef.current.names
    const changed = new Map<string, string>()
    for (const item of parseNoteCheckboxItems(bodyRef.current)) {
      if (!item.taskId || missingTaskIdsRef.current.has(item.taskId)) continue
      const name = resolveTask(item.taskId)?.name
      if (name === undefined) continue
      const before = observed.get(item.taskId)
      observed.set(item.taskId, name)
      if (before !== undefined && before !== name) changed.set(item.taskId, name)
    }
    if (changed.size === 0) return
    const result = applyTaskNamesToNoteCheckboxes(bodyRef.current, (taskId) => changed.get(taskId))
    if (!result.changed) return
    bodyRef.current = result.body
    onBodyChangeRef.current(result.body, 'mechanical')
  }, [body, enabled, noteId, readModel, resolveTask, taskById, workspaceReady])

  const renameLinkedTask = useCallback(async (taskId: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const task = resolveTask(taskId)
    if (!task || task.name === trimmed) return
    try {
      const next: TaskRecord = { ...task, name: trimmed, updatedAt: nowDate().toISOString() }
      const report = await saveObjectMutation({ ...saveObjectRequest('task', next, task, 'orchestrator') })
      throwIfMutationFailed(report, 'the task could not be renamed')
    } catch (error) {
      reportError(`Unable to rename "${task.name}": ${errorMessage(error)}`)
    }
  }, [reportError, resolveTask, saveObjectMutation])

  const toggleLinkedTask = useCallback(async (taskId: string) => {
    const task = resolveTask(taskId)
    if (!task) return
    const checked = task.status !== 'done'
    const nextStatus = taskStatusForCheckboxState(checked, task.status, task.statusBeforeCheck)
    if (!nextStatus) return
    const patch = taskStatusDraftPatch(nextStatus, undefined, task, vaultSettings.currentUserId ?? '')
    try {
      const next: TaskRecord = {
        ...task,
        status: patch.status,
        completedAt: patch.completedAt || undefined,
        assignees: patch.assignees ? [...patch.assignees] : task.assignees,
        statusBeforeCheck: checked && task.status !== 'done' ? task.status : undefined,
        updatedAt: nowDate().toISOString(),
      }
      const report = await saveObjectMutation({ ...saveObjectRequest('task', next, task, 'orchestrator') })
      throwIfMutationFailed(report, 'the task could not be updated')
    } catch (error) {
      reportError(`Unable to update "${task.name}": ${errorMessage(error)}`)
    }
  }, [reportError, resolveTask, saveObjectMutation, vaultSettings.currentUserId])
  // In-flight guard: a second Promote of the same item while its task save is
  // pending would create a duplicate (orphan) task.
  const pendingPromotesRef = useRef(new Set<string>())

  const promoteCheckboxToTask = useCallback(async ({ checkboxIndex, markdown, withSubItems = false }: NoteCheckboxPromoteRequest): Promise<NoteCheckboxPromoteRewrite | null> => {
    if (!workspaceReady || !enabled) return null
    const item = noteCheckboxItemAt(markdown, checkboxIndex)
    // A dead link (its task was deleted) is promoted again: the new task replaces it.
    const replacing = item?.taskId && missingTaskIdsRef.current.has(item.taskId) ? item.taskId : undefined
    if (!item || (item.taskId && !replacing) || !item.label.trim()) return null
    const pendingKey = `${noteId}\u0000${item.lineIndex}\u0000${item.text}`
    if (pendingPromotesRef.current.has(pendingKey)) return null
    pendingPromotesRef.current.add(pendingKey)
    const children = withSubItems
      ? noteCheckboxSubItems(markdown, checkboxIndex).filter((child) => !child.taskId && child.label.trim())
      : []
    const created: { task: TaskRecord; linkText: string }[] = []
    const taskProjectId = projectId || undefined
    try {
      const parent = await taskCreateFromChecklist({
        text: item.text,
        label: item.label.trim(),
        checked: item.checked,
        deadLink: Boolean(replacing),
        projectId: taskProjectId,
      })
      created.push(parent)
      for (const child of children) {
        const subtask = await taskCreateFromChecklist({
          text: child.text,
          label: child.label.trim(),
          checked: child.checked,
          projectId: taskProjectId,
          parentTaskId: parent.task.id,
        })
        created.push(subtask)
      }
      // One rewrite links the parent and every sub-item, so the editor records one undo step.
      return (currentMarkdown) => {
        const parentTarget = relocateNoteCheckbox(currentMarkdown, item)
        if (!parentTarget) {
          // J3-1b: never leave the new tasks behind unlinked (orphans): remove them again.
          void removeJustCreated('task', created.map((item) => item.task.id))
          const shown = parent.task.name || item.label.trim()
          reportError(`Unable to promote "${shown}": its checklist item changed before it could be linked, so the new task was removed.`)
          return currentMarkdown
        }
        let next = linkNoteCheckboxToTask(currentMarkdown, parentTarget.lineIndex, { id: parent.task.id, name: parent.task.name }, { replacing, text: parent.linkText }).body
        for (let index = 0; index < children.length; index += 1) {
          const child = children[index]
          const subtask = created[index + 1]
          if (!child || !subtask) continue
          const target = relocateNoteCheckbox(next, child)
          if (!target) continue
          next = linkNoteCheckboxToTask(next, target.lineIndex, { id: subtask.task.id, name: subtask.task.name }, { text: subtask.linkText }).body
        }
        return next
      }
    } catch (error) {
      void removeJustCreated('task', created.map((item) => item.task.id))
      reportError(`Unable to promote "${item.label.trim()}" to a task: ${errorMessage(error)}`)
      return null
    } finally {
      pendingPromotesRef.current.delete(pendingKey)
    }
  }, [enabled, noteId, projectId, removeJustCreated, reportError, taskCreateFromChecklist, workspaceReady])

  const undoPromotedTask = useCallback((taskId: string) => {
    void deleteObjectWithoutConfirm('task', taskId)
  }, [deleteObjectWithoutConfirm])

  return { missingTaskIds, linkedTaskLines, renameLinkedTask, toggleLinkedTask, promoteCheckboxToTask, undoPromotedTask }
}
