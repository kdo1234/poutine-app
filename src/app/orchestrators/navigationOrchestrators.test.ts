// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makeOpenNamedObjectDraft, makeOpenObjectReference, type MakeOpenObjectReferenceDeps } from './navigationOrchestrators'
import { projectDraftModel } from '../projectPanelModel'
import { personDraftModel } from '../personPanelModel'
import { makePersonOrchestrators, type PersonOrchestratorContext } from './personOrchestrators'
import { unavailableReferenceResolution } from '../../test/referenceResolutionFixtures'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { testReadModelView } from '../../test/readModelTestClient'
import { personRecordFixture } from '../../test/recordFixtures'
import type { WorkspacePanel } from '../types'
import { at } from '../../test/at'
import { projectAppHooks } from '../kindHooks/project.app'
import { personAppHooks } from '../kindHooks/person.app'
import type { KindActions } from '../kindHooks/kindHooks'
import type { ProjectHookContext } from '../kindHooks/project.app'
import type { PersonHookContext } from '../kindHooks/person.app'

/** The two kinds' declared `openNamedDraft` hooks, bound to a hook context as the shell binds them. */
function draftActions(ctx: object): KindActions {
  return {
    project: { openNamedDraft: (mode: undefined) => projectAppHooks.openNamedDraft(mode, ctx as ProjectHookContext) },
    person: { openNamedDraft: (mode: undefined) => personAppHooks.openNamedDraft(mode, ctx as PersonHookContext) },
  } as unknown as KindActions
}


function deps(overrides: Partial<MakeOpenObjectReferenceDeps> = {}): MakeOpenObjectReferenceDeps {
  const opener = () => vi.fn()
  return {
    records: {
      person: [],
      project: [],
      transcript: [],
      paper: [],
      source: [],
    }, tasks: [], notes: [],
    chatRowsFor: () => [],
    openDay: opener(), openChat: opener(), openObjectKind: opener(),
    ...overrides,
  }
}

describe('makeOpenObjectReference honours the opener vaultId (M2)', () => {
  it('opens in the window when the reference names the primary vault or no vault', () => {
    const input = deps({ sessionVaultId: 'vault_personal', openInVault: vi.fn() })
    const open = makeOpenObjectReference(input)
    open({ kind: 'task', id: 'task_a', vaultId: 'vault_personal' })
    open({ kind: 'task', id: 'task_b' })
    expect(input.openObjectKind).toHaveBeenCalledTimes(2)
    expect(input.openInVault).not.toHaveBeenCalled()
  })

  it('routes a reference owned by another mounted vault through openInVault', () => {
    const input = deps({ sessionVaultId: 'vault_personal', openInVault: vi.fn() })
    makeOpenObjectReference(input)({ kind: 'note', id: 'note_w', vaultId: 'vault_work', mode: 'new-group' })
    expect(input.openObjectKind).not.toHaveBeenCalled()
    expect(input.openInVault).toHaveBeenCalledWith('vault_work', { kind: 'note', id: 'note_w', mode: 'new-group' })
  })

  it('opens a merged-away person as the survivor, and does not rewrite another vault (FR74)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [
      personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example', mergedIds: ['person_old'] }),
    ] })
    const input = deps({ readModel: testReadModelView(index), sessionVaultId: 'vault_personal', openInVault: vi.fn() })
    const open = makeOpenObjectReference(input)
    open('person_old')
    open({ kind: 'task', id: 'task_a' })
    open({ kind: 'person', id: 'person_old', vaultId: 'vault_work' })
    expect(input.openObjectKind).toHaveBeenCalledTimes(2)
    expect(input.openObjectKind).toHaveBeenCalledWith('person', 'person_alex', undefined)
    expect(input.openObjectKind).toHaveBeenCalledWith('task', 'task_a', undefined)
    expect(input.openInVault).toHaveBeenCalledWith('vault_work', { kind: 'person', id: 'person_old' })
  })
})

describe('makeOpenNamedObjectDraft (APP-2)', () => {
  it('opens nothing before the workspace is ready, ahead of the kind hook', () => {
    const openNamedDraft = vi.fn(() => 'project_x')
    const actions = { project: { openNamedDraft }, person: { openNamedDraft } } as unknown as KindActions
    expect(makeOpenNamedObjectDraft({ workspaceReady: false, kindActions: actions })('project')).toBe('')
    expect(openNamedDraft).not.toHaveBeenCalled()
    expect(makeOpenNamedObjectDraft({ workspaceReady: true, kindActions: actions })('person')).toBe('project_x')
  })

  it('two New project panels keep separate drafts', () => {
    const drafts: Record<string, Record<string, unknown>> = {}
    const patchDrafts = (key: string, fields: Record<string, unknown>) => { drafts[key] = { ...drafts[key], ...fields } }
    const panels: Extract<WorkspacePanel, { type: 'project' }>[] = []
    const openNamedObjectDraft = makeOpenNamedObjectDraft({
      workspaceReady: true,
      kindActions: draftActions({
        sessionVaultId: 'vault_test',
        chatContextPersonId: '',
        setObjectSaveErrors: vi.fn(),
        patchDrafts,
        clearSelectedObjectId: vi.fn(),
        openObjectPanel: (panel: Extract<WorkspacePanel, { type: 'project' }>) => { panels.push(panel) },
      }),
    })
    // What the open project panel reads and writes: its draft model, keyed by its panel's project id.
    const draftOf = (panel: Extract<WorkspacePanel, { type: 'project' }>) => projectDraftModel(panel.projectId, '', {
      existingProject: undefined,
      references: unavailableReferenceResolution(),
      projectNameAvailability: () => 'available',
      draftField: <T,>(key: string, field: string, fallback: T) => (drafts[key]?.[field] as T | undefined) ?? fallback,
      projectParticipantIdsFor: () => [],
    })

    const firstId = openNamedObjectDraft('project')
    patchDrafts(draftOf(at(panels, 0)).key, { name: 'Alpha', description: 'First project' })
    const secondId = openNamedObjectDraft('project')
    patchDrafts(draftOf(at(panels, 1)).key, { name: 'Beta' })

    expect(panels).toHaveLength(2)
    expect(firstId).toBe(at(panels, 0).projectId)
    expect(secondId).toBe(at(panels, 1).projectId)
    expect(firstId).not.toBe(secondId)
    expect(draftOf(at(panels, 0))).toMatchObject({ key: firstId, name: 'Alpha', description: 'First project' })
    expect(draftOf(at(panels, 1))).toMatchObject({ key: secondId, name: 'Beta', description: '' })
    expect(drafts['']).toBeUndefined()
  })

  it('a second New person never wipes the first one\'s unsaved draft (provisional ids)', async () => {
    const drafts: Record<string, Record<string, unknown>> = {}
    const patchDrafts = (key: string, fields: Record<string, unknown>) => { drafts[key] = { ...drafts[key], ...fields } }
    const panels: Extract<WorkspacePanel, { type: 'person' }>[] = []
    const openObjectPanel = (panel: Exclude<WorkspacePanel, { type: 'list' }>) => { if (panel.type === 'person') panels.push(panel) }
    const draftOf = (panel: Extract<WorkspacePanel, { type: 'person' }>) => personDraftModel(panel.personId, {
      existingPerson: undefined,
      draftField: <T,>(key: string, field: string, fallback: T) => (drafts[key]?.[field] as T | undefined) ?? fallback,
    })
    const openNamedObjectDraft = makeOpenNamedObjectDraft({
      workspaceReady: true,
      kindActions: draftActions({ sessionVaultId: 'vault_test', setObjectSaveErrors: vi.fn(), patchDrafts, clearSelectedObjectId: vi.fn(), openObjectPanel }),
    })

    const firstId = openNamedObjectDraft('person')
    patchDrafts(draftOf(at(panels, 0)).key, { firstName: 'Mary Ann', lastName: 'Kim' })
    const secondId = openNamedObjectDraft('person')
    expect(firstId).toMatch(/^person_[a-z0-9]{8}$/)
    expect(secondId).toBe(at(panels, 1).personId)
    expect(firstId).not.toBe(secondId)
    expect(at(panels, 0).id).toBe(`person:${firstId}`)
    expect(draftOf(at(panels, 0))).toMatchObject({ firstName: 'Mary Ann', lastName: 'Kim' })
    expect(draftOf(at(panels, 1))).toMatchObject({ firstName: '', lastName: '' })

    // The person list's New button opens its own provisional panel too.
    const { personCreateFromButton } = makePersonOrchestrators({
      workspaceReady: true, sessionVaultId: 'vault_test', patchDrafts, setObjectSaveErrors: vi.fn(), clearSelectedObjectId: vi.fn(), openObjectPanel,
    } as unknown as PersonOrchestratorContext)
    personCreateFromButton()
    expect(panels).toHaveLength(3)
    expect(at(panels, 2).personId).not.toBe('')
    expect(draftOf(at(panels, 0))).toMatchObject({ firstName: 'Mary Ann', lastName: 'Kim' })
    expect(drafts['']).toBeUndefined()
  })
})
