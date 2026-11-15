import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makeObjectPinDeleteActions } from './objectPinDeleteActions'
import { kindMapFixture } from '../test/kindMapFixture'
import type { KindRecords } from '../domain/workspaceObjects'
import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind, ProjectRecord, TaskRecord, WorkspaceObject } from '../domain/types'
import { inboxProjectId } from '../domain/inboxProject'
import type { SaveObjectRequest } from './objectMutationCoordinator'
import { okObjectMutationReport } from '../test/objectMutationReportFixtures'
import { at } from '../test/at';

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_unsaved',
    createdAt: '2026-05-30T10:00:00.000Z',
    updatedAt: '2026-05-30T10:00:00.000Z',
    name: 'Draft task',
    status: 'new',
    assignees: [],
    urgent: false,
    pinned: false,
    ...overrides,
  })
}

function inboxProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return recordWithDefaults('project', {
    id: inboxProjectId,
    name: 'Inbox',
    description: '',
    members: [],
    createdAt: '2026-05-30T10:00:00.000Z',
    updatedAt: '2026-05-30T10:00:00.000Z',
    pinned: true,
    archived: false,
    ...overrides,
  })
}

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return recordWithDefaults('project', {
    id: 'project_work',
    name: 'Work',
    description: '',
    members: [],
    createdAt: '2026-05-30T10:00:00.000Z',
    updatedAt: '2026-05-30T10:00:00.000Z',
    pinned: false,
    archived: false,
    ...overrides,
  })
}

type RemoveObjectSpy = (record: { id: string }, options?: { confirm?: boolean }) => Promise<'deleted'>

function deleteOpsFor(records: WorkspaceObject[], remove: RemoveObjectSpy = vi.fn(async () => 'deleted' as const)) {
  const find = (id: string) => records.find((record) => record.id === id)
  return objectKinds.reduce<Parameters<typeof makeObjectPinDeleteActions>[0]['objectDeleteOps']>((ops, kind) => {
    ops[kind] = { find, remove }
    return ops
  }, {} as Parameters<typeof makeObjectPinDeleteActions>[0]['objectDeleteOps'])
}

function kindRecords(kind: ObjectKind, records: WorkspaceObject[]): KindRecords {
  return kindMapFixture<KindRecords>(() => [], { [kind]: records })
}

async function flushPromises() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function setupPinDeleteActions(kind: ObjectKind, records: WorkspaceObject[], options: {
  persisted?: boolean
  resolvedObject?: WorkspaceObject | null
  remove?: RemoveObjectSpy
  objectDescendantIds?: (kind: ObjectKind, id: string) => readonly string[]
  offerArchiveScope?: () => Promise<number | null>
} = {}) {
  const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
  const publishLoadedWorkspaceObject = vi.fn()
  const resolveWorkspaceObject = vi.fn(async () => options.resolvedObject ?? null)
  const remove = options.remove ?? vi.fn(async () => 'deleted' as const)
  const actions = makeObjectPinDeleteActions({
    workspaceReady: true,
    records: kindRecords(kind, records),
    resolveWorkspaceObject,
    isWorkspaceObjectPersisted: () => options.persisted ?? true,
    saveObjectMutation,
    publishLoadedWorkspaceObject,
    removeObjects: async () => 'deleted',
    deleteSeries: async () => {},
    removeJustCreated: async () => ({ ok: true }),
    objectDeleteOps: deleteOpsFor(records, remove),
    objectDescendantIds: options.objectDescendantIds,
    offerArchiveScope: options.offerArchiveScope,
  })

  return { actions, saveObjectMutation, publishLoadedWorkspaceObject, resolveWorkspaceObject, remove }
}

describe('makeObjectPinDeleteActions', () => {
  it('toggles pinned on unsaved objects without persisting them', () => {
    const record = task()
    const { actions, saveObjectMutation, publishLoadedWorkspaceObject } = setupPinDeleteActions('task', [record], {
      persisted: false,
    })

    actions.toggleObjectPinned('task', record.id)

    expect(publishLoadedWorkspaceObject).toHaveBeenCalledWith('task', { ...record, pinned: true })
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })

  it('persists pinned changes for already saved objects', () => {
    const record = task({ id: 'task_saved' })
    const { actions, saveObjectMutation, publishLoadedWorkspaceObject } = setupPinDeleteActions('task', [record])

    actions.toggleObjectPinned('task', record.id)

    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0]
    const updated = request.object as WorkspaceObject
    expect(updated.pinned).toBe(true)
    expect(updated.updatedAt).not.toBe(record.updatedAt)
    expect(request).toEqual({
      kind: 'task',
      object: updated,
      previous: record,
      source: 'orchestrator',
      errorPath: 'task/task_saved.toml',
    })
    expect(publishLoadedWorkspaceObject).not.toHaveBeenCalled()
  })

  it('passes previous state so the coordinator can roll back failures', () => {
    const record = task({ id: 'task_saved' })
    const { actions, saveObjectMutation } = setupPinDeleteActions('task', [record])

    actions.toggleObjectPinned('task', record.id)

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      previous: record,
      errorPath: 'task/task_saved.toml',
    }))
  })

  it('lazy-loads saved objects for pinned changes when they are not in memory', async () => {
    const record = task({ id: 'task_saved' })
    const { actions, saveObjectMutation, resolveWorkspaceObject } = setupPinDeleteActions('task', [], {
      resolvedObject: record,
    })

    actions.objectPinAction('task', record.id, { saved: true, pinned: false }).onToggle()
    await flushPromises()

    expect(resolveWorkspaceObject).toHaveBeenCalledWith('task', record.id)
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      object: expect.objectContaining({ id: record.id, pinned: true }),
      previous: record,
    }))
  })

  it('lazy-loads saved objects for archive changes when they are not in memory', async () => {
    const record = task({ id: 'task_saved', archived: false })
    const { actions, saveObjectMutation, resolveWorkspaceObject } = setupPinDeleteActions('task', [], {
      resolvedObject: record,
    })

    actions.objectArchiveAction('task', record.id, { saved: true, archived: false }).onToggle()
    await flushPromises()

    expect(resolveWorkspaceObject).toHaveBeenCalledWith('task', record.id)
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      object: expect.objectContaining({ id: record.id, archived: true }),
      previous: record,
    }))
  })

  it('enables delete from saved fallback state and lazy-loads missing records before removing', async () => {
    const record = task({ id: 'task_saved' })
    const { actions, remove, resolveWorkspaceObject } = setupPinDeleteActions('task', [], {
      resolvedObject: record,
    })

    const action = actions.objectDeleteAction('task', record.id, { saved: true })
    action.onDelete?.()
    await flushPromises()

    expect(action.saved).toBe(true)
    expect(resolveWorkspaceObject).toHaveBeenCalledWith('task', record.id)
    expect(remove).toHaveBeenCalledWith(record)
  })

  it('does not allow archiving the Inbox project', () => {
    const inbox = inboxProject()
    const { actions, saveObjectMutation, publishLoadedWorkspaceObject } = setupPinDeleteActions('project', [inbox])

    actions.setObjectArchived('project', inboxProjectId, true)
    actions.toggleObjectArchived('project', inboxProjectId)

    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(publishLoadedWorkspaceObject).not.toHaveBeenCalled()
  })

  it('does not allow unpinning the Inbox project', () => {
    const inbox = inboxProject()
    const { actions, saveObjectMutation, publishLoadedWorkspaceObject } = setupPinDeleteActions('project', [inbox])

    actions.setObjectPinned('project', inboxProjectId, false)
    actions.toggleObjectPinned('project', inboxProjectId)

    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(publishLoadedWorkspaceObject).not.toHaveBeenCalled()
  })

  it('allows archiving and unpinning regular projects', () => {
    const p = project()
    const { actions, saveObjectMutation } = setupPinDeleteActions('project', [p])

    actions.setObjectArchived('project', p.id, true)

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'project',
      object: expect.objectContaining({ id: p.id, archived: true }),
      previous: p,
      errorPath: 'project/project_work.toml',
    }))
  })

  it('a bulk delete hands every target to the one remove, with the label and the confirm choice', async () => {
    const first = task({ id: 'task_a', name: 'A' })
    const second = task({ id: 'task_b', name: 'B' })
    const removeObjects = vi.fn(async () => 'deleted' as const)
    const actions = makeObjectPinDeleteActions({
      workspaceReady: true,
      records: kindRecords('task', [first, second]),
      isWorkspaceObjectPersisted: () => true,
      saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
      publishLoadedWorkspaceObject: vi.fn(),
      removeObjects,
      deleteSeries: async () => {},
      removeJustCreated: async () => ({ ok: true }),
      objectDeleteOps: deleteOpsFor([first, second]),
    })
    actions.objectBulkDeleteAction([
      { kind: 'task', id: first.id, title: 'A' },
      { kind: 'task', id: second.id, title: 'B' },
    ]).onDelete()
    await flushPromises()
    expect(removeObjects).toHaveBeenCalledWith([
      { kind: 'task', id: first.id, title: 'A' },
      { kind: 'task', id: second.id, title: 'B' },
    ], '2 items', { confirm: true })
    actions.objectBulkDeleteAction([{ kind: 'task', id: first.id, title: 'A' }]).onDelete(true)
    await flushPromises()
    expect(removeObjects).toHaveBeenLastCalledWith([{ kind: 'task', id: first.id, title: 'A' }], 'task "A"', { confirm: false })
  })

  it('undoing a created task set goes through the one remove as one set, with no confirm', async () => {
    const parent = task({ id: 'task_parent', name: 'Parent' })
    const child = task({ id: 'task_child', name: 'Child' })
    const removeObjects = vi.fn(async () => 'deleted' as const)
    const actions = makeObjectPinDeleteActions({
      workspaceReady: true,
      records: kindRecords('task', [parent, child]),
      resolveWorkspaceObject: async (_kind, id) => [parent, child].find((item) => item.id === id) ?? null,
      isWorkspaceObjectPersisted: () => true,
      saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
      publishLoadedWorkspaceObject: vi.fn(),
      removeObjects,
      deleteSeries: async () => {},
      removeJustCreated: async () => ({ ok: true }),
      objectDeleteOps: deleteOpsFor([parent, child]),
    })
    await actions.undoTaskCreate([parent.id, child.id])
    expect(removeObjects).toHaveBeenCalledTimes(1)
    expect(removeObjects).toHaveBeenCalledWith([
      { kind: 'task', id: parent.id, title: 'Parent' },
      { kind: 'task', id: child.id, title: 'Child' },
    ], '2 tasks', { confirm: false })
    await actions.undoTaskCreate([parent.id])
    expect(removeObjects).toHaveBeenLastCalledWith([{ kind: 'task', id: parent.id, title: 'Parent' }], 'task "Parent"', { confirm: false })
  })

  it('locks Inbox before looking up descendants', () => {
    const inbox = inboxProject()
    const objectDescendantIds = vi.fn(() => ['project_child'])
    const offerArchiveScope = vi.fn(async () => 1 as number | null)
    const { actions, saveObjectMutation } = setupPinDeleteActions('project', [inbox], { objectDescendantIds, offerArchiveScope })

    actions.toggleObjectArchived('project', inboxProjectId)

    expect(objectDescendantIds).not.toHaveBeenCalled()
    expect(offerArchiveScope).not.toHaveBeenCalled()
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })

  it('archives nothing when the subtree choice is cancelled', async () => {
    const parent = project({ id: 'project_parent' })
    const offerArchiveScope = vi.fn(async () => null)
    const { actions, saveObjectMutation } = setupPinDeleteActions('project', [parent], {
      objectDescendantIds: () => ['project_child'],
      offerArchiveScope,
    })

    actions.toggleObjectArchived('project', parent.id)
    await flushPromises()

    expect(offerArchiveScope).toHaveBeenCalled()
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })

  it('archives this project only for This, and the subtree for Whole subtree', async () => {
    const parent = project({ id: 'project_parent' })
    const child = project({ id: 'project_child' })
    const offerArchiveScope = vi.fn(async () => 0 as number | null)
    const { actions, saveObjectMutation } = setupPinDeleteActions('project', [parent, child], {
      objectDescendantIds: () => [child.id, parent.id],
      offerArchiveScope,
    })

    actions.toggleObjectArchived('project', parent.id)
    await flushPromises()
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      object: expect.objectContaining({ id: parent.id, archived: true }),
    }))

    offerArchiveScope.mockResolvedValue(1)
    actions.toggleObjectArchived('project', parent.id)
    await flushPromises()
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      object: expect.objectContaining({ id: child.id, archived: true }),
    }))
  })

  it('archives this project only when descendant ids throw', async () => {
    const parent = project({ id: 'project_parent' })
    const offerArchiveScope = vi.fn(async () => 1 as number | null)
    const { actions, saveObjectMutation } = setupPinDeleteActions('project', [parent], {
      objectDescendantIds: () => { throw new Error('closed') },
      offerArchiveScope,
    })

    actions.toggleObjectArchived('project', parent.id)
    await flushPromises()

    expect(offerArchiveScope).not.toHaveBeenCalled()
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      object: expect.objectContaining({ id: parent.id, archived: true }),
    }))
  })
})
