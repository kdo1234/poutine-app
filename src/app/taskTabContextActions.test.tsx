import { describe, expect, it } from 'vitest'
import { objectActionSpies } from '../test/objectActions.testkit'
import { taskDoneMenuAction } from './taskTabContextActions'
import type { WorkspacePanel } from './types'

const panel = { id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' } as WorkspacePanel

describe('taskDoneMenuAction', () => {
  it('offers Done for an open task and marks it done', () => {
    const { navActions, markTaskDone } = objectActionSpies()
    const action = taskDoneMenuAction(panel, { workspaceReady: true, recordForPanel: () => ({ id: 'task_1', status: 'open' }) as never, vaultId: 'vault_test' }, navActions)
    expect(action?.disabledReason).toBeUndefined()
    action!.run()
    expect(markTaskDone).toHaveBeenCalledWith('task_1')
  })

  it('offers nothing for a done task or another panel', () => {
    const { navActions } = objectActionSpies()
    const deps = { workspaceReady: true, recordForPanel: () => ({ id: 'task_1', status: 'done' }) as never, vaultId: 'vault_test' }
    expect(taskDoneMenuAction(panel, deps, navActions)).toBeNull()
    expect(taskDoneMenuAction({ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' } as WorkspacePanel, deps, navActions)).toBeNull()
  })
})
