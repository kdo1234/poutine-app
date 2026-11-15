// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../../components/panelComposition'
import type { NoteRecord, ObjectKind, PersonRecord } from '../../domain/types'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import { expectMergeRequestIncludesNoteReferenceUpdate, heldMergeSteps, noteReferencingMergedObject } from '../../test/orchestratorMergeFixtures'
import type { PersonOrchestratorContext, RenamePersonContext } from './personOrchestrators'
import { makePersonOrchestrators, makeRenamePerson } from './personOrchestrators'
import type { SaveManyRequest } from '../objectMutationCoordinator'
import { at } from '../../test/at';
import { pendingSavesSettled } from '../pendingSaves'
import { shownAppError } from '../../test/shownAppError'

function person(id: string, firstName: string, lastName = ''): PersonRecord {
  return {
    id,
    firstName,
    lastName,
    favorite: false,
    pinned: false,
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
  }
}

function context(overrides: Partial<PersonOrchestratorContext> & { vaultPeople?: PersonRecord[] } = {}): PersonOrchestratorContext {
  const alex = person('person_alex', 'Alex')
  // The vault's people as fresh reads see them (by default the loaded ones).
  const vaultPeople = overrides.vaultPeople ?? overrides.personRecords ?? [alex]
  return {
    sessionVaultId: 'vault_test',
    workspaceReady: true,
    vaultPath: '/vault',
    personRecords: [alex],
    loadPersonReferrers: vi.fn(async () => []),
    loadObject: vi.fn(async (_kind: ObjectKind, id: string) => vaultPeople.find((item) => item.id === id) ?? null),
    vaultSettings: {},
    selectedObjectIds: {},
    patchDrafts: vi.fn(),
    clearDraft: vi.fn(),
    setObjectSaveErrors: vi.fn(),
    clearSelectedObjectId: vi.fn(),
    setSelectedObjectId: vi.fn(),
    openObjectPanel: vi.fn(),
    openPersonPanel: vi.fn(),
    saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
    runDeleteSet: vi.fn(async () => true),
    showAppError: vi.fn(),
    confirmMergePerson: vi.fn(async () => 'kept'),
    persistMergedVaultSettings: vi.fn(async () => undefined),
    renamePerson: vi.fn(),
    personDraftNameFields: vi.fn(() => ({})),
    // The read model's people by display name (default: the vault's people).
    ...overrides,
  }
}

describe('person orchestrators', () => {
  it('display becomes the first name of a new person panel', () => {
    const patchDrafts = vi.fn()
    const openObjectPanel = vi.fn()
    makePersonOrchestrators({
      workspaceReady: true, sessionVaultId: 'vault_test', patchDrafts, setObjectSaveErrors: vi.fn(), clearSelectedObjectId: vi.fn(), openObjectPanel,
    } as unknown as PersonOrchestratorContext).personCreateFromButton({ display: ' Mary ', mode: 'new-group' })
    expect(patchDrafts).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ firstName: 'Mary' }))
    expect(openObjectPanel).toHaveBeenCalledWith(expect.anything(), 'new-group')
  })

  it('submits person merge updates in one coordinator batch, then deletes the merged-away person as one delete operation', async () => {
    const personA = person('person_a', 'Ann')
    const personB = person('person_b', 'Bea')
    const referencingNote: NoteRecord = noteReferencingMergedObject(personB.id, 'Bea', { people: [personB.id] })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const clearDraft = vi.fn()
    const openPersonPanel = vi.fn()
    const runDeleteSet = vi.fn(async () => true)
    const ctx = context({
      personRecords: [personA, personB],
      loadPersonReferrers: vi.fn(async () => [referencingNote]),
      saveManyObjectMutations,
      runDeleteSet,
      clearDraft,
      openPersonPanel,
    })

    await makePersonOrchestrators(ctx).personMergePeople([personA.id, personB.id])

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expectMergeRequestIncludesNoteReferenceUpdate(request, referencingNote, {
      people: [personA.id],
      body: expect.stringContaining('poutine://object/person_a'),
    })
    expect(request.mutations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'save',
        kind: 'person',
        previous: personA,
        object: expect.objectContaining({ id: personA.id }),
        errorPath: 'person/person_a.toml',
      }),
      expect.objectContaining({
        type: 'save',
        kind: 'note',
        object: expect.objectContaining({ people: [personA.id] }),
      }),
    ]))
    expect(runDeleteSet).toHaveBeenCalledWith('Merged people', [{ kind: 'person', id: personB.id, title: expect.any(String) }])
    expect(openPersonPanel).toHaveBeenCalledWith(personA.id)
  })

  it('a person merge holds quit from the answer on: the batch, then the delete of the merged-away person', async () => {
    const personA = person('person_a', 'Ann')
    const personB = person('person_b', 'Bea')
    const held = heldMergeSteps()
    const ctx = context({ personRecords: [personA, personB], loadPersonReferrers: vi.fn(async () => []), confirmMergePerson: held.confirm, runDeleteSet: held.runDeleteSet })
    await held.proveQuitHeld(makePersonOrchestrators(ctx).personMergePeople([personA.id, personB.id]), personA.id)
  })

  it('an accepted Possible duplicate merges in one batch with one write per file and a provenance note, and a declined one writes nothing (FR69, FR72)', async () => {
    const casey = { ...person('person_casey', 'Casey', 'Diaz'), emails: ['casey@example.com'], primaryEmail: 'casey@example.com' }
    const cy = { ...person('person_cy', 'Cy', 'Ng'), emails: ['Casey@Example.com'], primaryEmail: 'casey@example.com' }
    const note = noteReferencingMergedObject(cy.id, 'Cy', { people: [casey.id, cy.id] })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const confirmMergePerson = vi.fn(async (): Promise<string | null> => null)
    // The referrer read also returns the two people themselves (each names the other's address).
    const runDeleteSet = vi.fn(async () => true)
    const ctx = context({ personRecords: [casey, cy], loadPersonReferrers: vi.fn(async () => [note, casey, cy]), saveManyObjectMutations, confirmMergePerson, runDeleteSet })

    await makePersonOrchestrators(ctx).personMergePeople([casey.id, cy.id])
    expect(confirmMergePerson).toHaveBeenCalledTimes(1)
    expect(saveManyObjectMutations).not.toHaveBeenCalled()

    confirmMergePerson.mockResolvedValue('kept')
    await makePersonOrchestrators(ctx).personMergePeople([casey.id, cy.id])
    expect(saveManyObjectMutations).toHaveBeenCalledTimes(1)
    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    const paths = request.mutations.map((mutation) => mutation.errorPath)
    expect(new Set(paths).size).toBe(paths.length)
    expect(runDeleteSet).toHaveBeenCalledWith('Merged people', [expect.objectContaining({ kind: 'person', id: cy.id })])
    const provenance = request.mutations.find((mutation) => mutation.type === 'save' && mutation.kind === 'note' && mutation.object.id !== note.id)
    expect(provenance?.type === 'save' && (provenance.object as NoteRecord).body).toContain('person_cy: Cy Ng')
  })

  it('merges people that are not loaded, reading them fresh', async () => {
    const personA = person('person_a', 'Ann')
    const personB = person('person_b', 'Bea')
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const runDeleteSet = vi.fn(async () => true)
    const ctx = context({ personRecords: [], vaultPeople: [personA, personB], saveManyObjectMutations, runDeleteSet })

    await makePersonOrchestrators(ctx).personMergePeople([personA.id, personB.id])

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expect(request.mutations).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'save', kind: 'person', previous: personA }),
    ]))
    expect(runDeleteSet).toHaveBeenCalledWith('Merged people', [expect.objectContaining({ kind: 'person', id: personB.id })])
  })

  it('refuses to merge when the read model cannot list the people\'s referrers', async () => {
    const personA = person('person_a', 'Ann')
    const personB = person('person_b', 'Bea')
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const showAppError = vi.fn()
    const confirmMergePerson = vi.fn(async () => 'kept')
    const ctx = context({
      personRecords: [personA, personB],
      loadPersonReferrers: vi.fn(async () => null),
      saveManyObjectMutations,
      showAppError,
      confirmMergePerson,
    })

    await makePersonOrchestrators(ctx).personMergePeople([personA.id, personB.id])

    expect(confirmMergePerson).not.toHaveBeenCalled()
    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ message: expect.stringMatching(/search index is unavailable/) }))
  })

  it('does not clean up merged-away person UI when the merged-away delete fails', async () => {
    const personA = person('person_a', 'Ann')
    const personB = person('person_b', 'Bea')
    const referencingNote: NoteRecord = noteReferencingMergedObject(personB.id, 'Bea', { people: [personB.id] })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const runDeleteSet = vi.fn(async () => false)
    const clearDraft = vi.fn()
    const openPersonPanel = vi.fn()
    const showAppError = vi.fn()
    const ctx = context({
      personRecords: [personA, personB],
      loadPersonReferrers: vi.fn(async () => [referencingNote]),
      saveManyObjectMutations,
      runDeleteSet,
      clearDraft,
      openPersonPanel,
      showAppError,
    })

    await makePersonOrchestrators(ctx).personMergePeople([personA.id, personB.id])

    expect(runDeleteSet).toHaveBeenCalledWith('Merged people', [expect.objectContaining({ kind: 'person', id: personB.id })])
    expect(clearDraft).not.toHaveBeenCalledWith(personB.id)
    expect(openPersonPanel).not.toHaveBeenCalled()
  })
})



describe('renamePerson create-if-absent', () => {
  function renameContext(overrides: Partial<RenamePersonContext>): RenamePersonContext {
    const base: Partial<RenamePersonContext> = {
      workspaceReady: true,
      personRecords: [],
      draftField: <T,>(_key: string, _field: string, fallback: T) => fallback,
      saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
      pendingPeopleArrayPersonTargets: createPendingTargetStore<PeopleFieldTarget>(),
      pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
      // The vault holds none of the candidate ids.
      unusedObjectId: async (_kind, mint) => mint(),
      ...overrides,
    }
    return new Proxy(base, {
      get(target, key: string) {
        if (!(key in target)) (target as Record<string, unknown>)[key] = vi.fn()
        return (target as Record<string, unknown>)[key]
      },
    }) as RenamePersonContext
  }

  it('saves a brand-new person with create-only so an existing file with that id is never overwritten', async () => {
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const renamePerson = makeRenamePerson(renameContext({ saveManyObjectMutations }))

    renamePerson(personSave('Alex Smith'))
    await vi.waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalled())

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expect(request.mutations).toEqual([expect.objectContaining({ type: 'save', kind: 'person', createOnly: true })])
  })

  it('a flush waits for a person panel save in flight (new and existing)', async () => {
    for (const request of [personSave('Alex Smith'), personSave('Alex Smith', 'person_alex')]) {
      let release: (report: ReturnType<typeof okObjectMutationReport>) => void = () => undefined
      const saveManyObjectMutations = vi.fn(() => new Promise<ReturnType<typeof okObjectMutationReport>>((resolve) => { release = resolve }))
      const renamePerson = makeRenamePerson(renameContext({ saveManyObjectMutations, personRecords: [person('person_alex', 'Alex')] }))
      await renamePerson(request)
      await vi.waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalled())
      let done = false
      void pendingSavesSettled().then(() => { done = true })
      for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
      expect(done).toBe(false)
      release(okObjectMutationReport())
      await pendingSavesSettled()
    }
  })

  it('updates an existing person without create-only', async () => {
    const alex = person('person_alex', 'Alex')
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const renamePerson = makeRenamePerson(renameContext({ saveManyObjectMutations, personRecords: [alex] }))

    renamePerson(personSave('Alex Smith', 'person_alex'))
    await vi.waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalled())

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    const personMutation = request.mutations.find((mutation) => mutation.kind === 'person')
    expect(personMutation).toMatchObject({ type: 'save', object: expect.objectContaining({ id: 'person_alex' }) })
    expect(personMutation).not.toHaveProperty('createOnly', true)
  })

})

/** A person panel save request holding `name` in its First/Last fields (test input). */
function personSave(name: string, personId?: string) {
  const [firstName = '', ...rest] = name.trim().split(/\s+/)
  return { ...(personId ? { personId } : {}), firstName, lastName: rest.join(' ') }
}
