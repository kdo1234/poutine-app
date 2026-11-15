// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock(import('../services/vaultFileRead'), async (importOriginal) => ({ ...(await importOriginal()), readVaultFile: vi.fn() }))
vi.mock(import('../services/runtimeDiagnostics'), async (importOriginal) => ({ ...(await importOriginal()), recordRuntimeDiagnostic: vi.fn() }))
import { okReport, personRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { fakeObjectRepository, type FakeObjectRepositoryOptions, type FakeRepositoryEntry } from '../test/fakeObjectRepository'
import type { SaveManyRequest } from './objectMutationCoordinator'
import { runPersonMergeConvergence, runPersonMergeConvergenceForVault, type PersonMergeConvergenceDeps } from './personMergeConvergence'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import type { ObjectRepository } from '../services/objectRepository'
import { currentUserAfterPersonMerges } from './personCurrentUserRedirect'
import { readVaultFile } from '../services/vaultFileRead'
import { fakeReadModelReader, type FakeReadModelHandlers } from '../test/readModelTestClient'
import type { StaleMergedPersonId } from '../services/readModel/personIndex'
import type { ObjectReferrer } from '../services/readModel/objectRefs'
import { at } from '../test/at';

type ConvergenceReads = {
  staleMergedPersonIds?: (args: { limit: number }) => StaleMergedPersonId[]
  objectReferrers?: (args: { ids: readonly string[] }) => ObjectReferrer[]
  personRedirects?: (args: { ids: readonly string[] }) => Record<string, string>
}

/** A read model answering the convergence pass's reads (an absent one rejects as unavailable). */
function convergenceReadModel(reads: ConvergenceReads) {
  return fakeReadModelReader(reads as FakeReadModelHandlers)
}

/** person_b0000000 was merged into person_a0000000 (on another device); task_1 still names person_b. */
function deps(overrides: Partial<PersonMergeConvergenceDeps> = {}, objects: readonly FakeRepositoryEntry[] = [], options: FakeObjectRepositoryOptions = {}) {
  const repository = fakeObjectRepository(objects, options)
  const reads = {
    staleMergedPersonIds: vi.fn((_args: { limit: number }): StaleMergedPersonId[] => [{ mergedId: 'person_b0000000', personId: 'person_a0000000' }]),
    objectReferrers: vi.fn(({ ids }: { ids: readonly string[] }) => (ids.includes('person_b0000000') ? [{ kind: 'task', id: 'task_1' }] : [])),
    personRedirects: vi.fn(({ ids }: { ids: readonly string[] }): Record<string, string> => (ids.includes('person_b0000000') ? { person_b0000000: 'person_a0000000' } : {})),
  }
  return {
    reads,
    readModel: convergenceReadModel(reads),
    loadObject: repository.getObjectResult,
    saveManyObjectMutations: vi.fn(async (_request: SaveManyRequest) => okReport()),
    personFileAbsent: vi.fn(async (id: string) => id === 'person_b0000000'),
    ...overrides,
  } satisfies PersonMergeConvergenceDeps & { reads: ConvergenceReads }
}

const survivor = personRecordFixture({ id: 'person_a0000000', emails: ['alex@example.com'], mergedIds: ['person_b0000000'] })
const task = taskRecordFixture({ id: 'task_1', assignees: ['person_b0000000'] })

describe('runPersonMergeConvergence — never merges people (FR69)', () => {
  it('opens a vault where people share team@ and none@example.com with zero writes', async () => {
    const people = [
      personRecordFixture({ id: 'person_pa_alice', firstName: 'Ann', emails: ['ann@example.com', 'team@example.com'] }),
      personRecordFixture({ id: 'person_pa_bob', firstName: 'Bob', emails: ['bob@example.com', 'Team@example.com'], jobTitle: 'CFO' }),
      personRecordFixture({ id: 'person_pa_n1', firstName: 'Sample', lastName: 'One', emails: ['none@example.com'] }),
      personRecordFixture({ id: 'person_pa_n2', firstName: 'Sample', lastName: 'Other', emails: ['none@example.com'] }),
      personRecordFixture({ id: 'person_pa_n3', firstName: 'Sample', lastName: 'Test', emails: ['NONE@example.com'] }),
    ]
    const d = deps({
      readModel: convergenceReadModel({ staleMergedPersonIds: () => [], objectReferrers: () => [], personRedirects: () => ({}) }),
      personFileAbsent: vi.fn(async () => false),
    }, people)
    expect(await runPersonMergeConvergence(d)).toEqual({})
    expect(d.saveManyObjectMutations).not.toHaveBeenCalled()
    expect(d.loadObject).not.toHaveBeenCalled()
  })

  it('points a late reference at the survivor of a merge the user made, one write per file and no delete', async () => {
    const d = deps({}, [survivor, task])
    expect(await runPersonMergeConvergence(d)).toEqual({ rewritten: 1 })
    expect(at(d.reads.staleMergedPersonIds.mock.calls, 0)[0]).toEqual({ limit: 100 })
    const mutations = vi.mocked(d.saveManyObjectMutations).mock.calls.flatMap(([request]) => request.mutations)
    expect(mutations.map((mutation) => [mutation.type, mutation.object.id])).toEqual([['save', 'task_1']])
    const saved = at(mutations, 0)
    expect(saved.type === 'save' && (saved.object as { assignees: string[] }).assignees).toEqual(['person_a0000000'])
  })

  it('rewrites every late referrer in id order and keeps the object\'s own updatedAt', async () => {
    const task1 = taskRecordFixture({ id: 'task_1', assignees: ['person_b0000000'] })
    const task2 = taskRecordFixture({ id: 'task_2', assignees: ['person_m0000000'] })
    const objectReferrers = vi.fn((_args: { ids: readonly string[] }) => [
      { kind: 'task', id: 'task_2' },
      { kind: 'task', id: 'task_1' },
    ])
    const d = deps({
      readModel: convergenceReadModel({
        staleMergedPersonIds: () => [
          { mergedId: 'person_m0000000', personId: 'person_a0000000' },
          { mergedId: 'person_b0000000', personId: 'person_a0000000' },
        ],
        objectReferrers,
      }),
      personFileAbsent: vi.fn(async () => true),
    }, [survivor, task1, task2])
    expect(await runPersonMergeConvergence(d)).toEqual({ rewritten: 2 })
    expect(at(objectReferrers.mock.calls, 0)[0]).toEqual({ ids: ['person_b0000000', 'person_m0000000'] })
    const request = at(vi.mocked(d.saveManyObjectMutations).mock.calls, 0)[0]
    expect(request.source).toBe('orchestrator')
    expect(request.mutations.map((mutation) => (mutation.type === 'save' ? mutation.object.id : mutation.type))).toEqual(['task_1', 'task_2'])
    const saved = at(request.mutations, 0)
    expect(saved.type === 'save' && saved.object.updatedAt).toBe(task1.updatedAt)
  })

  it('does not save a referrer that is unchanged or whose id is not an object kind', async () => {
    const untouched = taskRecordFixture({ id: 'task_9', assignees: ['person_other'] })
    const repository = fakeObjectRepository([survivor, untouched])
    const weird = { ...taskRecordFixture({ assignees: ['person_b0000000'] }), id: 'not_a_kind' }
    const d = deps({
      readModel: convergenceReadModel({
        staleMergedPersonIds: () => [{ mergedId: 'person_b0000000', personId: 'person_a0000000' }],
        objectReferrers: () => [
          { kind: 'task', id: 'task_9' },
          { kind: 'task', id: 'not_a_kind' },
        ],
      }),
      // The file id loads; the record's own id is not a kind, so the pass skips it.
      loadObject: async (kind, id) => (id === 'not_a_kind'
        ? { status: 'loaded', kind, id, path: 'not_a_kind', object: weird, fromCache: false }
        : repository.getObjectResult(kind, id)),
    })
    expect(await runPersonMergeConvergence(d)).toEqual({})
    expect(d.saveManyObjectMutations).not.toHaveBeenCalled()
  })

  it('does not follow a stale row whose merged id is the survivor itself', async () => {
    const objectReferrers = vi.fn(() => [{ kind: 'task', id: 'task_1' }])
    const personFileAbsent = vi.fn(async () => true)
    const d = deps({
      readModel: convergenceReadModel({
        staleMergedPersonIds: () => [{ mergedId: 'person_a0000000', personId: 'person_a0000000' }],
        objectReferrers,
      }),
      personFileAbsent,
    }, [survivor, task])
    expect(await runPersonMergeConvergence(d)).toEqual({})
    expect(personFileAbsent).not.toHaveBeenCalled()
    expect(objectReferrers).not.toHaveBeenCalled()
    expect(d.saveManyObjectMutations).not.toHaveBeenCalled()
  })

  it('leaves a merged-away id alone while its person file exists (READ-3) ', async () => {
    const d = deps({ personFileAbsent: vi.fn(async () => false) }, [survivor, task])
    expect(await runPersonMergeConvergence(d)).toEqual({})
    expect(d.saveManyObjectMutations).not.toHaveBeenCalled()
  })

  // READ-2: fail closed. A rewrite that can't find or read every referrer waits for the next run.
  it('rewrites nothing when the index cannot list the referrers or one cannot be read', async () => {
    const unknown = deps({ readModel: convergenceReadModel({ staleMergedPersonIds: () => [{ mergedId: 'person_b0000000', personId: 'person_a0000000' }], personRedirects: () => ({}) }) }, [survivor, task])
    expect(await runPersonMergeConvergence(unknown)).toEqual({ deferred: 'referrers-unknown' })
    expect(unknown.saveManyObjectMutations).not.toHaveBeenCalled()
    const unreadable = deps({}, [survivor, task], { unparseable: ['task_1'] })
    expect(await runPersonMergeConvergence(unreadable)).toEqual({ deferred: 'referrers-unknown' })
    expect(unreadable.saveManyObjectMutations).not.toHaveBeenCalled()
  })

  it('fails with a clear message when the batch is not ok', async () => {
    const d = deps({ saveManyObjectMutations: vi.fn(async () => ({ ...okReport(), ok: false })) }, [survivor, task])
    await expect(runPersonMergeConvergence(d)).rejects.toThrow('Unable to point references at the merged person.')
  })

  it('fails (writing nothing) when the read model cannot list merged-away ids', async () => {
    const d = deps({ readModel: convergenceReadModel({}) }, [survivor, task])
    await expect(runPersonMergeConvergence(d)).rejects.toThrow()
    expect(d.saveManyObjectMutations).not.toHaveBeenCalled()
  })
})

describe('currentUserAfterPersonMerges', () => {
  it('follows a merge made on another device through the synced mergedIds redirect', async () => {
    const personRedirects = vi.fn(() => ({ person_old: 'person_new0000' }))
    const readModel = fakeReadModelReader({ personRedirects })
    expect(await currentUserAfterPersonMerges('person_old', readModel, () => false)).toBe('person_new0000')
    expect(personRedirects).toHaveBeenCalledWith({ ids: ['person_old'] }, 'vault_test')
    expect(await currentUserAfterPersonMerges('person_live', readModel, (id) => id === 'person_live')).toBe('')
    expect(await currentUserAfterPersonMerges('person_live', readModel, async (id) => id === 'person_live')).toBe('')
    expect(await currentUserAfterPersonMerges('', readModel, () => false)).toBe('')
    expect(await currentUserAfterPersonMerges('person_old', null, () => false)).toBe('')
  })

  it('rejects when the read model cannot answer the redirect read', async () => {
    await expect(currentUserAfterPersonMerges('person_old', fakeReadModelReader({}), () => false)).rejects.toThrow()
  })
})

describe('runPersonMergeConvergenceForVault', () => {
  it('reads referrers fresh through the repository and records the rewrite', async () => {
    const repository = fakeObjectRepository([survivor, task])
    const objectRepository = { ...repository, invalidate: vi.fn() } as ObjectRepository
    const readModel = deps().readModel
    vi.mocked(readVaultFile).mockImplementation(async (path: string) => (path.endsWith('person_b0000000.toml') ? { status: 'absent' } : { status: 'present', text: '' }) as Awaited<ReturnType<typeof readVaultFile>>)

    const result = await runPersonMergeConvergenceForVault('/vault', readModel, { objectRepository, saveManyObjectMutations: vi.fn(async () => okReport()) })

    expect(result).toEqual({ rewritten: 1 })
    expect(objectRepository.invalidate).toHaveBeenCalledWith('task', 'task_1')
    expect(recordRuntimeDiagnostic).toHaveBeenCalledWith({ category: 'vault', event: 'people_merged_references_rewritten', details: { objects: 1 } })
    expect(recordRuntimeDiagnostic).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'people_auto_merged' }))
  })

  it('does not treat a present or unreadable person file as gone', async () => {
    const readModel = deps().readModel
    for (const read of [{ status: 'unreadable' as const, message: 'busy' }, { status: 'present' as const, text: 'person' }]) {
      vi.mocked(recordRuntimeDiagnostic).mockClear()
      vi.mocked(readVaultFile).mockResolvedValue(read)
      const saveManyObjectMutations = vi.fn(async () => okReport())
      const result = await runPersonMergeConvergenceForVault('/vault', readModel, {
        objectRepository: fakeObjectRepository([survivor, task]),
        saveManyObjectMutations,
      })
      expect(result).toEqual({})
      expect(saveManyObjectMutations).not.toHaveBeenCalled()
      expect(recordRuntimeDiagnostic).not.toHaveBeenCalled()
    }
  })

  it('records a deferred convergence and not a rewrite when a referrer cannot be read', async () => {
    vi.mocked(recordRuntimeDiagnostic).mockClear()
    vi.mocked(readVaultFile).mockResolvedValue({ status: 'absent' })
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const result = await runPersonMergeConvergenceForVault('/vault', convergenceReadModel({
      staleMergedPersonIds: () => [{ mergedId: 'person_b0000000', personId: 'person_a0000000' }],
      objectReferrers: () => [{ kind: 'task', id: 'task_1' }],
    }), {
      objectRepository: fakeObjectRepository([survivor, task], { unparseable: ['task_1'] }),
      saveManyObjectMutations,
    })
    expect(result).toEqual({ deferred: 'referrers-unknown' })
    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(recordRuntimeDiagnostic).toHaveBeenCalledTimes(1)
    expect(recordRuntimeDiagnostic).toHaveBeenCalledWith({
      category: 'vault',
      event: 'people_merge_convergence_deferred',
      details: { reasonCode: 'referrers-unknown' },
    })
  })
})
