import { describe, expect, it, vi } from 'vitest'
import { createNote, createTask } from '../domain/markdown'
import type { WorkspaceObject } from '../domain/types'
import { createObjectRepository } from '../services/objectRepository'
import { okObjectMutationReport } from '../test/objectMutationReportFixtures'
import { createTestVault } from '../test/testVaultFactory'
import { linkedObjectTextField, updateLinkedObjectText } from './chatLinkedObjectActions'
import type { SaveObjectRequest } from './objectMutationCoordinator'
import { at } from '../test/at';

function setup(objects: Array<{ kind: 'task' | 'note'; object: WorkspaceObject }>) {
  const vault = createTestVault({ objects })
  vault.installElectronApi()
  const repository = createObjectRepository(vault.root)
  const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okObjectMutationReport())
  const deps = {
    workspaceReady: true,
    getObjectResult: repository.getObjectResult,
    // Nothing is loaded: the task is outside every loaded or capped list.
    loadedObjectsByKind: {},
    isPersisted: () => true,
    optimisticUpdate: { saveObjectMutation },
  }
  return { deps, saveObjectMutation }
}

describe('chat linked-object inline edits (STORE-4, READ-3, KIND-2)', () => {
  it('edits the schema display field of a task that is not loaded, from its file', async () => {
    const task = createTask('Original name', { id: 'task_unloaded', projectId: 'project_kept' })
    const { deps, saveObjectMutation } = setup([{ kind: 'task', object: task }])

    await updateLinkedObjectText(deps, { kind: 'task', id: task.id }, 'Renamed in chat')

    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    const request = at(saveObjectMutation.mock.calls, 0)[0]
    expect(request.object).toMatchObject({ id: task.id, name: 'Renamed in chat', projectId: 'project_kept' })
    expect(request.previous).toMatchObject({ id: task.id, name: 'Original name' })
  })

  it('edits a note body the same way', async () => {
    const note = { ...createNote('Old body', ''), id: 'note_unloaded' }
    const { deps, saveObjectMutation } = setup([{ kind: 'note', object: note }])
    await updateLinkedObjectText(deps, { kind: 'note', id: note.id }, 'New body')
    expect(at(saveObjectMutation.mock.calls, 0)[0].object).toMatchObject({ id: note.id, body: 'New body' })
  })

  it('reports an object whose file is missing or unreadable instead of dropping the edit', async () => {
    const { deps, saveObjectMutation } = setup([])
    await expect(updateLinkedObjectText(deps, { kind: 'task', id: 'task_gone' }, 'Edit')).rejects.toThrow(/Unable to load task task_gone/)
    await expect(updateLinkedObjectText(deps, { kind: 'chat', id: 'chat_x' }, 'Edit')).rejects.toThrow(/can't be edited inline/)
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })

  it('takes the text field from the schema', () => {
    expect(linkedObjectTextField('task')).toBe('name')
    expect(linkedObjectTextField('note')).toBe('body')
  })
})
