import { vaultPathForObject } from '../domain/objectSchemas'
import type { TaskRecord } from '../domain/types'
import { loadObjectForWrite, type ObjectWriteLoadSource } from './objectWriteLoad'
import { persistOptimisticObjectUpdate, type OptimisticObjectUpdateDeps } from './optimisticObjectUpdateActions'
import { playHaptic } from '../platform/haptics'
import { taskStatusDraftPatch } from './appHelpers'
import { errorMessageOr } from '../domain/errors.ts'
import { nowDate } from '../domain/dateKeys'

/**
 * Task field changes from menus (the tab menu's Done, the object context
 * menu's Done and Urgent). The task is loaded from its vault file before the
 * write (READ-3), so a task outside any loaded or capped list is still
 * changed, and one that can't be loaded is reported, never skipped silently
 * (STORE-4). An unsaved task only updates its loaded object and drafts.
 */

type TaskMenuFieldPatch = Partial<Pick<TaskRecord, 'status' | 'completedAt' | 'assignees' | 'urgent'>>

export type TaskMenuActionDeps = ObjectWriteLoadSource & {
  workspaceReady: boolean
  currentUserId: string
  /** The optimistic save (drafts patched first, restored on failure). */
  optimisticUpdate: OptimisticObjectUpdateDeps
  /** An unsaved task's change: republish its loaded object. */
  publishUnsavedTask: (task: TaskRecord) => void
  patchDraft: (objectKey: string, field: string, value: unknown) => void
  reportError: (path: string, message: string) => void
}

export type TaskMenuActions = {
  setTaskFields: (id: string, patch: (task: TaskRecord) => TaskMenuFieldPatch) => Promise<void>
  markTaskDone: (id: string) => Promise<void>
  markTaskUrgent: (id: string) => Promise<void>
}

export function makeTaskMenuActions(deps: TaskMenuActionDeps): TaskMenuActions {
  async function setTaskFields(id: string, patchFor: (task: TaskRecord) => TaskMenuFieldPatch) {
    if (!deps.workspaceReady) return
    const path = vaultPathForObject('task', id)
    const loaded = await loadObjectForWrite(deps, 'task', id)
    if (loaded.status === 'error') {
      deps.reportError(path, loaded.message)
      return
    }
    const task = loaded.object as TaskRecord
    const patch = patchFor(task)
    const updated: TaskRecord = { ...task, ...patch, updatedAt: loaded.saved ? nowDate().toISOString() : task.updatedAt }
    if (!loaded.saved) {
      deps.publishUnsavedTask(updated)
      for (const [field, value] of Object.entries(patch)) deps.patchDraft(task.id, field, value)
      return
    }
    try {
      await persistOptimisticObjectUpdate(deps.optimisticUpdate, { kind: 'task', previous: task, updated, errorPath: path, draftPatch: { ...patch } })
    } catch (error) {
      deps.reportError(path, errorMessageOr(error, 'Unable to save task.'))
    }
  }

  return {
    setTaskFields,
    markTaskDone: (id) => {
      playHaptic('success')
      return setTaskFields(id, (task) => taskStatusDraftPatch('done', undefined, task, deps.currentUserId))
    },
    markTaskUrgent: (id) => setTaskFields(id, () => ({ urgent: true })),
  }
}
