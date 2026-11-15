import type { RecordForPanel } from './objectStateHelperDeps'
import type { MenuActionBinding } from '../menu/menuActionRegistryModel'
import type { WorkspacePanel } from './types'
import type { ActionRegistry } from './actions/actionRegistry'
import { objectActionTarget, runObjectAction } from './actions/objectActions'

export interface TaskTabContextActionDeps {
  workspaceReady: boolean
  recordForPanel: RecordForPanel
  vaultId: string
}

/**
 * The task tab's "Done" menu action (registry id `done`, APP-1: out of the app shell). Task-owned:
 * the task descriptor declares this module under `[handWritten] modules`. Null when it does not apply.
 */
export function taskDoneMenuAction(panel: WorkspacePanel | undefined, deps: TaskTabContextActionDeps, actions: ActionRegistry): MenuActionBinding | null {
  if (panel?.type !== 'task') return null
  const task = deps.recordForPanel('task', panel.taskId)
  if (!task || task.status === 'done') return null
  return {
    disabledReason: deps.workspaceReady ? undefined : 'The vault is still opening.',
    run: () => void runObjectAction(actions, 'object.task-done', objectActionTarget('task', panel.taskId, deps.vaultId)),
  }
}
