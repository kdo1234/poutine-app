import { describe, expect, it, vi } from 'vitest'
import { createObjectMutationCoordinator, type ObjectMutationCoordinator } from './objectMutationCoordinator'
import { appHooks } from './kindHooks/appHooks.generated'
import { defaultAppHooks } from './kindHooks/kindDefaults'
import { bindAppHooks, type ShellHookContext } from './kindHooks/kindHooks'
import { pendingSavesSettled } from './pendingSaves'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { testReadModelReader } from '../test/readModelTestClient'
import { makeProjectPanelSave, type RenameProjectContext } from './orchestrators/projectOrchestrators'
import { makeRenamePerson, type RenamePersonContext } from './orchestrators/personOrchestrators'
import { createPendingTargetStore } from './pendingReferenceTargets'
import { makeLearnOrchestrators } from './orchestrators/learnOrchestrators'
import { personRecord, projectRecord, taskRecord, transcriptRecord } from '../test/recordFixtures'

// Plan 59 (E12): a flush (quit, a vault switch, a LAN pre-sync: `saveAllDirty`, then the write coordinator's flush) must not resolve
// before a user save's write does. The save is the real bound action over a real `createObjectMutationCoordinator`; only the
// persist (and a parent change's ancestry read) is held by the test, and a stand-in queue (what the vault write coordinator is)
// holds each write from the moment it is enqueued.
const yieldMicrotasks = async () => { for (let turn = 0; turn < 40; turn += 1) await Promise.resolve() }

function harness() {
  const queue = new Set<Promise<void>>()
  const written: string[] = []
  const writeGates: Array<() => void> = []
  const ancestryGates: Array<() => void> = []
  const coordinator: ObjectMutationCoordinator = createObjectMutationCoordinator({
    currentObjectById: () => undefined,
    upsertWorkspaceObject: () => undefined,
    removeWorkspaceObjectFromState: () => undefined,
    persistWorkspaceObject: (_kind, object) => {
      const write = new Promise<void>((resolve) => { writeGates.push(() => { written.push(object.id); resolve() }) })
      queue.add(write)
      return write
    },
    // A parent change reads the ancestry first (async): the write is enqueued only after it.
    ancestorIdsOf: () => new Promise((resolve) => { ancestryGates.push(() => resolve([])) }),
    subtreeHeightOf: async () => 0,
  })
  const flush = async () => { await pendingSavesSettled(); await Promise.all([...queue]) }
  const flushIsDone = async () => {
    let done = false
    void flush().then(() => { done = true })
    await yieldMicrotasks()
    return done
  }
  /** Lets the held reads and the held write go, in the order the save reaches them. */
  const releaseAll = async () => {
    for (let turn = 0; turn < 4; turn += 1) {
      await yieldMicrotasks()
      for (const gate of ancestryGates.splice(0)) gate()
      await yieldMicrotasks()
      for (const gate of writeGates.splice(0)) gate()
    }
  }
  return { coordinator, flush, flushIsDone, releaseAll, written }
}

async function shellOf(coordinator: ObjectMutationCoordinator, records: Record<string, unknown[]>): Promise<ShellHookContext> {
  const index = await createSqliteIndex()
  const readModel = testReadModelReader(index)
  const draftField = (_key: string, _field: string, fallback: unknown) => fallback
  const project = makeProjectPanelSave({
    workspaceReady: true, sessionVaultId: 'vault_test', vaultPath: '/vault', projectRecords: records.project as never, readModel,
    setObjectFieldDrafts: vi.fn(), objectFieldDraftsRef: { current: {} }, draftField, patchDraft: vi.fn(),
    pendingSingleReferenceTargets: { take: vi.fn(() => null), get: vi.fn(), set: vi.fn(), discard: vi.fn() },
    saveObjectMutation: coordinator.save, saveManyObjectMutations: coordinator.saveMany, showAppError: (e: unknown) => console.log('APPERR', JSON.stringify(e)),
    setObjectSaveErrors: vi.fn(), clearObjectEditorState: vi.fn(),
  } as unknown as RenameProjectContext)
  const renamePerson = makeRenamePerson({
    workspaceReady: true, personRecords: records.person as never, draftField, saveManyObjectMutations: coordinator.saveMany,
    pendingPeopleArrayPersonTargets: createPendingTargetStore(), pendingSingleReferenceTargets: createPendingTargetStore(),
    unusedObjectId: async (_kind: unknown, mint: () => string) => mint(), clearDraft: vi.fn(), clearObjectEditorState: vi.fn(),
    setObjectSaveErrors: vi.fn(), showAppError: vi.fn(), vaultId: 'vault_test',
  } as unknown as RenamePersonContext)
  const base: Record<string, unknown> = {
    readModel, vaultSettings: {}, editorStatesFor: () => ({ editorStates: { task: () => ({ valid: true }), transcript: () => ({ valid: true }) } }),
    saveProjectRecord: project.saveProjectRecord, renamePerson, personDraftNameFields: () => ({ firstName: 'Pat', lastName: 'Morgan' }),
    workspaceReady: true, sessionVaultId: 'vault_test', vaultPath: '/vault', records,
    taskRecords: records.task, personRecords: records.person, projectRecords: records.project, transcriptRecords: records.transcript,
    draftField,
    saveObjectMutation: coordinator.save, showAppError: vi.fn(),
  }
  return new Proxy(base, { get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : (target[key] = vi.fn())) }) as unknown as ShellHookContext
}

describe('a flush does not resolve before a kind save writes', () => {
  const task = taskRecord({ id: 'task_a', parentTaskId: 'task_parent' } as never)
  const person = personRecord({ id: 'person_a' })
  const project = projectRecord({ id: 'project_a', parentProjectId: 'project_parent' } as never)
  const transcript = transcriptRecord({ id: 'transcript_a' })
  const cases: Array<[string, string, string, unknown]> = [
    ['task', 'task', 'task_a', task], ['person', 'person', 'person_a', person],
    ['project', 'project', 'project_a', project], ['transcript', 'transcript', 'transcript_a', transcript],
  ]
  it.each(cases)('%s', async (kind, _k, id, record) => {
    const { coordinator, flush, flushIsDone, releaseAll, written } = harness()
    const shell = await shellOf(coordinator, { task: [task], person: [person], project: [project], transcript: [transcript] })
    const actions = bindAppHooks(appHooks, shell, defaultAppHooks) as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>
    const call = actions[kind]?.save
    if (!call) throw new Error(`no ${kind}.save`)
    const answer = call(kind === 'person' || kind === 'project' ? id : record)
    expect(await flushIsDone()).toBe(false)
    const flushed = flush()
    await releaseAll()
    await flushed
    expect(written).toEqual([id])
    await answer
  })

  it('learn (a note save outside the kind hooks)', async () => {
    const { coordinator, flush, flushIsDone, releaseAll, written } = harness()
    const learn = makeLearnOrchestrators({
      workspaceReady: true, vaultPath: '/vault', learnObjectLookups: {} as never, saveObjectMutation: coordinator.save, showAppError: vi.fn(),
    })
    const answer = learn.learnSaveConfusionNote(null, 'a confusing passage')
    expect(await flushIsDone()).toBe(false)
    const flushed = flush()
    await releaseAll()
    await flushed
    expect(written).toHaveLength(1)
    await answer
  })
  // E12 audit: a caller that calls the coordinator directly (a `void saveObjectMutation(...)` in a dock list, a tracker mirror,
  // the sandbox bridge, a native paper row) has no tracked wrapper; the coordinator itself holds the save while it reads the ancestry.
  it.each([['save'], ['saveMany']] as const)('a direct coordinator.%s with a parent change', async (method) => {
    const { coordinator, flush, flushIsDone, releaseAll, written } = harness()
    const moved = taskRecord({ id: 'task_direct', parentTaskId: 'task_parent' } as never)
    const before = taskRecord({ id: 'task_direct' } as never)
    const answer = method === 'save'
      ? coordinator.save({ kind: 'task', object: moved, previous: before, source: 'orchestrator', errorPath: 'task/task_direct.toml' })
      : coordinator.saveMany({ source: 'orchestrator', mutations: [{ type: 'save', kind: 'task', object: moved, previous: before, errorPath: 'task/task_direct.toml' }] })
    expect(await flushIsDone()).toBe(false)
    const flushed = flush()
    await releaseAll()
    await flushed
    expect(written).toEqual(['task_direct'])
    await answer
  })
})
