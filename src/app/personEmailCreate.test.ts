// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makeRenamePerson, type RenamePersonContext } from './orchestrators/personOrchestrators'
import { emailHolderIdFromReadModel } from './personReferenceReadModel'
import { createPendingTargetStore } from './pendingReferenceTargets'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../components/panelComposition'
import type { PersonRecord } from '../domain/types'
import type { ObjectMutationReport, SaveManyRequest } from './objectMutationCoordinator'
import type { PersonFileRead } from './objectWriteLoad'
import { failedObjectMutationReport, okObjectMutationReport } from '../test/objectMutationReportFixtures'
import { emailBornPersonId } from '../domain/personEmailBornId'
import { at } from '../test/at';

// READ-2 / READ-3: adding a person by email asks who holds the address; an unknown answer
// refuses, an email-born file that already exists is the person (updated, never an
// "already exists" error), and two windows adding one address converge on one file.

const vaultId = 'vault_9f2c1a7e'
const email = 'alex.kim@example.com'
const bornId = emailBornPersonId(email, vaultId)

function bornPerson(overrides: Partial<PersonRecord> = {}): PersonRecord {
  return { id: bornId, firstName: 'Alex', lastName: 'Kim', emails: [email], primaryEmail: email, favorite: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...overrides }
}

function context(overrides: Partial<RenamePersonContext> = {}) {
  const files = new Map<string, PersonRecord>()
  const target = { kind: 'task' as const, recordId: 'task_1', field: 'assignees', draftKey: 'task_1', people: [] }
  const pendingPeopleArrayPersonTargets = createPendingTargetStore<PeopleFieldTarget>()
  pendingPeopleArrayPersonTargets.set('person:', target)
  const saveManyObjectMutations = vi.fn(async (request: SaveManyRequest): Promise<ObjectMutationReport> => {
    for (const mutation of request.mutations) {
      if (mutation.type !== 'save') continue
      if (mutation.createOnly && files.has(mutation.object.id)) return failedObjectMutationReport({ kind: 'person', objectId: mutation.object.id, message: 'Cannot create: a person with this id already exists.', source: 'orchestrator', path: `person/${mutation.object.id}.toml` })
      files.set(mutation.object.id, mutation.object as PersonRecord)
    }
    return okObjectMutationReport()
  })
  const ctx = {
    workspaceReady: true,
    vaultPath: '/vault',
    vaultId,
    personRecords: [],
    setObjectSaveErrors: vi.fn(),
    showAppError: vi.fn(),
    draftField: <T,>(_key: string, _field: string, fallback: T) => fallback,
    clearObjectEditorState: vi.fn(),
    clearDraft: vi.fn(),
    setSelectedObjectId: vi.fn(),
    setActiveWorkspaceTabId: vi.fn(),
    setActiveRightWorkspaceTabIds: vi.fn(),
    setFocusedWorkspacePanelId: vi.fn(),
    setRightWorkspaceTabGroups: vi.fn(),
    setWorkspacePanels: vi.fn(),
    saveManyObjectMutations,
    pendingPeopleArrayPersonTargets,
    addPeopleToField: vi.fn(),
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    patchDraft: vi.fn(),
    emailHolderId: vi.fn(async () => '' as string | null),
    loadPerson: vi.fn(async (id: string): Promise<PersonFileRead> => {
      const person = files.get(id)
      return person ? { status: 'loaded', person } : { status: 'missing' }
    }),
    unusedObjectId: async (_kind: string, mint: () => string) => mint(),
    ...overrides,
  } as RenamePersonContext
  return { ctx, files, saveManyObjectMutations, target }
}

const settle = async () => {
  for (let index = 0; index < 6; index += 1) await Promise.resolve()
}

describe('adding a person by email', () => {
  it('reads an unavailable email index as unknown, never as "nobody holds it"', () => {
    expect(emailHolderIdFromReadModel(null, email)).toBeNull()
  })

  it('refuses with the unavailable message when the holder lookup can\'t answer (READ-2)', async () => {
    const { ctx, saveManyObjectMutations } = context({ emailHolderId: vi.fn(async () => null) })
    expect(await makeRenamePerson(ctx)({ firstName: 'Alex.Kim@Example.com' })).toBe(false)
    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    const update = at(vi.mocked(ctx.setObjectSaveErrors).mock.calls, 0)[0]
    const errors = update({})
    expect(Object.keys(errors)).toEqual([''])
    expect(errors['']).toMatch(/^Couldn't save this person\. Poutine couldn't check whether someone already has this email address/u)
  })

  it('attaches to the email-born person whose file exists while the index lags (no "already exists" error)', async () => {
    const { ctx, files, saveManyObjectMutations, target } = context()
    files.set(bornId, bornPerson())
    expect(await makeRenamePerson(ctx)({ firstName: 'Alex.Kim@Example.com' })).toBe(`person:${bornId}`)
    await settle()
    expect(saveManyObjectMutations.mock.calls.flatMap(([request]) => request.mutations).filter((mutation) => mutation.type === 'save' && mutation.createOnly)).toEqual([])
    expect(ctx.showAppError).not.toHaveBeenCalled()
    expect(ctx.addPeopleToField).toHaveBeenCalledWith(target, bornId)
    expect(files.get(bornId)).toMatchObject({ firstName: 'Alex', lastName: 'Kim' })
  })

  it('adds the address back to an email-born person whose primary email changed', async () => {
    const { ctx, files } = context()
    files.set(bornId, bornPerson({ emails: ['alex@new.io'], primaryEmail: 'alex@new.io' }))
    expect(await makeRenamePerson(ctx)({ firstName: email })).toBe(`person:${bornId}`)
    await settle()
    expect(files.get(bornId)).toMatchObject({ firstName: 'Alex', primaryEmail: 'alex@new.io', emails: ['alex@new.io', email] })
  })

  it('two windows adding the same address converge on one person, with no error', async () => {
    const { ctx, files, target } = context()
    let reads = 0
    // The other window's create lands between this window's read and its create.
    ctx.loadPerson = vi.fn(async (id: string): Promise<PersonFileRead> => {
      reads += 1
      if (reads === 1) {
        files.set(id, bornPerson({ firstName: 'Second', lastName: 'Other' }))
        return { status: 'missing' }
      }
      const person = files.get(id)
      return person ? { status: 'loaded', person } : { status: 'missing' }
    })
    expect(await makeRenamePerson(ctx)({ firstName: email })).toBe(`person:${bornId}`)
    await settle()
    expect(ctx.showAppError).not.toHaveBeenCalled()
    expect(files.get(bornId)).toMatchObject({ firstName: 'Second', lastName: 'Other' })
    expect(ctx.addPeopleToField).toHaveBeenCalledWith(target, bornId)
  })
})
