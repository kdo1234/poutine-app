import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { recordWithDefaults } from '../domain/newRecord'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { resetAppNoticesForTest, showAppError as showStoreAppError, useAppNotices } from './appNoticeStore'
import { installRenameForTests } from '../../electron/atomicWrite'
import { writeVaultFileDurably } from '../../electron/vaultDurableWrite'
import { itOnOs } from '../test/skipPolicy'
import { useTempDirs } from '../test/tempDirs'
import type { ProjectRecord, WorkspaceObject } from '../domain/types'
import type { ProjectListRow } from '../services/readModel'
import type { VaultObjectMutationResult } from '../services/vaultMutationTypes'
import { applyScopedLoadedObjects, createLocalObjectMergeHints, forgetObjectRemovedElsewhere, objectRemovedElsewhereMessage } from '../services/localObjectMergeHints'
import { makeWorkspaceObjectMutations } from './workspaceObjectMutations'
import type { ReadModelListKind } from '../services/readModel'
import { testDeviceIndex } from '../test/deviceIndexTestService'
import { createTestVault } from '../test/testVaultFactory'
import { objectKinds } from '../domain/objectKindConfig'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { objectDeletedLocally } from '../services/localObjectMergeHints'
import * as fieldUndoSession from './fieldUndoSession'
import { recordFixture } from '../test/recordFixtures'
import { shownAppError } from '../test/shownAppError'

/** The ids the read model holds for a kind (`undefined` when it cannot answer). */
/** The ids of `kind` the device index holds for the vault at `root` (READ-6: rows come only from files). */
async function deviceIndexIds(root: string, kind: ReadModelListKind) {
  const ready = await testDeviceIndex().platform.indexServiceVaultReady(root)
  if (!ready.ok) throw new Error(`The device index has no vault at ${root}.`)
  return await testDeviceIndex().read('objectIdsForKind', { kind }, ready.vaultId)
}

type WorkspaceMutationDeps = Parameters<typeof makeWorkspaceObjectMutations>[0]

function project(id: string): ProjectRecord {
  return recordWithDefaults('project', {
    id,
    name: id,
    description: '',
    members: [],
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false,
  })
}

function makeState<T>(initial: T) {
  let value = initial
  const set = vi.fn((next: T | ((current: T) => T)) => {
    value = typeof next === 'function' ? (next as (current: T) => T)(value) : next
  })
  return { get value() { return value }, set }
}

function makeMutationRefs(
  objects: { value: WorkspaceObject[]; set: (next: WorkspaceObject[]) => void },
  persistedIds: { value: Set<string>; set: (next: Set<string>) => void },
) {
  return {
    workspaceObjectsRef: { get current() { return objects.value }, set current(next: readonly WorkspaceObject[]) { objects.set([...next]) } },
    persistedObjectIdsRef: { get current() { return persistedIds.value }, set current(next: ReadonlySet<string>) { persistedIds.set(new Set(next)) } },
  }
}

function mutationResult(overrides: Partial<VaultObjectMutationResult> = {}): VaultObjectMutationResult {
  return {
    vaultRoot: '/vault',
    objectKind: 'project',
    objectId: 'project_one',
    relativePath: 'project/project_one.toml',
    operation: 'update',
    generation: 1,
    readModelStatus: 'applied',
    gitStatus: 'not-run',
    errors: [],
    ...overrides,
  }
}

function saveMutationMock(impl?: () => Promise<void>) {
  return vi.fn(async (_root: string, _kind: string, object: WorkspaceObject, generation: number) => {
    await impl?.()
    return mutationResult({ objectId: object.id, generation })
  })
}

function deleteMutationMock(impl?: () => Promise<void>) {
  return vi.fn(async (_root: string, _kind: string, id: string, generation: number) => {
    await impl?.()
    return mutationResult({ objectId: id, operation: 'delete', generation })
  })
}

function movePathMutationMock() {
  return vi.fn(async (_root: string, _oldRelativePath: string, newRelativePath: string, generation: number) => {
    return mutationResult({
      relativePath: newRelativePath,
      oldRelativePath: _oldRelativePath,
      newRelativePath,
      operation: 'path-move',
      generation,
    })
  })
}

function fileJobMocks() {
  const job = vi.fn(async (_root: string, path: string) => ({ path, gitStatus: 'not-run' as const, errors: [] }))
  return { writeVaultFile: job, moveVaultFile: job, deleteVaultFile: job, runJob: <T,>(_root: string, run: () => Promise<T>) => run() }
}

function makeMutations(overrides: Partial<WorkspaceMutationDeps> = {}) {
  const defaults: WorkspaceMutationDeps = {
    vaultPath: '/vault',
    vaultWriteCoordinator: {
      saveObject: vi.fn(),
      saveObjectMutation: saveMutationMock(),
      deleteObject: vi.fn(),
      deleteObjectMutation: deleteMutationMock(),
      flush: vi.fn(),
      movePathMutation: movePathMutationMock(), ...fileJobMocks(),
    },
    setWorkspaceObjects: vi.fn(),
    setPersistedObjectIds: vi.fn(),
    workspaceObjectsRef: { current: [] },
    persistedObjectIdsRef: { current: new Set() },
    showAppError: vi.fn(),
    setObjectFieldDrafts: vi.fn(),
    objectFieldDraftsRef: { current: {} },
    localObjectMergeHintsRef: { current: createLocalObjectMergeHints() },
  }

  return makeWorkspaceObjectMutations({ ...defaults, ...overrides })
}

describe('workspace object mutations', () => {
  // Wave 7 (iPhone): after the read model lost objects, restored note panels treated their
  // notes as new, and the first autosave wrote empty notes over the files on disk.
  it('creates (never overwrites) an object the vault is not known to hold', async () => {
    const saveObjectMutation = saveMutationMock()
    const mutations = makeMutations({ vaultWriteCoordinator: { saveObject: vi.fn(), saveObjectMutation, deleteObject: vi.fn(), deleteObjectMutation: deleteMutationMock(), flush: vi.fn(), movePathMutation: movePathMutationMock(), ...fileJobMocks() } })
    await mutations.persistWorkspaceObject('project', project('project_new'))
    expect(saveObjectMutation).toHaveBeenLastCalledWith('/vault', 'project', expect.objectContaining({ id: 'project_new' }), expect.any(Number), { createOnly: true })
  })

  // FR6/FR7: a note deleted (or renamed away) by a sync or another app while open, then typed in,
  // was silently recreated by the create path above.
  it('never recreates an object a change from outside removed, until it is restored', async () => {
    const saveObjectMutation = saveMutationMock()
    const showAppError = vi.fn()
    const hints = createLocalObjectMergeHints()
    applyScopedLoadedObjects([], [], new Set(['project_gone']), hints, Date.now())
    const mutations = makeMutations({ showAppError, localObjectMergeHintsRef: { current: hints }, vaultWriteCoordinator: { saveObject: vi.fn(), saveObjectMutation, deleteObject: vi.fn(), deleteObjectMutation: deleteMutationMock(), flush: vi.fn(), movePathMutation: movePathMutationMock(), ...fileJobMocks() } })
    await expect(mutations.persistWorkspaceObject('project', project('project_gone'))).rejects.toThrow(objectRemovedElsewhereMessage)
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: expect.stringContaining('project_gone'), message: objectRemovedElsewhereMessage }))
    forgetObjectRemovedElsewhere(hints, 'project_gone')
    await mutations.persistWorkspaceObject('project', project('project_gone'))
    expect(saveObjectMutation).toHaveBeenLastCalledWith('/vault', 'project', expect.objectContaining({ id: 'project_gone' }), expect.any(Number), { createOnly: true })
  })

  it('updates a persisted object, and a second save of a new object while its create is in flight', async () => {
    let release = () => undefined as void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const saveObjectMutation = saveMutationMock(() => gate)
    const mutations = makeMutations({
      persistedObjectIdsRef: { current: new Set(['project_known']) },
      vaultWriteCoordinator: { saveObject: vi.fn(), saveObjectMutation, deleteObject: vi.fn(), deleteObjectMutation: deleteMutationMock(), flush: vi.fn(), movePathMutation: movePathMutationMock(), ...fileJobMocks() },
    })
    const known = mutations.persistWorkspaceObject('project', project('project_known'))
    const first = mutations.persistWorkspaceObject('project', project('project_fresh'))
    const second = mutations.persistWorkspaceObject('project', project('project_fresh'))
    release()
    await Promise.all([known, first, second])
    expect(saveObjectMutation.mock.calls.map((call) => [call[2].id, (call as unknown[])[4]])).toEqual([
      ['project_known', undefined],
      ['project_fresh', { createOnly: true }],
      ['project_fresh', undefined],
    ])
  })

  it('beginObjectDelete takes the object out of state and marks the delete; endObjectDelete(landed) confirms it', () => {
    const object = recordWithDefaults('source', { id: 'source_one', name: 'Doc', mediaType: 'web', uri: '', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', pinned: false })
    const objects = makeState<WorkspaceObject[]>([object])
    const persisted = makeState(new Set(['source_one']))
    const guards = createLocalObjectMergeHints()
    const mutations = makeMutations({ ...makeMutationRefs(objects, persisted), setWorkspaceObjects: objects.set, setPersistedObjectIds: persisted.set, localObjectMergeHintsRef: { current: guards }, vaultId: 'vault_a' })

    mutations.beginObjectDelete('source_one')
    expect(objects.value).toEqual([])
    expect(guards.deletes.has('source_one')).toBe(true)
    expect(objectDeletedLocally(guards, 'source_one', 'vault_a')).toBe(true)
    mutations.endObjectDelete('source_one', true)
    expect(guards.deletes.get('source_one')?.confirmedAtMs).toEqual(expect.any(Number))
    expect(objects.value).toEqual([])
  })

  it('endObjectDelete(failed) puts the object, its persisted mark and the hints back as they were', () => {
    const object = recordWithDefaults('source', { id: 'source_one', name: 'Doc', mediaType: 'web', uri: '', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', pinned: false })
    const objects = makeState<WorkspaceObject[]>([object])
    const persisted = makeState(new Set(['source_one']))
    const guards = createLocalObjectMergeHints()
    const mutations = makeMutations({ ...makeMutationRefs(objects, persisted), setWorkspaceObjects: objects.set, setPersistedObjectIds: persisted.set, localObjectMergeHintsRef: { current: guards }, vaultId: 'vault_a' })

    mutations.beginObjectDelete('source_one')
    mutations.endObjectDelete('source_one', false)
    expect(objects.value).toEqual([object])
    expect(persisted.value.has('source_one')).toBe(true)
    expect(guards.deletes.has('source_one')).toBe(false)
    expect(objectDeletedLocally(guards, 'source_one', 'vault_a')).toBe(false)
  })

  it('uses the object vault path when a save fails without an explicit error path', async () => {
    const showAppError = vi.fn()
    const guards = createLocalObjectMergeHints()
    const mutations = makeWorkspaceObjectMutations({
      vaultPath: '/vault',
        vaultWriteCoordinator: {
        saveObject: vi.fn(async () => {
          throw new Error('disk full')
        }),
        saveObjectMutation: saveMutationMock(async () => {
          throw new Error('disk full')
        }),
        deleteObject: vi.fn(),
        deleteObjectMutation: deleteMutationMock(),
        flush: vi.fn(),
        movePathMutation: movePathMutationMock(), ...fileJobMocks(),
      },
      setWorkspaceObjects: vi.fn(),
      setPersistedObjectIds: vi.fn(),
      workspaceObjectsRef: { current: [] },
      persistedObjectIdsRef: { current: new Set() },
      showAppError,
      setObjectFieldDrafts: vi.fn(),
      objectFieldDraftsRef: { current: {} },
      localObjectMergeHintsRef: { current: guards },
    })

    await expect(mutations.persistWorkspaceObject('project', project('project_one'))).rejects.toThrow('disk full')

    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'project/project_one.toml', message: 'disk full' }), { supersedes: 'save' })
    expect(guards.writes.has('project_one')).toBe(false)
  })

  it('resolves the save error notice at the path when a later save of that object succeeds', async () => {
    resetAppNoticesForTest()
    const { result } = renderHook(() => useAppNotices())
    let fail = true
    const mutations = makeMutations({
      showAppError: showStoreAppError,
      vaultWriteCoordinator: { saveObject: vi.fn(), saveObjectMutation: saveMutationMock(async () => { if (fail) throw new Error('disk full') }), deleteObject: vi.fn(), deleteObjectMutation: deleteMutationMock(), flush: vi.fn(), movePathMutation: movePathMutationMock(), ...fileJobMocks() },
    })
    await act(async () => { await expect(mutations.persistWorkspaceObject('project', project('project_one'))).rejects.toThrow('disk full') })
    expect(result.current.map((notice) => notice.message)).toEqual(['project/project_one.toml\ndisk full'])
    fail = false
    await act(async () => { await mutations.persistWorkspaceObject('project', project('project_one')) })
    expect(result.current).toEqual([])
  })

  it('returns the shared mutation result from persisted saves', async () => {
    const mutations = makeMutations()

    await expect(mutations.persistWorkspaceObjectMutation('project', project('project_one'))).resolves.toMatchObject({
      vaultRoot: '/vault',
      objectKind: 'project',
      objectId: 'project_one',
      relativePath: 'project/project_one.toml',
      operation: 'update',
      generation: 1,
      readModelStatus: 'applied',
      gitStatus: 'not-run',
      errors: [],
    })
  })

  it('rejects read-model list rows before they can be persisted', async () => {
    const saveObject = vi.fn()
    const mutations = makeMutations({
      vaultWriteCoordinator: {
        saveObject: saveObject as never,
        saveObjectMutation: saveObject,
        deleteObject: vi.fn(),
        deleteObjectMutation: vi.fn(),
        flush: vi.fn(),
        movePathMutation: movePathMutationMock(), ...fileJobMocks(),
      },
    })
    const row: ProjectListRow = {
      kind: 'project',
      id: 'project_one',
      title: 'Preview row title',
      name: 'Preview row title',
      description: '',
      path: 'project/project_one.toml',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      pinned: false,
      archived: false,
      favorite: false,
      ownerId: undefined,
      parentProjectId: undefined,
      fields: {},
      members: [],
    }

    await expect(mutations.persistWorkspaceObject('project', row as unknown as WorkspaceObject))
      .rejects.toThrow('read-model/list rows are not persisted objects')

    expect(saveObject).not.toHaveBeenCalled()
  })

  it('rejects preview relationship values before they can be persisted', async () => {
    const saveObject = vi.fn()
    const mutations = makeMutations({
      vaultWriteCoordinator: {
        saveObject: saveObject as never,
        saveObjectMutation: saveObject,
        deleteObject: vi.fn(),
        deleteObjectMutation: vi.fn(),
        flush: vi.fn(),
        movePathMutation: movePathMutationMock(), ...fileJobMocks(),
      },
    })
    const rowLikeRecord = {
      ...project('project_one'),
      members: [{ id: 'person_one', name: 'Person One', exists: true }],
    }

    await expect(mutations.persistWorkspaceObject('project', rowLikeRecord as unknown as WorkspaceObject))
      .rejects.toThrow('field "members" must contain canonical object ids')

    expect(saveObject).not.toHaveBeenCalled()
  })

  it('does not let an older save completion clear a newer draft', async () => {
    const draftFields = makeState<Record<string, Record<string, unknown>>>({ project_one: { name: 'first' } })
    const saveResolvers: Array<() => void> = []
    const mutations = makeMutations({
      vaultWriteCoordinator: {
        saveObject: vi.fn(async () => {
          await new Promise<void>((resolve) => saveResolvers.push(resolve))
          return { path: 'project/project_one.toml', content: '' }
        }),
        saveObjectMutation: saveMutationMock(async () => {
          await new Promise<void>((resolve) => saveResolvers.push(resolve))
        }),
        deleteObject: vi.fn(),
        deleteObjectMutation: deleteMutationMock(),
        flush: vi.fn(),
        movePathMutation: movePathMutationMock(), ...fileJobMocks(),
      },
      setObjectFieldDrafts: draftFields.set,
      objectFieldDraftsRef: { get current() { return draftFields.value }, set current(next) { draftFields.set(next) } },
    })

    const firstSave = mutations.persistWorkspaceObject('project', project('project_one'))
    await Promise.resolve()
    draftFields.set({ project_one: { name: 'second' } })
    const secondSave = mutations.persistWorkspaceObject('project', { ...project('project_one'), name: 'second' })
    await Promise.resolve()

    saveResolvers[1]?.()
    await secondSave
    expect(draftFields.value).toEqual({})

    saveResolvers[0]?.()
    await firstSave
    expect(draftFields.value).toEqual({})
  })

  it('keeps draft fields changed after a save starts', async () => {
    const draftFields = makeState<Record<string, Record<string, unknown>>>({ project_one: { name: 'saved', description: 'saved description' } })
    let releaseSave: (() => void) | undefined
    const mutations = makeMutations({
      vaultWriteCoordinator: {
        saveObject: vi.fn(async () => {
          await new Promise<void>((resolve) => {
            releaseSave = resolve
          })
          return { path: 'project/project_one.toml', content: '' }
        }),
        saveObjectMutation: saveMutationMock(async () => {
          await new Promise<void>((resolve) => {
            releaseSave = resolve
          })
        }),
        deleteObject: vi.fn(),
        deleteObjectMutation: deleteMutationMock(),
        flush: vi.fn(),
        movePathMutation: movePathMutationMock(), ...fileJobMocks(),
      },
      setObjectFieldDrafts: draftFields.set,
      objectFieldDraftsRef: { get current() { return draftFields.value }, set current(next) { draftFields.set(next) } },
    })

    const save = mutations.persistWorkspaceObject('project', { ...project('project_one'), name: 'saved', description: 'saved description' })
    await Promise.resolve()
    draftFields.set({ project_one: { name: 'newer', description: 'saved description' } })

    releaseSave?.()
    await save

    expect(draftFields.value).toEqual({ project_one: { name: 'newer' } })
  })

})

// Mutation-testing gaps (npm run test:mutation -- --only save-boundary): what a
// completed save clears, and what a failed one reports.
describe('workspace object mutations — save bookkeeping', () => {
  const temp = useTempDirs('poutine-locked-save-')

  function coordinator(saveObjectMutation = saveMutationMock()) {
    return { saveObject: vi.fn(), saveObjectMutation, deleteObject: vi.fn(), deleteObjectMutation: deleteMutationMock(), flush: vi.fn(), movePathMutation: movePathMutationMock(), ...fileJobMocks() }
  }

  // A draft left behind would hide a later change to the file, and read as an edit to undo it.
  it.each([
    { kind: 'task', drafts: { recurrence: 'weekly', assignees: ['person_a'], assigneeTeams: ['team_a'], tags: ['home'], projectId: 'project_a', parentTaskId: 'task_p', transcriptId: 'transcript_a' }, saved: { recurrence: 'weekly', assignees: ['person_a'], assigneeTeams: ['team_a'], tags: ['home'], projectId: 'project_a', parentTaskId: 'task_p', transcriptId: 'transcript_a' } },
    { kind: 'task', drafts: { dueDate: '', tags: [], projectId: '' }, saved: { dueDate: undefined } },
    { kind: 'note', drafts: { taskId: 'task_a', projectId: 'project_a', people: ['person_a'], tags: ['home'] }, saved: { taskId: 'task_a', projectId: 'project_a', people: ['person_a'], tags: ['home'] } },
    { kind: 'note', drafts: { taskId: '', projectId: '', tags: [] }, saved: { taskId: undefined, projectId: undefined, tags: undefined } },
    { kind: 'transcript', drafts: { speechSegments: { rec1: 3 } }, saved: { speechSegments: { rec1: 3 } } },
    { kind: 'source', drafts: { projectId: 'project_a' }, saved: { projectId: 'project_a' } },
    { kind: 'paper', drafts: { projectId: 'project_a', layout: 'freeform' }, saved: { projectId: 'project_a', layout: 'freeform' } },
    { kind: 'project', drafts: { ownerId: 'person_a', parentProjectId: 'project_p', members: ['person_a'] }, saved: { ownerId: 'person_a', parentProjectId: 'project_p', members: ['person_a'] } },
    { kind: 'card', drafts: { tags: ['home'], sourceAnchor: 'section 2', buriedUntil: '2026-02-03' }, saved: { tags: ['home'], sourceAnchor: 'section 2', buriedUntil: '2026-02-03' } },
    { kind: 'routine', drafts: { reads: ['tasks'], runRequestedAt: '2026-02-03T04:05:06.000Z', model: 'm', actionType: 'prompt', writeApproval: 'deny', missedRun: 'skip' }, saved: { reads: ['tasks'], runRequestedAt: '2026-02-03T04:05:06.000Z', model: 'm', actionType: 'prompt', writeApproval: 'deny', missedRun: 'skip' } },
  ] as const)('clears the $kind drafts a save wrote: $drafts', async ({ kind, drafts, saved }) => {
    const id = `${kind}_one`
    const draftFields = makeState<Record<string, Record<string, unknown>>>({ [id]: { ...drafts } })
    const mutations = makeMutations({
      persistedObjectIdsRef: { current: new Set([id]) },
      vaultWriteCoordinator: coordinator(),
      setObjectFieldDrafts: draftFields.set,
      objectFieldDraftsRef: { get current() { return draftFields.value }, set current(next) { draftFields.set(next) } },
    })

    await mutations.persistWorkspaceObject(kind, { ...recordFixture(kind, { id }), ...saved } as WorkspaceObject)

    expect(draftFields.value).toEqual({})
  })

  it('keeps a speechSegments draft the save did not write, so a journal marker typed during the save survives', async () => {
    const draftFields = makeState<Record<string, Record<string, unknown>>>({ transcript_one: { speechSegments: { rec1: 4 } } })
    const mutations = makeMutations({
      persistedObjectIdsRef: { current: new Set(['transcript_one']) },
      vaultWriteCoordinator: coordinator(),
      setObjectFieldDrafts: draftFields.set,
      objectFieldDraftsRef: { get current() { return draftFields.value }, set current(next) { draftFields.set(next) } },
    })

    await mutations.persistWorkspaceObject('transcript', { ...recordFixture('transcript', { id: 'transcript_one' }), speechSegments: { rec1: 3 } } as WorkspaceObject)

    expect(draftFields.value).toEqual({ transcript_one: { speechSegments: { rec1: 4 } } })
  })

  it('keeps a draft that is not the saved value: a shorter list, fewer keys, a key the file lacks, text left out, or an array where the file has text', async () => {
    const draftFields = makeState<Record<string, Record<string, unknown>>>({
      task_one: { dueDate: '2026-02-03', tags: ['home'], projectId: [] },
      transcript_one: { speechSegments: { rec1: 3 } },
      transcript_two: { speechSegments: { rec1: 3, ghost: undefined } },
    })
    const mutations = makeMutations({
      persistedObjectIdsRef: { current: new Set(['task_one', 'transcript_one', 'transcript_two']) },
      vaultWriteCoordinator: coordinator(),
      setObjectFieldDrafts: draftFields.set,
      objectFieldDraftsRef: { get current() { return draftFields.value }, set current(next) { draftFields.set(next) } },
    })

    await mutations.persistWorkspaceObject('task', { ...recordFixture('task', { id: 'task_one' }), dueDate: undefined, tags: ['home', 'work'], projectId: '' } as WorkspaceObject)
    await mutations.persistWorkspaceObject('transcript', { ...recordFixture('transcript', { id: 'transcript_one' }), speechSegments: { rec1: 3, rec2: 4 } } as WorkspaceObject)
    await mutations.persistWorkspaceObject('transcript', { ...recordFixture('transcript', { id: 'transcript_two' }), speechSegments: { rec1: 3, rec2: 4 } } as WorkspaceObject)

    expect(draftFields.value).toEqual({
      task_one: { dueDate: '2026-02-03', tags: ['home'], projectId: [] },
      transcript_one: { speechSegments: { rec1: 3 } },
      transcript_two: { speechSegments: { rec1: 3, ghost: undefined } },
    })
  })

  it('clears only the draft fields the save wrote, and keeps drafts it did not', async () => {
    const draftFields = makeState<Record<string, Record<string, unknown>>>({
      project_one: { name: 'saved', description: 'typed but not saved', pinned: true },
    })
    const mutations = makeMutations({
      persistedObjectIdsRef: { current: new Set(['project_one']) },
      vaultWriteCoordinator: coordinator(),
      setObjectFieldDrafts: draftFields.set,
      objectFieldDraftsRef: { get current() { return draftFields.value }, set current(next) { draftFields.set(next) } },
    })

    await mutations.persistWorkspaceObject('project', { ...project('project_one'), name: 'saved', pinned: true })

    expect(draftFields.value).toEqual({ project_one: { description: 'typed but not saved', pinned: true } })
  })

  it('marks a created object persisted, so its next save is an update', async () => {
    const saveObjectMutation = saveMutationMock()
    const persistedIds = makeState<Set<string>>(new Set())
    const objects = makeState<WorkspaceObject[]>([])
    const mutations = makeMutations({
      vaultWriteCoordinator: coordinator(saveObjectMutation),
      setPersistedObjectIds: persistedIds.set,
      ...makeMutationRefs(objects, persistedIds),
    })

    const hints = createLocalObjectMergeHints()
    await makeMutations({ vaultWriteCoordinator: coordinator(), localObjectMergeHintsRef: { current: hints } }).persistWorkspaceObject('project', project('project_hint'))
    expect(hints.writes.get('project_hint')?.confirmedAtMs).toEqual(expect.any(Number))

    await mutations.persistWorkspaceObject('project', project('project_new'))
    expect(persistedIds.value.has('project_new')).toBe(true)
    await mutations.persistWorkspaceObject('project', { ...project('project_new'), name: 'renamed' })

    expect(saveObjectMutation.mock.calls.map((call) => (call as unknown[])[4])).toEqual([{ createOnly: true }, undefined])
  })

  it('reports a failure that is not an Error with a generic message, and none when asked for no error path', async () => {
    const showAppError = vi.fn()
    const failing = saveMutationMock(async () => {
      throw 'offline' as unknown as Error
    })
    const mutations = makeMutations({ vaultWriteCoordinator: coordinator(failing), showAppError })

    await expect(mutations.persistWorkspaceObject('project', project('project_one'))).rejects.toBe('offline')
    expect(showAppError).toHaveBeenLastCalledWith(shownAppError({ path: 'project/project_one.toml', message: 'Unable to save project.' }), { supersedes: 'save' })

    showAppError.mockClear()
    await expect(mutations.persistWorkspaceObject('project', project('project_one'), '')).rejects.toBe('offline')
    expect(showAppError).not.toHaveBeenCalled()
  })

  // A real lock on the temp file this test creates: chflags uchg on macOS, a read-only mode on Linux (chattr +i needs
  // an administrator). The rename seam is installed as well. The lock is cleared before the test returns.
  itOnOs(['darwin', 'linux'], 'locks the file with chflags or a read-only mode')('keeps the previous bytes, shows the permission error, and leaves the draft dirty when the file is locked', async () => {
    const file = join(temp.make(), 'project_one.toml')
    writeFileSync(file, 'old\n')
    const renames: string[] = []
    installRenameForTests(() => {
      renames.push('publish')
      const error = new Error('simulated lock') as NodeJS.ErrnoException
      error.code = 'EPERM'
      throw error
    })
    const draftFields = makeState<Record<string, Record<string, unknown>>>({ project_one: { name: 'edited' } })
    const showAppError = vi.fn()
    const saveObjectMutation = vi.fn(async () => {
      await writeVaultFileDurably(file, 'new\n', { wait: () => {} })
      return mutationResult({ objectId: 'project_one' })
    })
    const mutations = makeMutations({
      persistedObjectIdsRef: { current: new Set(['project_one']) },
      showAppError,
      setObjectFieldDrafts: draftFields.set,
      objectFieldDraftsRef: { get current() { return draftFields.value }, set current(next) { draftFields.set(next) } },
      vaultWriteCoordinator: coordinator(saveObjectMutation),
    })
    try {
      if (process.platform === 'darwin') {
        const flagged = spawnSync('/usr/bin/chflags', ['uchg', file], { encoding: 'utf8' })
        expect(flagged.status, flagged.stderr).toBe(0)
      } else chmodSync(file, 0o444)
      const code = process.platform === 'darwin' ? 'EPERM' : 'EACCES'
      await expect(mutations.persistWorkspaceObject('project', { ...project('project_one'), name: 'edited' })).rejects.toMatchObject({ code })
      expect(readFileSync(file, 'utf8')).toBe('old\n')
      expect(showAppError).toHaveBeenCalledWith(shownAppError({
        path: 'project/project_one.toml',
        message: `Poutine is not allowed to write this file, so this change was not saved. The file on disk was not changed. Check the permissions of the file and its folder (in the file manager: Get Info on a Mac, Properties on Windows), then make the change again. (${code})`,
      }), { supersedes: 'save' })
      expect(draftFields.value).toEqual({ project_one: { name: 'edited' } })
      expect(renames).toEqual([])
    } finally {
      installRenameForTests(null)
      if (process.platform === 'darwin') spawnSync('/usr/bin/chflags', ['nouchg', file], { encoding: 'utf8' })
      else chmodSync(file, 0o644)
    }
  })
})

describe('optimistic in-app updates never reach the read model (STORE-2)', () => {
  it('an in-app update adds no index rows: rows come only from the written file', async () => {
    const vault = createTestVault()
    vault.installElectronApi()
    await vault.rebuildIndex()
    const mutations = makeMutations({ vaultPath: vault.root })

    // The save's optimistic in-app update (objectMutationCoordinator → upsertWorkspaceObject).
    mutations.upsertWorkspaceObject(project('project_unsaved'))
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(await deviceIndexIds(vault.root, 'project')).not.toContain('project_unsaved')
  })

})

// KIND-2: the kind of an object id comes from the kind config, so every kind's saved copy
// replaces the repository's cached one (an open panel shows what was saved, and a later
// save starts from it), and every kind's delete drops its cached copy and marks the delete.
describe('workspace object mutations — every kind', () => {
  it.each(objectKinds)('%s: an upsert caches the saved copy and a removal invalidates it and marks the delete', (kind) => {
    const record = createBlankObjectRecord(kind)
    const objectRepository = { cacheObject: vi.fn(), invalidate: vi.fn() }
    const hints = createLocalObjectMergeHints()
    const objects = makeState<WorkspaceObject[]>([])
    const persisted = makeState(new Set<string>())
    const mutations = makeMutations({
      objectRepository,
      localObjectMergeHintsRef: { current: hints },
      setWorkspaceObjects: objects.set,
      setPersistedObjectIds: persisted.set,
      ...makeMutationRefs(objects, persisted),
    })

    mutations.upsertWorkspaceObject(record)
    expect(objectRepository.cacheObject).toHaveBeenCalledWith(kind, record)

    mutations.removeWorkspaceObjectFromState(record.id)
    expect(objectRepository.invalidate).toHaveBeenCalledWith(kind, record.id)
    expect(hints.deletes.has(record.id)).toBe(true)
    expect(objectDeletedLocally(hints, record.id, '')).toBe(false)
  })
})

// The delete undo needs the deleted object: the coordinator removes it from state before the
// delete runs, and a list row's delete may name an object the window never loaded.

describe('workspace object mutations — saves end the field-undo session', () => {
  it('ends the field-undo session when a save lands, under the draft key (FR75)', async () => {
    const finish = vi.spyOn(fieldUndoSession, 'finishFieldUndoSession').mockImplementation(() => {})
    const persisted = makeState(new Set(['project_one', 'person_one', 'task_one']))
    const mutations = makeMutations({
      setPersistedObjectIds: persisted.set,
      persistedObjectIdsRef: { current: persisted.value },
    })
    try {
      await mutations.persistWorkspaceObject('project', project('project_one'))
      await mutations.persistWorkspaceObject('person', createBlankObjectRecord('person', { id: 'person_one' }))
      await mutations.persistWorkspaceObject('task', createBlankObjectRecord('task', { id: 'task_one' }))
      expect(finish).toHaveBeenCalledWith('project_one')
      expect(finish).toHaveBeenCalledWith('person_one')
      expect(finish).toHaveBeenCalledWith('task_one')
    } finally {
      finish.mockRestore()
    }
  })

})
