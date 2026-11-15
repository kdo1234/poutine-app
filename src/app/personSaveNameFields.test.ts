// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makeRenamePerson, makePersonPanelRoute, makePersonOrchestrators, type PersonOrchestratorContext, type RenamePersonContext } from './orchestrators/personOrchestrators'
import { saveWorkspacePanelDraft } from './workspacePanelDraft'
import { makePersonProjectDraftHelpers } from './personProjectDraftHelpers'
import { createPendingTargetStore } from './pendingReferenceTargets'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../components/panelComposition'
import type { PersonRecord } from '../domain/types'
import type { WorkspacePanel } from './types'
import type { SaveManyRequest } from './objectMutationCoordinator'
import { okObjectMutationReport } from '../test/objectMutationReportFixtures'

// KIND-3: a person save takes firstName / lastName from their own fields (the
// panel's drafts, else the record's), never from a display label or a re-split.

function maryAnnKim(overrides: Partial<PersonRecord> = {}): PersonRecord {
  return {
    id: 'person_maryann',
    firstName: 'Mary Ann',
    lastName: 'Kim',
    favorite: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    pinned: false,
    archived: false,
    ...overrides,
  }
}

type Drafts = Record<string, Record<string, unknown>>

function renameContext(drafts: Drafts, overrides: Partial<RenamePersonContext> = {}) {
  const saveManyObjectMutations = vi.fn(async (_request: SaveManyRequest) => okObjectMutationReport())
  const draftField = <T,>(key: string, field: string, fallback: T): T => (drafts[key]?.[field] !== undefined ? drafts[key][field] as T : fallback)
  const ctx: RenamePersonContext = {
    workspaceReady: true,
    vaultPath: '/vault',
    personRecords: [],
    setObjectSaveErrors: vi.fn(),
    showAppError: vi.fn(),
    draftField,
    clearObjectEditorState: vi.fn(),
    clearDraft: vi.fn(),
    setSelectedObjectId: vi.fn(),
    setActiveWorkspaceTabId: vi.fn(),
    setActiveRightWorkspaceTabIds: vi.fn(),
    setFocusedWorkspacePanelId: vi.fn(),
    setRightWorkspaceTabGroups: vi.fn(),
    setWorkspacePanels: vi.fn(),
    saveManyObjectMutations,
    pendingPeopleArrayPersonTargets: createPendingTargetStore<PeopleFieldTarget>(),
    addPeopleToField: vi.fn(),
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    patchDraft: vi.fn(),
    ...overrides,
  } as RenamePersonContext
  return { ctx, saveManyObjectMutations, draftField }
}

function savedPeople(saveManyObjectMutations: ReturnType<typeof renameContext>['saveManyObjectMutations']) {
  return saveManyObjectMutations.mock.calls.flatMap(([request]) => request.mutations)
    .flatMap((mutation) => (mutation.type === 'save' && mutation.kind === 'person' ? [mutation.object as PersonRecord] : []))
}

function panelFor(personId: string): Extract<WorkspacePanel, { type: 'person' }> {
  return { id: `person:${personId}`, vaultId: 'vault_test', type: 'person', personId }
}

/** Saves the person panel the way autosave and closing a panel do. */
async function autosavePanel(personId: string, drafts: Drafts, renameOverrides: Partial<RenamePersonContext>, _label: string) {
  const { ctx, saveManyObjectMutations, draftField } = renameContext(drafts, renameOverrides)
  const renamePerson = makeRenamePerson(ctx)
  await saveWorkspacePanelDraft(panelFor(personId), {
    recordForPanel: vi.fn() as never,
    save: vi.fn(),
    personPanelRoute: makePersonPanelRoute({ renamePerson, records: [], draftField }),
    projectPanelRoute: vi.fn(),
    saveById: vi.fn(),
    draftField: (key, field, fallback) => draftField(key, field, fallback),
  })
  await Promise.resolve()
  await Promise.resolve()
  return savedPeople(saveManyObjectMutations)
}

describe('person saves keep their own name fields (KIND-3)', () => {
  it('a favourite-only autosave keeps "Mary Ann" + "Kim" (no re-split of the label)', async () => {
    const person = maryAnnKim()
    const saved = await autosavePanel(person.id, { 'person_maryann': { favorite: true } }, { personRecords: [person] }, 'Mary Ann Kim')
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ id: person.id, firstName: 'Mary Ann', lastName: 'Kim', favorite: true })
  })

  it('a same-name person\'s disambiguated label never lands in lastName', async () => {
    const person = maryAnnKim({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith', emails: ['alex@x.com'], primaryEmail: 'alex@x.com' })
    const saved = await autosavePanel(person.id, { 'person_alex': { favorite: true } }, { personRecords: [person] }, 'Alex Smith <alex@x.com>')
    expect(saved[0]).toMatchObject({ firstName: 'Alex', lastName: 'Smith', favorite: true })
    const savedById = await autosavePanel(person.id, { 'person_alex': { lastName: 'Smithers' } }, { personRecords: [person] }, 'Alex Smith (person_alex)')
    expect(savedById[0]).toMatchObject({ firstName: 'Alex', lastName: 'Smithers' })
  })

  it('keeps directory-managed First/Last exactly when another field is saved', async () => {
    const person = maryAnnKim({ external: { source: 'rest', managedFields: ['firstName', 'lastName'] } })
    const saved = await autosavePanel(person.id, { 'person_maryann': { favorite: true } }, { personRecords: [person] }, 'Mary Ann Kim')
    expect(saved[0]).toMatchObject({ firstName: 'Mary Ann', lastName: 'Kim', external: { managedFields: ['firstName', 'lastName'] } })
  })

  it('saves a person whose panel is open before the index or the loaded records caught up (read from the file)', async () => {
    const person = maryAnnKim()
    const loadPerson = vi.fn(async () => ({ status: 'loaded' as const, person }))
    // The label is the id (not indexed yet) and the record is not loaded.
    const saved = await autosavePanel(person.id, { 'person_maryann': { favorite: true } }, { loadPerson }, person.id)
    expect(loadPerson).toHaveBeenCalledWith(person.id)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ id: person.id, firstName: 'Mary Ann', lastName: 'Kim', favorite: true, createdAt: person.createdAt })
  })

  it('an explicit Save keeps "Mary Ann" + "Kim"', async () => {
    const person = maryAnnKim()
    const drafts: Drafts = { 'person_maryann': { favorite: true, firstName: 'Mary Ann', lastName: 'Kim' } }
    const { ctx: renameCtx, saveManyObjectMutations, draftField } = renameContext(drafts, { personRecords: [person] })
    const helpers = makePersonProjectDraftHelpers({
      personById: new Map([[person.id, person]]),
      projectById: new Map(),
      projectReferenceLabel: (id) => id,
      draftField,
      personReferenceLabel: () => 'Mary Ann Kim',
    })
    const orchestrators = makePersonOrchestrators({
      personRecords: [person],
      renamePerson: makeRenamePerson(renameCtx),
      ...helpers,
    } as unknown as PersonOrchestratorContext)
    await orchestrators.personSave(person.id)
    await Promise.resolve()
    expect(savedPeople(saveManyObjectMutations)[0]).toMatchObject({ firstName: 'Mary Ann', lastName: 'Kim', favorite: true })
  })
})
