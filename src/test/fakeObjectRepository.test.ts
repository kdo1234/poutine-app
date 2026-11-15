// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { fakeObjectRepository } from './fakeObjectRepository'
import { seededTask } from './testVaultFactory'
import type { WorkspaceObject } from '../domain/types'

// TEST-4: the in-memory repository answers like createObjectRepository.
describe('fakeObjectRepository', () => {
  const task = seededTask({ id: 'task_fake0001', name: 'Fake task' }) as WorkspaceObject

  it('stores and looks objects up by kind and id', async () => {
    // A record filed under another kind (as a file at person/<id>.toml would be) is not a task.
    const filedAsPerson = { ...task, id: 'person_fake0001' } as WorkspaceObject
    const repository = fakeObjectRepository([task, filedAsPerson])
    expect(await repository.getObject('task', 'task_fake0001')).toBe(task)
    expect(await repository.getObject('person', 'person_fake0001')).toBe(filedAsPerson)
    await expect(repository.getObjectResult('task', 'person_fake0001')).rejects.toThrow(/Invalid task id/u)

    const explicit = fakeObjectRepository([{ kind: 'note', object: { ...task, id: 'note_fake0001' } as WorkspaceObject }])
    expect((await explicit.getObjectResult('note', 'note_fake0001')).status).toBe('loaded')
    expect(() => fakeObjectRepository([{ ...task, id: 'unprefixed' } as WorkspaceObject])).toThrow(/names no object kind/u)
  })

  it('notifies subscribers of every object clearCache drops, as the real repository does', async () => {
    const repository = fakeObjectRepository([task])
    await repository.getObject('task', 'task_fake0001')
    const listener = vi.fn()
    repository.subscribe?.(listener)
    repository.clearCache()
    expect(listener).toHaveBeenCalledWith('task', 'task_fake0001')
    expect(repository.peekObject?.('task', 'task_fake0001')).toBeUndefined()
  })
})
