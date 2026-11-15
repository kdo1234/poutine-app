// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import {
  createObjectMutationCoordinator,
  makeEmptyObjectMutationReport,
  makeUnreconciledObjectMutationReport,
  mergeObjectMutationErrors,
  saveObjectRequest,
  type ObjectMutationReportEntry,
} from './objectMutationCoordinator'
import { createBlankCardRecord } from '../domain/cards'
import { recordWithDefaults } from '../domain/newRecord'
import { objectRecordFromConfiguredReadModelRow } from './readModelListRows'

const baseEntry = {
  id: 'mut_1',
  generation: 1,
  kind: 'task',
  objectId: 'task_1',
  operation: 'save',
  source: 'manual-save',
} satisfies Omit<ObjectMutationReportEntry, 'state'>

describe('object mutation coordinator primitives', () => {
  it('summarizes mutation report entries by lifecycle state', () => {
    const report = makeEmptyObjectMutationReport([
      { ...baseEntry, id: 'pending', state: 'pending' },
      { ...baseEntry, id: 'saved', state: 'persisted' },
      { ...baseEntry, id: 'failed', objectId: 'task_failed', state: 'failed' },
      { ...baseEntry, id: 'rolled-back', state: 'rolled-back' },
    ])

    expect(report.ok).toBe(false)
    expect(report.pending.map((entry) => entry.id)).toEqual(['pending'])
    expect(report.succeeded.map((entry) => entry.id)).toEqual(['saved'])
    expect(report.failed.map((entry) => entry.id)).toEqual(['failed'])
    expect(report.rolledBack.map((entry) => entry.id)).toEqual(['rolled-back'])
    expect(report.unreconciledObjectIds).toEqual(['task_failed'])
  })

  it('creates an unavailable-coordinator report for unreconciled object ids', () => {
    const report = makeUnreconciledObjectMutationReport(['task_one', 'note_one'])

    expect(report).toMatchObject({
      ok: false,
      entries: [],
      pending: [],
      succeeded: [],
      failed: [],
      rolledBack: [],
      unreconciledObjectIds: ['task_one', 'note_one'],
    })
  })

  it('creates direct save object mutation requests', () => {
    const previous = task('task_1', 'Previous')
    const updated = task('task_1', 'Updated')

    expect(saveObjectRequest('task', updated, previous, 'orchestrator', 'task/task_1.toml')).toEqual({
      kind: 'task',
      object: updated,
      previous,
      source: 'orchestrator',
      errorPath: 'task/task_1.toml',
    })
  })

  it('merges object mutation errors by path without dropping unrelated errors', () => {
    const errors = mergeObjectMutationErrors(
      [{ path: 'task/task_old.toml', message: 'Old error' }],
      [
        { path: 'task/task_new.toml', source: 'manual-save', message: 'New error' },
        { path: 'task/task_old.toml', source: 'manual-save', message: 'Updated error' },
      ],
    )

    expect(errors).toEqual([
      { path: 'task/task_old.toml', message: 'Updated error' },
      { path: 'task/task_new.toml', message: 'New error' },
    ])
  })
})

describe('object mutation coordinator shell', () => {
  const first = task('task_1', 'First')
  const second = task('task_1', 'Second')
  const third = task('task_1', 'Third')

  it('does not let an older failed save roll back a newer object generation', async () => {
    let current: WorkspaceObject | undefined = first
    let failFirstSave: ((error: Error) => void) | undefined
    const persistWorkspaceObject = vi.fn()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { failFirstSave = reject }))
      .mockResolvedValueOnce(undefined)
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => current,
      upsertWorkspaceObject: (object) => { current = object },
      removeWorkspaceObjectFromState: () => {
        const removed = current
        current = undefined
        return removed
      },
      persistWorkspaceObject,
    })

    const firstSave = coordinator.save({ kind: 'task', object: second, previous: first, source: 'manual-save' })
    await coordinator.save({ kind: 'task', object: third, previous: second, source: 'manual-save' })
    failFirstSave?.(new Error('first save failed'))
    const failedReport = await firstSave

    expect(failedReport.failed).toHaveLength(1)
    expect(current).toEqual(third)
  })

  it('keeps an object whose first save is still running when its panel closes and discards it as unsaved', async () => {
    let current: WorkspaceObject | undefined = first
    let finishSave: (() => void) | undefined
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => current,
      upsertWorkspaceObject: (object) => { current = object },
      removeWorkspaceObjectFromState: () => {
        const removed = current
        current = undefined
        return removed
      },
      persistWorkspaceObject: vi.fn(() => new Promise<void>((resolve) => { finishSave = resolve })),
    })

    const saving = coordinator.save({ kind: 'task', object: second, previous: undefined, source: 'manual-save' })
    coordinator.discardUnsaved({ kind: 'task', id: second.id, source: 'panel-close' })
    expect(current).toEqual(second)
    finishSave?.()
    await saving
    expect(current).toEqual(second)
    coordinator.discardUnsaved({ kind: 'task', id: second.id, source: 'panel-close' })
    expect(current).toBeUndefined()
  })

  it('forwards create-only saves to persistence and rolls back when the id already exists', async () => {
    let current: WorkspaceObject | undefined
    const persistWorkspaceObject = vi.fn(async () => { throw new Error('person/person_a.toml already exists') })
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => current,
      upsertWorkspaceObject: (object) => { current = object },
      removeWorkspaceObjectFromState: () => {
        const removed = current
        current = undefined
        return removed
      },
      persistWorkspaceObject,
    })

    const report = await coordinator.save({ kind: 'task', object: first, source: 'orchestrator', createOnly: true })

    expect(persistWorkspaceObject).toHaveBeenCalledWith('task', first, undefined, { createOnly: true })
    expect(report.failed).toHaveLength(1)
    expect(current).toBeUndefined()
  })

  it('refuses a save of an object deleted in this window, and still saves a delete undo (APP-4)', async () => {
    let current: WorkspaceObject | undefined = first
    const persistWorkspaceObject = vi.fn(async () => undefined)
    const upsertWorkspaceObject = vi.fn((object: WorkspaceObject) => { current = object })
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => current,
      upsertWorkspaceObject,
      removeWorkspaceObjectFromState: () => undefined,
      persistWorkspaceObject,
      deletedHere: (id) => id === 'task_1',
    })

    const refused = await coordinator.save({ kind: 'task', object: second, previous: first, source: 'orchestrator' })

    expect(refused.ok).toBe(true)
    expect(refused.entries).toEqual([])
    expect(persistWorkspaceObject).not.toHaveBeenCalled()
    expect(upsertWorkspaceObject).not.toHaveBeenCalled()
    expect(current).toEqual(first)

  })

  it('skips stale lazy-loaded publication after a newer local generation exists', async () => {
    let current: WorkspaceObject | undefined = second
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => current,
      upsertWorkspaceObject: (object) => { current = object },
      removeWorkspaceObjectFromState: () => undefined,
      persistWorkspaceObject: vi.fn(async () => undefined),
    })

    await coordinator.save({ kind: 'task', object: second, previous: first, source: 'manual-save' })
    const report = coordinator.publishLoadedObject({ kind: 'task', object: first, source: 'lazy-load' })

    expect(report.failed).toHaveLength(1)
    expect(current).toEqual(second)
  })

  it.each([
    { allOrNothing: false, taskOne: 'One updated', written: ['task_1', 'task_2'] },
    // Z6: an all-or-nothing batch writes the landed save back, so no half-applied order stays.
    { allOrNothing: true, taskOne: 'One', written: ['task_1', 'task_2', 'task_1'] },
  ])('reports partial failures and rollback entries for multi-object saves (allOrNothing: $allOrNothing)', async ({ allOrNothing, taskOne: taskOneName, written }) => {
    const taskOne = task('task_1', 'One')
    const taskTwo = task('task_2', 'Two')
    const updatedOne = task('task_1', 'One updated')
    const updatedTwo = task('task_2', 'Two updated')
    const objects = new Map<string, WorkspaceObject>([
      [taskOne.id, taskOne],
      [taskTwo.id, taskTwo],
    ])
    const persistWorkspaceObject = vi.fn(async (_kind: ObjectKind, object: WorkspaceObject) => {
      if (object.id === updatedTwo.id) throw new Error('second save failed')
    })
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: (objectId) => objects.get(objectId),
      upsertWorkspaceObject: (object) => { objects.set(object.id, object) },
      removeWorkspaceObjectFromState: (objectId) => {
        const removed = objects.get(objectId)
        objects.delete(objectId)
        return removed
      },
      persistWorkspaceObject,
    })

    const report = await coordinator.saveMany({
      source: 'drag-drop',
      ...(allOrNothing ? { allOrNothing: true as const } : {}),
      mutations: [
        { type: 'save', kind: 'task', object: updatedOne, previous: taskOne },
        { type: 'save', kind: 'task', object: updatedTwo, previous: taskTwo },
      ],
    })

    expect(report.ok).toBe(false)
    expect(report.failed.map((entry) => entry.objectId)).toEqual(['task_2'])
    expect(report.rolledBack.map((entry) => entry.objectId)).toEqual(['task_2'])
    expect(report.unreconciledObjectIds).toEqual(['task_2'])
    expect(persistWorkspaceObject.mock.calls.map(([, object]) => object.id)).toEqual(written)
    expect(objects.get('task_1')).toEqual(task('task_1', taskOneName))
    expect(objects.get('task_2')).toEqual(taskTwo)
  })

  it('reconciles external object writes and blocks older lazy publications afterward', () => {
    let current: WorkspaceObject | undefined
    const persisted = new Set<string>()
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => current,
      upsertWorkspaceObject: (object) => { current = object },
      removeWorkspaceObjectFromState: () => undefined,
      markWorkspaceObjectPersisted: (objectId) => { persisted.add(objectId) },
      persistWorkspaceObject: vi.fn(async () => undefined),
    })

    const external = task('task_1', 'External')
    const stale = task('task_1', 'Stale')
    const externalReport = coordinator.reconcileExternalObjectWrite({
      kind: 'task',
      object: external,
      source: 'external-writer',
      path: 'task/task_1.toml',
    })
    const staleReport = coordinator.publishLoadedObject({ kind: 'task', object: stale, source: 'lazy-load' })

    expect(externalReport.succeeded).toHaveLength(1)
    expect(persisted.has('task_1')).toBe(true)
    expect(staleReport.failed).toHaveLength(1)
    expect(current).toEqual(external)
  })
})

describe('fromDisk read-back', () => {
  it('replaces the optimistic object with the object the disk patch wrote', async () => {
    const previous = task('task_1', 'Hello')
    const optimistic = task('task_1', 'Hello More')
    const written = task('task_1', 'Hello SYNC More')
    const { coordinator, persisted, current } = fromDiskHarness(previous, (fromDisk) => {
      fromDisk?.(task('task_1', 'Hello SYNC'))
    })

    const report = await coordinator.save({
      kind: 'task',
      object: optimistic,
      previous,
      source: 'orchestrator',
      fromDisk: () => written,
    })

    expect(report.ok).toBe(true)
    expect(current()).toEqual(written)
    expect(current()).not.toEqual(optimistic)
    expect(persisted.has('task_1')).toBe(true)
  })

  it('restores the previous object and does not mark it persisted when fromDisk writes nothing', async () => {
    const previous = task('task_1', 'Hello')
    const optimistic = task('task_1', 'Hello More')
    const { coordinator, persisted, current } = fromDiskHarness(previous, (fromDisk) => {
      fromDisk?.(previous)
    })

    await coordinator.save({
      kind: 'task',
      object: optimistic,
      previous,
      source: 'orchestrator',
      fromDisk: () => null,
    })

    expect(current()).toEqual(previous)
    expect(persisted.has('task_1')).toBe(false)
  })

  it('keeps the optimistic object when the save does not call fromDisk', async () => {
    const previous = task('task_1', 'Hello')
    const optimistic = task('task_1', 'Hello More')
    let current: WorkspaceObject | undefined = previous
    const persisted = new Set<string>()
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => current,
      upsertWorkspaceObject: (object) => { current = object },
      removeWorkspaceObjectFromState: () => undefined,
      markWorkspaceObjectPersisted: (objectId) => { persisted.add(objectId) },
      persistWorkspaceObject: async () => undefined,
    })

    await coordinator.save({
      kind: 'task',
      object: optimistic,
      previous,
      source: 'orchestrator',
      fromDisk: () => task('task_1', 'DISK'),
    })
    expect(current).toEqual(optimistic)
    expect(persisted.has('task_1')).toBe(true)
  })
})

function fromDiskHarness(
  initial: WorkspaceObject,
  onPersist: (fromDisk: ((disk: WorkspaceObject | null) => WorkspaceObject | null) | undefined) => void,
) {
  let current: WorkspaceObject | undefined = initial
  const persisted = new Set<string>()
  const coordinator = createObjectMutationCoordinator({
    currentObjectById: () => current,
    upsertWorkspaceObject: (object) => { current = object },
    removeWorkspaceObjectFromState: () => {
      const removed = current
      current = undefined
      return removed
    },
    markWorkspaceObjectPersisted: (objectId) => { persisted.add(objectId) },
    persistWorkspaceObject: async (_kind, _object, _path, options) => { onPersist(options?.fromDisk) },
  })
  return { coordinator, persisted, current: () => current }
}

function task(id: string, name: string): WorkspaceObject {
  return recordWithDefaults('task', {
    id,
    name,
    status: 'new',
    assignees: [],
    urgent: false,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false,
  })
}

describe('parent cycles on the write path (SJ4)', () => {
  // A <- B <- C: C's ancestors are B and A. A chat tool (or any writer) moving A under C is a cycle.
  const ancestors: Record<string, string[]> = { project_b: ['project_a'], project_c: ['project_b', 'project_a'] }
  const project = (id: string, parentProjectId?: string) => ({ id, name: id, members: [], favorite: false, parentProjectId, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }) as unknown as WorkspaceObject
  const coordinatorWith = (ancestorIdsOf: (kind: ObjectKind, id: string) => Promise<readonly string[] | null>, subtreeHeightOf: (kind: ObjectKind, id: string) => Promise<number | null> = async () => 0) => {
    const persistWorkspaceObject = vi.fn(async () => undefined)
    const coordinator = createObjectMutationCoordinator({
      currentObjectById: () => undefined,
      upsertWorkspaceObject: () => undefined,
      removeWorkspaceObjectFromState: () => undefined,
      persistWorkspaceObject,
      ancestorIdsOf,
      subtreeHeightOf,
    })
    return { coordinator, persistWorkspaceObject }
  }
  const fromIndex = async (_kind: ObjectKind, id: string) => ancestors[id] ?? []

  it.each([
    ['a descendant parent', project('project_a', 'project_c'), /can't be moved under its own sub-project/u],
    ['the project itself', project('project_a', 'project_a'), /can't be its own parent/u],
  ])('refuses %s for a chat-tool write and writes nothing', async (_name, next, message) => {
    const { coordinator, persistWorkspaceObject } = coordinatorWith(fromIndex)
    const report = await coordinator.save(saveObjectRequest('project', next, project('project_a'), 'orchestrator'))
    expect(report.failed[0]?.error?.message).toMatch(message)
    expect(persistWorkspaceObject).not.toHaveBeenCalled()
  })

  it.each([
    ['a leaf at depth 10', 8, 0, null],
    ['a leaf at depth 11', 9, 0, /deeper than 10 projects/u],
    ['a 3-deep sub-tree ending at depth 10', 6, 2, null],
    ['a 3-deep sub-tree moved to depth 9', 7, 2, /deeper than 10 projects/u],
    ['a sub-tree height the index cannot answer', 0, null, /can't be checked/u],
  ])('refuses depth over the limit: %s', async (_name, ancestorCount, height, message) => {
    const { coordinator, persistWorkspaceObject } = coordinatorWith(async () => Array.from({ length: ancestorCount }, (_, index) => `project_up${index}`), async () => height)
    const report = await coordinator.save(saveObjectRequest('project', project('project_a', 'project_p'), project('project_a'), 'orchestrator'))
    if (message) expect(report.failed[0]?.error?.message).toMatch(message)
    else expect(report.failed).toEqual([])
    expect(persistWorkspaceObject).toHaveBeenCalledTimes(message ? 0 : 1)
  })

  it('saves a parent that is not below the project, and an unchanged parent without asking', async () => {
    const ask = vi.fn(fromIndex)
    const { coordinator, persistWorkspaceObject } = coordinatorWith(ask)
    expect((await coordinator.save(saveObjectRequest('project', project('project_c', 'project_a'), project('project_c', 'project_b'), 'orchestrator'))).failed).toEqual([])
    expect((await coordinator.save(saveObjectRequest('project', project('project_c', 'project_a'), project('project_c', 'project_a'), 'manual-save'))).failed).toEqual([])
    expect(ask).toHaveBeenCalledTimes(1)
    expect(persistWorkspaceObject).toHaveBeenCalledTimes(2)
  })

  it('refuses a new parent while the vault index cannot answer (fails closed)', async () => {
    const { coordinator, persistWorkspaceObject } = coordinatorWith(async () => null)
    const report = await coordinator.save(saveObjectRequest('project', project('project_a', 'project_b'), project('project_a'), 'orchestrator'))
    expect(report.failed[0]?.error?.message).toMatch(/can't be checked/u)
    expect(persistWorkspaceObject).not.toHaveBeenCalled()
  })

  it('refuses a row-built record, or a save over one, before any state or file changes', async () => {
    const deps = {
      currentObjectById: vi.fn((_id: string): WorkspaceObject | undefined => undefined),
      upsertWorkspaceObject: vi.fn(),
      removeWorkspaceObjectFromState: vi.fn((_id: string): WorkspaceObject | undefined => undefined),
      persistWorkspaceObject: vi.fn(async () => undefined),
      deleteWorkspaceObject: vi.fn(async () => undefined),
    }
    const mutations = createObjectMutationCoordinator(deps)
    const row = objectRecordFromConfiguredReadModelRow('card', {
      id: 'card_row00001',
      createdAt: '2026-07-01T09:00:00.000Z',
      updatedAt: '2026-07-01T09:00:00.000Z',
      pinned: false,
      archived: false,
      front: 'Q?',
      back: 'A',
      dueDate: '2026-07-07',
    } as never)
    const direct = await mutations.save(saveObjectRequest('card', row, undefined, 'orchestrator'))
    expect(direct.ok).toBe(false)
    expect(direct.failed[0]?.error?.message).toMatch(/from a read-model row: the row leaves out reviewLog/)
    const spread = await mutations.save(saveObjectRequest('card', { ...row, dueDate: '2026-07-10' }, row, 'orchestrator'))
    expect(spread.ok).toBe(false)
    expect(deps.upsertWorkspaceObject).not.toHaveBeenCalled()
    expect(deps.persistWorkspaceObject).not.toHaveBeenCalled()

    const whole = createBlankCardRecord({ id: 'card_whole001', front: 'Q?', back: 'A' })
    expect((await mutations.save(saveObjectRequest('card', whole, undefined, 'orchestrator'))).ok).toBe(true)
  })
})
