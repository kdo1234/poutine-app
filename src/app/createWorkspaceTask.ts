import type { Dispatch, SetStateAction } from 'react'
import type { ObjectKind, TaskRecord } from '../domain/types'
import type { OpenFocusOptions, WorkspaceOpenMode, WorkspacePanel, WorkspaceSection } from './types'
import type { TaskOrderContext } from './useObjectDragAndDrop'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, throwIfMutationFailed } from './objectMutationCoordinator'

export interface CreateWorkspaceTaskDeps {
  /** The window's mounted vault — created tasks open scoped to it (Phase 8 D2). */
  sessionVaultId: string
  nextTaskSequenceForContext: (context: TaskOrderContext, excludedTaskId?: string) => number | Promise<number>
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  setActiveWorkspaceSection: Dispatch<SetStateAction<WorkspaceSection>>
  openObjectPanel: (panel: Exclude<WorkspacePanel, { type: 'list' }>, mode?: WorkspaceOpenMode, navigation?: 'push' | 'history', focusOptions?: OpenFocusOptions) => void
  setWorkspacePanels: Dispatch<SetStateAction<WorkspacePanel[]>>
  /** After the save. The shell shows Created · Open · Undo (and says when the list it was typed into won't show it). */
  onCreated?: (task: TaskRecord, options: { notShownHere?: boolean }) => void
}

export function makeCreateWorkspaceTask(deps: CreateWorkspaceTaskDeps) {
  return async function createWorkspaceTask(task: TaskRecord, options: { focus?: boolean; notShownHere?: boolean } & OpenFocusOptions = {}) {
    const sequenceContext = task.parentTaskId
      ? { kind: 'parentTask' as const, id: task.parentTaskId }
      : task.projectId
        ? { kind: 'project' as const, id: task.projectId }
        : null
    const record = {
      ...task,
      sequence: task.sequence ?? (sequenceContext ? await deps.nextTaskSequenceForContext(sequenceContext, task.id) : 0),
    }
    const report = await deps.saveObjectMutation(saveObjectRequest('task', record, undefined, 'orchestrator'))
    throwIfMutationFailed(report)
    const focus = options.focus ?? true
    deps.setSelectedObjectId('task', task.id)
    // A background create stays where the user is (B12). It does not open Tasks.
    if (focus) {
      deps.setActiveWorkspaceSection('tasks')
      deps.openObjectPanel({ id: `task:${task.id}`, vaultId: deps.sessionVaultId, type: 'task', taskId: task.id }, undefined, 'push', { moveFocus: options.moveFocus })
      deps.setWorkspacePanels((current) => {
        const panels: WorkspacePanel[] = []
        if (!current.some((panel) => panel.id === 'list:tasks')) panels.push({ id: 'list:tasks', vaultId: deps.sessionVaultId, type: 'list', section: 'tasks' })
        if (!current.some((panel) => panel.id === `task:${task.id}`)) panels.push({ id: `task:${task.id}`, vaultId: deps.sessionVaultId, type: 'task', taskId: task.id })
        return panels.length ? [...current, ...panels] : current
      })
    }
    deps.onCreated?.(record, { notShownHere: options.notShownHere })
  }
}
