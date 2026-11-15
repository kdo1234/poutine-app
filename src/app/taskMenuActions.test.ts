import { describe, expect, it, vi } from 'vitest'
import { createTask } from '../domain/markdown'
import type { WorkspaceObject } from '../domain/types'
import { createObjectRepository } from '../services/objectRepository'
import { okObjectMutationReport } from '../test/objectMutationReportFixtures'
import { createTestVault } from '../test/testVaultFactory'
import type { SaveObjectRequest } from './objectMutationCoordinator'
import { makeTaskMenuActions } from './taskMenuActions'

function setup(objects: Array<{ kind: 'task'; object: WorkspaceObject }>, loaded: WorkspaceObject[] = [], persisted = true) {
  const vault = createTestVault({ objects })
  vault.installElectronApi()
  const repository = createObjectRepository(vault.root)
  const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okObjectMutationReport())
  const reportError = vi.fn()
  const publishUnsavedTask = vi.fn()
  const patchDraft = vi.fn()
  const actions = makeTaskMenuActions({
    workspaceReady: true,
    currentUserId: 'person_me',
    getObjectResult: repository.getObjectResult,
    loadedObjectsByKind: { task: loaded },
    isPersisted: () => persisted,
    optimisticUpdate: { saveObjectMutation },
    publishUnsavedTask,
    patchDraft,
    reportError,
  })
  return { actions, saveObjectMutation, reportError, publishUnsavedTask, patchDraft }
}

describe('task menu actions (STORE-4, READ-3)', () => {
  it('marks a task that is not loaded done and urgent from its file', async () => {
    const task = createTask('Unloaded', { id: 'task_unloaded', projectId: 'project_kept' })
    const { actions, saveObjectMutation, reportError } = setup([{ kind: 'task', object: task }])

    await actions.markTaskDone(task.id)
    await actions.markTaskUrgent(task.id)

    expect(reportError).not.toHaveBeenCalled()
    expect(saveObjectMutation.mock.calls.map((call) => call[0].object)).toEqual([
      expect.objectContaining({ id: task.id, status: 'done', projectId: 'project_kept' }),
      expect.objectContaining({ id: task.id, urgent: true, projectId: 'project_kept' }),
    ])
  })

  it('reports a task whose file cannot be loaded', async () => {
    const { actions, saveObjectMutation, reportError } = setup([])
    await actions.markTaskDone('task_gone')
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(reportError).toHaveBeenCalledWith('task/task_gone.toml', expect.stringMatching(/Unable to load task task_gone/))
  })

  it('updates an unsaved task in memory only', async () => {
    const draft = createTask('Draft', { id: 'task_draft' })
    const { actions, saveObjectMutation, publishUnsavedTask, patchDraft } = setup([], [draft], false)
    await actions.markTaskUrgent(draft.id)
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(publishUnsavedTask).toHaveBeenCalledWith(expect.objectContaining({ id: draft.id, urgent: true }))
    expect(patchDraft).toHaveBeenCalledWith(draft.id, 'urgent', true)
  })
})
