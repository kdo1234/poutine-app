// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeRenamePerson } from './personOrchestrators'
import { preloadEmailBornPersonIds } from '../emailBornPersonIds'
import { makeProjectPanelSave } from './projectOrchestrators'
import { blankProjectRecord } from '../kindHooks/project.save'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../../components/panelComposition'
import type { WorkspacePanel } from '../types'
import type { PersonRecord, ProjectRecord } from '../../domain/types'
import type { ObjectMutationReport, SaveManyRequest, SaveObjectRequest } from '../objectMutationCoordinator'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { fakeReadModelReader, testReadModelReader } from '../../test/readModelTestClient'
import { okReport, renameSaveFailedReport, projectRecord } from '../../test/recordFixtures'
import { shownAppError } from '../../test/shownAppError'

type RenamePersonDeps = Parameters<typeof makeRenamePerson>[0]
type RenameProjectDeps = Parameters<typeof makeProjectPanelSave>[0]

describe('rename object orchestrators', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('retargets the focused panel when an unsaved person is saved with a generated id', async () => {
    let focusedPanelId = 'person:'
    let activePanelId = 'tasks'
    let panels: WorkspacePanel[] = [
      { id: 'tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' },
    ]
    const renamePerson = makeRenamePerson(renamePersonDeps({
      setActiveWorkspaceTabId: vi.fn((updater) => { activePanelId = updater(activePanelId) }),
      setFocusedWorkspacePanelId: vi.fn((updater) => { focusedPanelId = updater(focusedPanelId) }),
      setWorkspacePanels: vi.fn((updater) => { panels = updater(panels) }),
    }))

    const panelId = await renamePerson(personSave('Alex')) as string
    const personId = panelId.slice('person:'.length)
    expect(personId).toMatch(/^person_[a-z0-9]{8}$/)

    expect(activePanelId).toBe('tasks')
    expect(focusedPanelId).toBe(panelId)
    expect(panels).toContainEqual({ id: panelId, vaultId: 'vault_test', type: 'person', personId })
  })

  it('populates the people field whose Add person opened the new-person panel (APP-2: keyed by panel id)', async () => {
    const target = { kind: 'task' as const, recordId: 'task_1', field: 'assignees', draftKey: 'task_1', people: [] }
    const otherTarget = { kind: 'task' as const, recordId: 'task_2', field: 'assignees', draftKey: 'task_2', people: [] }
    const addPeopleToField = vi.fn()
    const pendingPeopleArrayPersonTargets = createPendingTargetStore<PeopleFieldTarget>()
    pendingPeopleArrayPersonTargets.set('person:', target)
    pendingPeopleArrayPersonTargets.set('person:person_other_draft', otherTarget)
    const renamePerson = makeRenamePerson(renamePersonDeps({ pendingPeopleArrayPersonTargets, addPeopleToField }))

    const personId = (await renamePerson(personSave('Mira Stone')) as string).slice('person:'.length)
    await Promise.resolve()

    expect(addPeopleToField).toHaveBeenCalledTimes(1)
    expect(addPeopleToField).toHaveBeenCalledWith(target, personId)
    expect(pendingPeopleArrayPersonTargets.get('person:')).toBeNull()
    expect(pendingPeopleArrayPersonTargets.get('person:person_other_draft')).toBe(otherTarget)
  })

  it('populates a pending single person reference when a new person is saved', async () => {
    const patchDraft = vi.fn()
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('person:', { objectKey: 'project:project_1', recordId: 'project_1', fieldKey: 'owner', draftFieldName: 'ownerId', refKind: 'person' })
    const renamePerson = makeRenamePerson(renamePersonDeps({ pendingSingleReferenceTargets, patchDraft }))

    const personId = (await renamePerson(personSave('Mira Stone')) as string).slice('person:'.length)
    await Promise.resolve()

    expect(patchDraft).toHaveBeenCalledWith('project_1', 'ownerId', personId)
    expect(pendingSingleReferenceTargets.get('person:')).toBeNull()
  })

  it('saving an existing person fills no pending reference', async () => {
    const patchDraft = vi.fn()
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('person:', { objectKey: 'project:project_1', recordId: 'project_1', fieldKey: 'owner', draftFieldName: 'ownerId', refKind: 'person' })
    const renamePerson = makeRenamePerson(renamePersonDeps({ pendingSingleReferenceTargets, patchDraft, ...retargetedPersonPanelDeps('person_mira_stone') }))

    await renamePerson(personSave('Mira Stone', 'person_mira_stone'))
    await flushRenameBatch()

    expect(patchDraft).not.toHaveBeenCalled()
    expect(pendingSingleReferenceTargets.get('person:')).not.toBeNull()
  })

  it('does not populate pending person references when persistence fails', async () => {
    const patchDraft = vi.fn()
    const showAppError = vi.fn()
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('person:person_mira_stone', { objectKey: 'project:project_1', recordId: 'project_1', fieldKey: 'owner', draftFieldName: 'ownerId', refKind: 'person' })
    const renamePerson = makeRenamePerson(renamePersonDeps({
      showAppError,
      ...retargetedPersonPanelDeps('person_mira_stone'),
      saveManyObjectMutations: vi.fn(async () => renameSaveFailedReport('save failed', 'person', 'person_mira_stone', 'person/person_mira_stone.toml')),
      pendingSingleReferenceTargets,
      patchDraft,
    }))

    expect(await renamePerson(personSave('Mira Stone', 'person_mira_stone'))).toBe('person:person_mira_stone')
    await flushRenameBatch()

    expect(patchDraft).not.toHaveBeenCalled()
    expect(pendingSingleReferenceTargets.get('person:person_mira_stone')).not.toBeNull()
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'person/person_mira_stone.toml', message: 'save failed' }))
  })

  it('mints an opaque random id for a new person — never one derived from the name', async () => {
    const first = await renamePersonForNew('Alex Example')
    const second = await renamePersonForNew('Alex Example')
    expect(first).toMatch(/^person:person_[a-z0-9]{8}$/)
    expect(first).not.toBe('person:person_alex_example')
    expect(second).not.toBe(first)
  })

  it('keeps the provisional id a new-person panel was opened with', async () => {
    expect(await renamePersonForNew('Alex Example', 'person_prov0001')).toBe('person:person_prov0001')
  })

  it('creates a second person with the same name instead of blocking or renaming the first', async () => {
    const person = miraStonePerson()
    const saveManyObjectMutations = vi.fn(async (_request: SaveManyRequest) => okReport())
    const setObjectSaveErrors = vi.fn()
    const renamePerson = makeRenamePerson(renamePersonDeps({
      personRecords: [person],
      setObjectSaveErrors,
      saveManyObjectMutations,
    }))

    const panelId = await renamePerson(personSave('Mira Stone')) as string

    expect(panelId).not.toBe('person:person_mira_stone')
    expect(setObjectSaveErrors).not.toHaveBeenCalled()
    const saved = saveManyObjectMutations.mock.calls[0]?.[0].mutations.map((mutation) => mutation.type === 'save' ? mutation.object.id : '')
    expect(saved).toEqual([panelId.slice('person:'.length)])
  })

  it('saves the person the panel shows when another person has the same name', async () => {
    const first = miraStonePerson()
    const second: PersonRecord = { ...miraStonePerson(), id: 'person_mira0002' }
    const saveManyObjectMutations = vi.fn(async (_request: SaveManyRequest) => okReport())
    const renamePerson = makeRenamePerson(renamePersonDeps({
      personRecords: [first, second],
      ...retargetedPersonPanelDeps(second.id),
      saveManyObjectMutations,
    }))

    expect(await renamePerson(personSave('Mira Stoner', 'person_mira0002'))).toBe('person:person_mira0002')

    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      mutations: [expect.objectContaining({ type: 'save', kind: 'person', object: expect.objectContaining({ id: 'person_mira0002', lastName: 'Stoner' }) })],
    }))
  })

  it('gives a person created from an email the deterministic email-born id and keeps the address', async () => {
    await preloadEmailBornPersonIds()
    const saveManyObjectMutations = vi.fn(async (_request: SaveManyRequest) => okReport())
    const renamePerson = makeRenamePerson(renamePersonDeps({ vaultId: 'vault_9f2c1a7e', saveManyObjectMutations }))

    expect(await renamePerson(personSave('Alex.Kim@Example.com'))).toBe('person:person_e_hamzehcbg6r4c754')
    const saved = saveManyObjectMutations.mock.calls[0]?.[0].mutations[0]
    expect(saved?.type === 'save' && saved.object).toMatchObject({
      id: 'person_e_hamzehcbg6r4c754',
      firstName: 'alex.kim',
      emails: ['alex.kim@example.com'],
      primaryEmail: 'alex.kim@example.com',
    })
  })

  it('attaches an email that already belongs to someone instead of creating a second person', async () => {
    const saveManyObjectMutations = vi.fn(async (_request: SaveManyRequest) => okReport())
    const addPeopleToField = vi.fn()
    const target = { kind: 'task' as const, recordId: 'task_1', field: 'assignees', draftKey: 'task_1', people: [] }
    const renamePerson = makeRenamePerson(renamePersonDeps({
      emailHolderId: async (email) => (email === 'alex@example.com' ? 'person_existing' : ''),
      saveManyObjectMutations,
      pendingPeopleArrayPersonTargets: pendingPeopleTargetsWith('person:', target),
      addPeopleToField,
    }))

    expect(await renamePerson(personSave('ALEX@example.com'))).toBe('person:person_existing')
    await Promise.resolve()
    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(addPeopleToField).toHaveBeenCalledWith(target, 'person_existing')
  })

  it('asks the people directory about an email only once the person added by it is saved', async () => {
    await preloadEmailBornPersonIds()
    const onPersonEmailEntered = vi.fn()
    let finishSave!: () => void
    const saveManyObjectMutations = vi.fn((_request: SaveManyRequest) => new Promise<ObjectMutationReport>((resolve) => { finishSave = () => resolve(okReport()) }))
    const renamePerson = makeRenamePerson(renamePersonDeps({ vaultId: 'vault_9f2c1a7e', saveManyObjectMutations, onPersonEmailEntered }))

    await renamePerson(personSave('Alex.Kim@Example.com'))
    expect(onPersonEmailEntered).not.toHaveBeenCalled()
    finishSave()
    await vi.waitFor(() => expect(onPersonEmailEntered).toHaveBeenCalledWith('person_e_hamzehcbg6r4c754', 'alex.kim@example.com'))
  })

  it('asks the people directory when an email links to an existing person, and never for a plain name', async () => {
    const onPersonEmailEntered = vi.fn()
    const renamePerson = makeRenamePerson(renamePersonDeps({
      emailHolderId: async (email) => (email === 'alex@example.com' ? 'person_existing' : ''),
      onPersonEmailEntered,
    }))
    await renamePerson(personSave('ALEX@example.com'))
    expect(onPersonEmailEntered).toHaveBeenCalledWith('person_existing', 'alex@example.com')
    onPersonEmailEntered.mockClear()
    await renamePerson(personSave('Mira Stone'))
    await Promise.resolve()
    await Promise.resolve()
    expect(onPersonEmailEntered).not.toHaveBeenCalled()
  })

  it('keeps emails, merge redirects and provenance when a v2 person is renamed or re-saved', async () => {
    const person: PersonRecord = { ...miraStonePerson(), emails: ['mira@example.com'], primaryEmail: 'mira@example.com', mergedIds: ['person_old'], external: { source: 'rest' } }
    const saveManyObjectMutations = vi.fn(async (_request: SaveManyRequest) => okReport())
    const renamePerson = makeRenamePerson(renamePersonDeps({
      personRecords: [person],
      draftField: vi.fn((_key, field, fallback) => field === 'favorite' ? true : fallback),
      ...retargetedPersonPanelDeps(person.id),
      saveManyObjectMutations,
    }))

    await renamePerson(personSave('Mira Stone', person.id))
    await renamePerson(personSave('Mira Stoner', person.id))

    for (const [request] of saveManyObjectMutations.mock.calls) {
      const saved = request.mutations.find((mutation) => mutation.type === 'save' && mutation.kind === 'person')
      expect(saved?.type === 'save' && saved.object).toMatchObject({ emails: ['mira@example.com'], primaryEmail: 'mira@example.com', mergedIds: ['person_old'], external: { source: 'rest' } })
    }
    expect(saveManyObjectMutations).toHaveBeenCalledTimes(2)
  })

  it('does not persist an unchanged existing person', async () => {
    const person = miraStonePerson()
    const saveManyObjectMutations = vi.fn(async (_request: unknown) => okReport())
    const renamePerson = makeRenamePerson(renamePersonDeps({
      personRecords: [person],
      ...retargetedPersonPanelDeps(person.id),
      saveManyObjectMutations,
    }))

    // The panel names its person by id, never by name (KIND-3).
    expect(await renamePerson(personSave('Mira Stone', 'person_mira_stone'))).toBe('person:person_mira_stone')

    expect(saveManyObjectMutations).not.toHaveBeenCalled()
  })

  it('preserves createdAt when updating an existing person', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-03T00:00:00.000Z'))
    const person = miraStonePerson()
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const renamePerson = makeRenamePerson(renamePersonDeps({
      personRecords: [person],
      draftField: vi.fn((_key, field, fallback) => field === 'favorite' ? true : fallback),
      ...retargetedPersonPanelDeps(person.id),
      saveManyObjectMutations,
    }))

    // The panel names its person by id, never by name (KIND-3).
    expect(await renamePerson(personSave('Mira Stone', 'person_mira_stone'))).toBe('person:person_mira_stone')

    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      mutations: [expect.objectContaining({
        type: 'save',
        kind: 'person',
        object: expect.objectContaining({
          id: 'person_mira_stone',
          favorite: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-03T00:00:00.000Z',
        }),
      })],
    }))
  })

  it('checks a project name over the whole vault when it saves, and refuses when it cannot check (READ-2)', async () => {
    const unloaded = projectRecord({ description: '', members: [], favorite: false, pinned: false, archived: false, createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_far', name: 'Far Away' })
    const setObjectSaveErrors = vi.fn()
    const saveObjectMutation = vi.fn(async () => okReport())
    const taken = renameProjectVia(renameProjectDeps({ readModel: await readerOf([unloaded]), setObjectSaveErrors, saveObjectMutation }))
    expect(await taken('project_prov_a', 'far away')).toBe(false)
    const unknown = renameProjectVia(renameProjectDeps({ readModel: testReadModelReader(null), setObjectSaveErrors, saveObjectMutation }))
    expect(await unknown('project_prov_b', 'Brand New')).toBe(false)
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(setObjectSaveErrors).toHaveBeenCalledTimes(2)
  })

  it('preserves unchanged project fields when saving an existing project without renaming it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-03T00:00:00.000Z'))
    const parent = projectRecord({ description: '', members: [], favorite: false, pinned: false, archived: false, createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = existingChildProject(parent)
    const saveRequests: SaveObjectRequest[] = []
    const saveObjectMutation = vi.fn(async (request: SaveObjectRequest) => {
      saveRequests.push(request)
      return okReport()
    })
    const renameProject = renameProjectVia(renameProjectDeps({
      ...(await existingProjectRenameDeps(parent, child)),
      saveObjectMutation,
    }))

    expect(await renameProject(child.id, 'Child')).toBe(true)

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'project',
        object: expect.objectContaining({
          id: 'project_child',
          name: 'Child',
          description: 'Existing description',
          favorite: true,
          ownerId: 'person_owner',
          members: ['person_member'],
          parentProjectId: 'project_parent',
          pinned: true,
          archived: true,
          createdAt: child.createdAt,
          updatedAt: '2026-06-03T00:00:00.000Z',
        }),
        errorPath: 'project/project_child.toml',
    }))
  })

  it('preserves project fields and does not rewrite related tasks when renaming keeps the project id', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-03T00:00:00.000Z'))
    const parent = projectRecord({ description: '', members: [], favorite: false, pinned: false, archived: false, createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = existingChildProject(parent)
    const saveRequests: SaveObjectRequest[] = []
    const saveObjectMutation = vi.fn(async (request: SaveObjectRequest) => {
      saveRequests.push(request)
      return okReport()
    })
    const renameProject = renameProjectVia(renameProjectDeps({
      ...(await existingProjectRenameDeps(parent, child)),
      saveObjectMutation,
    }))

    expect(await renameProject(child.id, 'Child Renamed')).toBe(true)

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'project',
        object: expect.objectContaining({
          id: 'project_child',
          name: 'Child Renamed',
          description: 'Existing description',
          favorite: true,
          ownerId: 'person_owner',
          members: ['person_member'],
          parentProjectId: 'project_parent',
          pinned: true,
          archived: true,
          createdAt: child.createdAt,
          updatedAt: '2026-06-03T00:00:00.000Z',
        }),
    }))
    // Only the project is written: no related task is rewritten.
    expect(saveRequests.map((request) => request.kind)).toEqual(['project'])
  })

  it('renames the project its panel names by id, with another project of the same name open beside it', async () => {
    const first = projectRecord({ members: [], favorite: false, pinned: false, archived: false, createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_same_a', name: 'Same Name', description: 'First' })
    const second = projectRecord({ members: [], favorite: false, pinned: false, archived: false, createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_same_b', name: 'Same Name', description: 'Second' })
    let panels: WorkspacePanel[] = [
      { id: `project:${first.id}`, vaultId: 'vault_test', type: 'project', projectId: first.id },
      { id: `project:${second.id}`, vaultId: 'vault_test', type: 'project', projectId: second.id },
    ]
    let focusedPanelId = `project:${second.id}`
    const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okReport())
    const renameProject = renameProjectVia(renameProjectDeps({
      projectRecords: [first, second],
      readModel: await readerOf([first, second]),
      setFocusedWorkspacePanelId: vi.fn((updater) => { focusedPanelId = updater(focusedPanelId) }),
      setWorkspacePanels: vi.fn((updater) => { panels = updater(panels) }),
      saveObjectMutation,
    }))

    expect(await renameProject(second.id, 'Second Renamed')).toBe(true)

    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      object: expect.objectContaining({ id: second.id, name: 'Second Renamed', description: 'Second' }),
      previous: second,
    }))
    // The panels keep their ids: the renamed one follows its project, the other is untouched.
    expect(panels).toEqual([
      { id: `project:${first.id}`, vaultId: 'vault_test', type: 'project', projectId: first.id },
      { id: `project:${second.id}`, vaultId: 'vault_test', type: 'project', projectId: second.id },
    ])
    expect(focusedPanelId).toBe(`project:${second.id}`)
  })

  it('fills only the field whose Add project opened the saved draft panel (APP-2: keyed by panel id)', async () => {
    const patchDraft = vi.fn()
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('project:project_prov_a', { objectKey: 'task:task_1', recordId: 'task_1', fieldKey: 'project', draftFieldName: 'projectId', refKind: 'project' })
    pendingSingleReferenceTargets.set('project:project_prov_b', { objectKey: 'note:note_2', recordId: 'note_2', fieldKey: 'project', draftFieldName: 'projectId', refKind: 'project' })
    const renameProject = renameProjectVia(renameProjectDeps({ pendingSingleReferenceTargets, patchDraft }))

    expect(await renameProject('project_prov_a', 'Project Alpha')).toBe(true)
    await flushRenameBatch()

    expect(patchDraft).toHaveBeenCalledTimes(1)
    // The project saves under the id its panel was opened with (L10N-1), never one made from its name.
    expect(patchDraft).toHaveBeenCalledWith('task_1', 'projectId', 'project_prov_a')
    expect(pendingSingleReferenceTargets.get('project:project_prov_a')).toBeNull()
    expect(pendingSingleReferenceTargets.get('project:project_prov_b')).toMatchObject({ recordId: 'note_2' })
  })

  it('saving one unsaved project saves under its own provisional id and leaves the other panel alone (APP-2, L10N-1)', async () => {
    const drafts: { current: Record<string, Record<string, unknown>> } = { current: {
      'project_prov_a': { name: 'Project Alpha', description: 'First panel' },
      'project_prov_b': { name: 'Beta', description: 'Second panel' },
    } }
    const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okReport())
    const renameProject = renameProjectVia(renameProjectDeps({
      objectFieldDraftsRef: drafts,
      setObjectFieldDrafts: vi.fn((updater) => { drafts.current = updater(drafts.current) }),
      draftField: vi.fn((key: string, field: string, fallback: unknown) => drafts.current[key]?.[field] ?? fallback),
      saveObjectMutation,
    }))

    expect(await renameProject('project_prov_a', 'Project Alpha')).toBe(true)

    expect(drafts.current['project_prov_a']).toMatchObject({ name: 'Project Alpha', description: 'First panel' })
    expect(drafts.current['project_prov_b']).toEqual({ name: 'Beta', description: 'Second panel' })
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({ object: expect.objectContaining({ id: 'project_prov_a', description: 'First panel' }) }))
  })

  it('saving a project no Add project opened fills nothing', async () => {
    const patchDraft = vi.fn()
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('project:project_prov_a', { objectKey: 'task:task_1', recordId: 'task_1', fieldKey: 'project', draftFieldName: 'projectId', refKind: 'project' })
    const renameProject = renameProjectVia(renameProjectDeps({ pendingSingleReferenceTargets, patchDraft }))

    expect(await renameProject('project_prov_other', 'Project Beta')).toBe(true)
    await flushRenameBatch()

    expect(patchDraft).not.toHaveBeenCalled()
    expect(pendingSingleReferenceTargets.get('project:project_prov_a')).not.toBeNull()
  })
})

async function flushRenameBatch() {
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve()
}

/** The project panel's save with a typed name: the name is the panel's draft. */
function renameProjectVia(deps: RenameProjectDeps) {
  return async (projectId: string, nextName: string) => {
    const draftField = (key: string, field: string, fallback: unknown) => (key === projectId && field === 'name' ? nextName : deps.draftField(key, field, fallback))
    const { saveProjectRecord } = makeProjectPanelSave({ ...deps, draftField })
    const record = deps.projectRecords.find((project) => project.id === projectId) ?? blankProjectRecord(projectId, new Date().toISOString())
    const saved = await saveProjectRecord(record)
    await flushRenameBatch()
    return saved
  }
}

function retargetedPersonPanelDeps(personId: string): Partial<RenamePersonDeps> {
  const panelId = `person:${personId}`
  return {
    setActiveWorkspaceTabId: vi.fn((updater) => { updater(panelId) }),
    setActiveRightWorkspaceTabIds: vi.fn((updater) => { updater([panelId]) }),
    setFocusedWorkspacePanelId: vi.fn((updater) => { updater(panelId) }),
    setRightWorkspaceTabGroups: vi.fn((updater) => { updater([[panelId]]) }),
    setWorkspacePanels: vi.fn((updater) => { updater([{ id: panelId, type: 'person', personId }]) }),
  }
}

function retargetedProjectPanelDeps(projectId: string): Partial<RenameProjectDeps> {
  const panelId = `project:${projectId}`
  return {
    setActiveWorkspaceTabId: vi.fn((updater) => { updater(panelId) }),
    setActiveRightWorkspaceTabIds: vi.fn((updater) => { updater([panelId]) }),
    setFocusedWorkspacePanelId: vi.fn((updater) => { updater(panelId) }),
    setRightWorkspaceTabGroups: vi.fn((updater) => { updater([[panelId]]) }),
    setWorkspacePanels: vi.fn((updater) => { updater([{ id: panelId, type: 'project', projectId }]) }),
  }
}

async function existingProjectRenameDeps(parent: ProjectRecord, child: ProjectRecord): Promise<Partial<RenameProjectDeps>> {
  return {
    projectRecords: [parent, child],
    readModel: await readerOf([parent, child]),
    ...retargetedProjectPanelDeps(child.id),
  }
}

/** A reader over a real read model holding `objects` (what a rename resolves names and references through). */
async function readerOf(objects: ProjectRecord[]) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return testReadModelReader(index)
}

function renamePersonForNew(name: string, provisionalId?: string) {
  return makeRenamePerson(renamePersonDeps())(personSave(name, provisionalId))
}

function renamePersonDeps(overrides: Partial<RenamePersonDeps> = {}): RenamePersonDeps {
  return {
    workspaceReady: true,
    vaultPath: '/tmp/vault',
    personRecords: [],
    setObjectSaveErrors: vi.fn(),
    showAppError: vi.fn(),
    draftField: vi.fn((_key, _field, fallback) => fallback),
    clearObjectEditorState: vi.fn(),
    clearDraft: vi.fn(),
    setSelectedObjectId: vi.fn(),
    setActiveWorkspaceTabId: vi.fn((updater) => { updater('person:') }),
    setActiveRightWorkspaceTabIds: vi.fn((updater) => { updater([]) }),
    setFocusedWorkspacePanelId: vi.fn((updater) => { updater('person:') }),
    setRightWorkspaceTabGroups: vi.fn((updater) => { updater([]) }),
    setWorkspacePanels: vi.fn((updater) => { updater([{ id: 'person:', type: 'person', personId: '' }]) }),
    saveManyObjectMutations: vi.fn(async () => okReport()),
    pendingPeopleArrayPersonTargets: createPendingTargetStore<PeopleFieldTarget>(),
    addPeopleToField: vi.fn(),
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    patchDraft: vi.fn(),
    // The read model's people by display name (the vault's people are the given records).
    ...overrides,
  }
}

function renameProjectDeps(overrides: Partial<RenameProjectDeps> = {}): RenameProjectDeps {
  return {
    workspaceReady: true,
    vaultPath: '/tmp/vault',
    projectRecords: [],
    // Every project name is free; reference labels and ids are unavailable.
    readModel: fakeReadModelReader({ objectIdsWithTitle: () => [], existingObjectIds: () => [] }),
    setObjectSaveErrors: vi.fn(),
    showAppError: vi.fn(),
    clearObjectEditorState: vi.fn(),
    setObjectFieldDrafts: vi.fn((updater) => { updater({}) }),
    objectFieldDraftsRef: { current: {} },
    setSelectedObjectId: vi.fn(),
    setActiveWorkspaceTabId: vi.fn((updater) => { updater('project:') }),
    setActiveRightWorkspaceTabIds: vi.fn((updater) => { updater([]) }),
    setFocusedWorkspacePanelId: vi.fn((updater) => { updater('project:') }),
    setRightWorkspaceTabGroups: vi.fn((updater) => { updater([]) }),
    setWorkspacePanels: vi.fn((updater) => { updater([{ id: 'project:', type: 'project', projectId: '' }]) }),
    saveManyObjectMutations: vi.fn(async () => okReport()),
    saveObjectMutation: vi.fn(async () => okReport()),
    draftField: vi.fn((_key, _field, fallback) => fallback),
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    patchDraft: vi.fn(),
    ...overrides,
  }
}





function miraStonePerson(overrides: Partial<PersonRecord> = {}): PersonRecord {
  return {
    id: 'person_mira_stone',
    firstName: 'Mira',
    lastName: 'Stone',
    favorite: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    pinned: false,
    archived: false,
    ...overrides,
  }
}



function existingChildProject(parent: ProjectRecord, overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return projectRecord({ createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child', description: 'Existing description', favorite: true, ownerId: 'person_owner', members: ['person_member'], parentProjectId: parent.id, pinned: true, archived: true, ...overrides })
}


function pendingPeopleTargetsWith(panelId: string, target: PeopleFieldTarget) {
  const store = createPendingTargetStore<PeopleFieldTarget>()
  store.set(panelId, target)
  return store
}

/** A person panel save request holding `name` in its First/Last fields (test input). */
function personSave(name: string, personId?: string) {
  const [firstName = '', ...rest] = name.trim().split(/\s+/)
  return { ...(personId ? { personId } : {}), firstName, lastName: rest.join(' ') }
}
