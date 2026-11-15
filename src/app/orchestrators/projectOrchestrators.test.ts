import { recordWithDefaults } from '../../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ProjectRecord } from '../../domain/types'
import type { ProjectOrchestratorContext } from './projectOrchestrators'
import { makeProjectOrchestrators, makeProjectPanelSave } from './projectOrchestrators'
import { blankProjectRecord } from '../kindHooks/project.save'
import type { RenameProjectContext } from './projectOrchestrators'
import { moveProjectChildrenOffer } from '../contexts/moveProjectChildrenOffer'
import { deleteUnknownMessage } from '../../domain/deleteWording'
import type { SaveManyRequest, SaveObjectRequest } from '../objectMutationCoordinator'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { testReadModelReader } from '../../test/readModelTestClient'
import { okReport } from '../../test/recordFixtures'
import { at } from '../../test/at';
import { pendingSavesSettled } from '../pendingSaves'

function project(id: string, name: string): ProjectRecord {
  return recordWithDefaults('project', {
    id,
    name,
    description: '',
    members: [],
    favorite: false,
    pinned: false,
    archived: false,
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
  })
}

/** A reader over a real read model holding `objects` (what a create resolves labels through). */
async function readerOf(objects: ProjectRecord[]) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return testReadModelReader(index)
}

function context(overrides: Partial<ProjectOrchestratorContext> = {}): ProjectOrchestratorContext {
  const record = project('project_alpha', 'Alpha')
  const draftsRef = { current: { 'Alpha': { parentProjectId: '' } } }
  return {
    sessionVaultId: 'vault_test',
    chatContextPersonId: '',
    workspaceReady: true,
    vaultPath: '/vault',
    projectRecords: [record],
    readModel: testReadModelReader(null),
    selectedObjectIds: {},
    objectFieldDraftsRef: draftsRef,
    setObjectFieldDrafts: vi.fn((updater) => {
      draftsRef.current = updater(draftsRef.current)
    }),
    patchDrafts: vi.fn(),
    patchDraft: vi.fn(),
    draftField: vi.fn((_key, _field, fallback) => fallback),
    setObjectSaveErrors: vi.fn(),
    clearSelectedObjectId: vi.fn(),
    openObjectPanel: vi.fn(),
    saveManyObjectMutations: vi.fn(async () => okReport()),
    isWorkspaceObjectPersisted: vi.fn(() => true),
    showAppError: vi.fn(),
    removeObjects: vi.fn(async () => 'deleted' as const),
    offerMoveProjectChildren: vi.fn(async () => false as const),
    showDeleteBlocked: vi.fn(),
    saveProjectRecord: vi.fn(() => true),
    clearObjectEditorState: vi.fn(),
    chatCreationContext: vi.fn(() => ({})),
    loadObject: vi.fn(async () => null),
    ...overrides,
  }
}

describe('project orchestrators', () => {
  it('display becomes the project name', async () => {
    const patchDrafts = vi.fn()
    makeProjectOrchestrators(context({ projectRecords: [], readModel: await readerOf([]), patchDrafts, openObjectPanel: vi.fn(), chatCreationContext: vi.fn(() => ({})) })).projectCreateFromButton({ display: 'Garden' })
    expect(patchDrafts).toHaveBeenCalledWith(expect.stringMatching(/^project_[a-z0-9]{8}$/), expect.objectContaining({ name: 'Garden' }))
  })

  it('opens subproject drafts with parent set and owner unset', async () => {
    const parent = project('project_parent', 'Parent')
    const patchDrafts = vi.fn()
    const openObjectPanel = vi.fn()
    const ctx = context({
      projectRecords: [],
      readModel: await readerOf([parent]),
      patchDrafts,
      openObjectPanel,
      chatCreationContext: vi.fn(() => ({})),
    })

    makeProjectOrchestrators(ctx).projectCreateFromButton({ parentProjectId: parent.id })

    // Reference drafts hold ids (KIND-3): the parent field shows the parent's current label.
    expect(patchDrafts).toHaveBeenCalledWith(expect.stringMatching(/^project_[a-z0-9]{8}$/), expect.objectContaining({
      parentProjectId: 'project_parent',
      ownerId: '',
      members: [],
      participantInput: '',
    }))
    const [[panel]] = openObjectPanel.mock.calls as unknown as [[{ id: string; projectId: string }]]
    expect(panel.projectId).toMatch(/^project_[a-z0-9]{8}$/)
    expect(openObjectPanel).toHaveBeenCalledWith({ id: `project:${panel.projectId}`, vaultId: 'vault_test', type: 'project', projectId: panel.projectId }, undefined)
  })

  it('does not clear project UI state when persisted delete fails', async () => {
    const record = project('project_abcd1234', 'Delete Me')
    const setObjectFieldDrafts = vi.fn()
    const clearSelectedObjectId = vi.fn()
    const ctx = context({
      projectRecords: [record],
      readModel: await readerOf([record]),
      selectedObjectIds: { project: record.id },
      setObjectFieldDrafts,
      clearSelectedObjectId,
      removeObjects: vi.fn(async () => 'failed' as const),
    })

    expect(await makeProjectOrchestrators(ctx).projectRemove(record.id, { confirm: false })).toBe('failed')

    expect(setObjectFieldDrafts).not.toHaveBeenCalled()
    expect(clearSelectedObjectId).not.toHaveBeenCalled()
  })

  it('hands the project to the one remove with its record, label and the caller\'s confirm choice', async () => {
    const record = project('project_delete', 'Delete Me')
    const removeObjects = vi.fn(async () => 'deleted' as const)
    const ctx = context({
      projectRecords: [record],
      readModel: await readerOf([record]),
      selectedObjectIds: { project: record.id },
      removeObjects,
    })

    await makeProjectOrchestrators(ctx).projectRemove(record.id, { confirm: false })

    expect(removeObjects).toHaveBeenCalledWith([{ kind: 'project', id: record.id, title: record.name }], 'project "Delete Me"', { confirm: false })
  })

  it('deletes the project the panel names by id when another project has the same name', async () => {
    const first = project('project_same_a', 'Same Name')
    const second = project('project_same_b', 'Same Name')
    const removeObjects = vi.fn(async () => 'deleted' as const)
    const drafts: Record<string, Record<string, unknown>> = {
      'project_same_b': { name: 'Same Name' },
      'project_child_a': { parentProjectId: first.id },
      'project_child_b': { parentProjectId: second.id },
    }
    const objectFieldDraftsRef = { current: drafts }
    const ctx = context({
      projectRecords: [first, second],
      readModel: await readerOf([first, second]),
      removeObjects,
      objectFieldDraftsRef,
    })

    await makeProjectOrchestrators(ctx).projectRemove(second.id)

    expect(removeObjects).toHaveBeenCalledWith([{ kind: 'project', id: second.id, title: second.name }], 'project "Same Name"', { confirm: undefined })
    // Only the deleted project's own draft and the parent fields that hold its id change.
    expect(objectFieldDraftsRef.current).toEqual({
      'project_child_a': { parentProjectId: first.id },
      'project_child_b': { parentProjectId: '' },
    })
  })

  it('moves direct children up to the project\'s parent and does not delete it', async () => {
    const parent = project('project_parent', 'Parent')
    const record = { ...project('project_delete', 'Delete Me'), parentProjectId: parent.id }
    const child = { ...project('project_child', 'Child'), parentProjectId: record.id }
    const grandchild = { ...project('project_grand', 'Grand'), parentProjectId: child.id }
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const loadObject = vi.fn(async (_kind: string, id: string) => id === child.id ? child : null)
    const offerMoveProjectChildren = vi.fn(async () => 0)
    const showDeleteBlocked = vi.fn()
    const removeObjects = vi.fn(async () => 'deleted' as const)
    const drafts: Record<string, Record<string, unknown>> = {
      'project_delete': { name: 'Delete Me', parentProjectId: parent.id },
      'project_child': { parentProjectId: record.id },
      'project_other': { parentProjectId: record.id },
    }
    const objectFieldDraftsRef = { current: drafts }
    const ctx = context({
      projectRecords: [parent, record, child, grandchild],
      readModel: await readerOf([parent, record, child, grandchild]),
      saveManyObjectMutations,
      loadObject,
      offerMoveProjectChildren,
      showDeleteBlocked,
      removeObjects,
      objectFieldDraftsRef,
    })

    await makeProjectOrchestrators(ctx).projectRemove(record.id, { confirm: false })

    expect(moveProjectChildrenOffer('Delete Me')).toMatchObject({
      title: 'Can\'t delete "Delete Me"',
      message: 'Can\'t delete "Delete Me"',
      choices: ['Move children up'],
      defaultChoice: 0,
    })
    expect(offerMoveProjectChildren).toHaveBeenCalledWith('Delete Me')
    expect(showDeleteBlocked).not.toHaveBeenCalled()
    expect(removeObjects).not.toHaveBeenCalled()
    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expect(request.allOrNothing).toBe(true)
    expect(request.mutations.map((mutation) => mutation.object.id)).toEqual([child.id])
    const saved = at(request.mutations, 0)
    expect(saved.type).toBe('save')
    if (saved.type !== 'save') return
    expect(saved.object).toMatchObject({ id: child.id, parentProjectId: parent.id })
    expect(saved.previous).toBe(child)
    expect(loadObject).toHaveBeenCalledWith('project', child.id)
    expect(loadObject).not.toHaveBeenCalledWith('project', grandchild.id)
    expect(objectFieldDraftsRef.current).toEqual({
      'project_delete': { name: 'Delete Me', parentProjectId: parent.id },
      'project_child': { parentProjectId: parent.id },
      'project_other': { parentProjectId: parent.id },
    })
  })

  it('a project with children offers move-up first and doesn\'t check until they moved', async () => {
    const record = project('project_delete', 'Delete Me')
    const child = { ...project('project_child', 'Child'), parentProjectId: record.id }
    const removeObjects = vi.fn(async () => 'deleted' as const)
    const offerMoveProjectChildren = vi.fn(async () => 0)
    const ctx = context({
      projectRecords: [record, child],
      readModel: await readerOf([record, child]),
      loadObject: vi.fn(async () => child),
      removeObjects,
      offerMoveProjectChildren,
    })

    expect(await makeProjectOrchestrators(ctx).projectRemove(record.id)).toBe('cancelled')

    expect(offerMoveProjectChildren).toHaveBeenCalledWith('Delete Me')
    expect(removeObjects).not.toHaveBeenCalled()
  })

  it('does not move children or show a block when the move is declined', async () => {
    const record = project('project_delete', 'Delete Me')
    const child = { ...project('project_child', 'Child'), parentProjectId: record.id }
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const showDeleteBlocked = vi.fn()
    const ctx = context({
      projectRecords: [record, child],
      readModel: await readerOf([record, child]),
      loadObject: vi.fn(async () => child),
      saveManyObjectMutations,
      showDeleteBlocked,
    })

    await makeProjectOrchestrators(ctx).projectRemove(record.id, { confirm: false })

    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(showDeleteBlocked).not.toHaveBeenCalled()
  })

  it('keeps the stuck-child message and offers nothing', async () => {
    const record = project('project_delete', 'Delete Me')
    const child = { ...project('project_child', 'Child'), parentProjectId: record.id, system: true }
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const showDeleteBlocked = vi.fn()
    const offerMoveProjectChildren = vi.fn(async () => 0)
    const ctx = context({
      projectRecords: [record, child],
      readModel: await readerOf([record, child]),
      loadObject: vi.fn(async () => child),
      saveManyObjectMutations,
      showDeleteBlocked,
      offerMoveProjectChildren,
    })

    await makeProjectOrchestrators(ctx).projectRemove(record.id, { confirm: false })

    expect(offerMoveProjectChildren).not.toHaveBeenCalled()
    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(showDeleteBlocked).toHaveBeenCalledWith('Cannot delete: Child cannot be moved.')
  })

  it('does not delete when the child-project read is unknown', async () => {
    const record = project('project_delete', 'Delete Me')
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const showDeleteBlocked = vi.fn()
    const ctx = context({
      projectRecords: [record],
      saveManyObjectMutations,
      showDeleteBlocked,
    })

    await makeProjectOrchestrators(ctx).projectRemove(record.id, { confirm: false })

    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(showDeleteBlocked).toHaveBeenCalledWith(deleteUnknownMessage)
  })

  it('never deletes a project found by its name', async () => {
    const record = project('project_named', 'Named')
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const ctx = context({ projectRecords: [record], saveManyObjectMutations })

    await makeProjectOrchestrators(ctx).projectRemove('Named', { confirm: false })

    expect(saveManyObjectMutations).not.toHaveBeenCalled()
  })

  it('saves project panels through the project spec without patching parent draft state', async () => {
    const parent = project('project_parent', 'Parent')
    const child = { ...project('project_child', 'Child'), parentProjectId: parent.id }
    const patchDraft = vi.fn()
    const saveProjectRecord = vi.fn(() => true)
    const ctx = context({
      projectRecords: [parent, child],
      patchDraft,
      saveProjectRecord,
      draftField: vi.fn((_key, _field, fallback) => fallback),
    })

    expect(await makeProjectOrchestrators(ctx).projectSave(child.id)).toBe(true)

    expect(saveProjectRecord).toHaveBeenCalledWith(child)
    expect(patchDraft).not.toHaveBeenCalled()
  })

  it('a new project saves under its panel\'s id and changes no panel state', async () => {
    const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okReport())
    const ctx: RenameProjectContext = {
      sessionVaultId: 'vault_test',
      workspaceReady: true,
      vaultPath: '/vault',
      projectRecords: [],
      readModel: await readerOf([]),
      setObjectFieldDrafts: vi.fn(),
      objectFieldDraftsRef: { current: {} },
      draftField: vi.fn((_key, field, fallback) => (field === 'name' ? 'Fresh' : fallback)),
      pendingSingleReferenceTargets: { take: vi.fn(() => null), get: vi.fn(), set: vi.fn(), discard: vi.fn() },
      patchDraft: vi.fn(),
      setObjectSaveErrors: vi.fn(),
      clearObjectEditorState: vi.fn(),
      setSelectedObjectId: vi.fn(),
      setActiveWorkspaceTabId: vi.fn(),
      setActiveRightWorkspaceTabIds: vi.fn(),
      setFocusedWorkspacePanelId: vi.fn(),
      setRightWorkspaceTabGroups: vi.fn(),
      setWorkspacePanels: vi.fn(),
      saveManyObjectMutations: vi.fn(async () => okReport()),
      saveObjectMutation,
      showAppError: vi.fn(),
    }

    expect(await makeProjectPanelSave(ctx).saveProjectRecord(blankProjectRecord('project_panel1', new Date().toISOString()))).toBe(true)
    await new Promise((resolve) => setImmediate(resolve))

    expect(saveObjectMutation.mock.calls[0]?.[0]).toMatchObject({ object: { id: 'project_panel1', name: 'Fresh' } })
    expect(ctx.setWorkspacePanels).not.toHaveBeenCalled()
    expect(ctx.setActiveWorkspaceTabId).not.toHaveBeenCalled()
    expect(ctx.setObjectFieldDrafts).not.toHaveBeenCalled()
  })

  it('a flush waits for a project panel save in flight, through the panel route and saveProjectRecord', async () => {
    let release: (report: Awaited<ReturnType<typeof okReport>>) => void = () => undefined
    const saveObjectMutation = vi.fn((_request: SaveObjectRequest) => new Promise<Awaited<ReturnType<typeof okReport>>>((resolve) => { release = resolve }))
    const ctx: RenameProjectContext = {
      sessionVaultId: 'vault_test', workspaceReady: true, vaultPath: '/vault', projectRecords: [], readModel: await readerOf([]),
      setObjectFieldDrafts: vi.fn(), objectFieldDraftsRef: { current: {} },
      draftField: vi.fn((_key, field, fallback) => (field === 'name' ? 'Fresh' : fallback)),
      pendingSingleReferenceTargets: { take: vi.fn(() => null), get: vi.fn(), set: vi.fn(), discard: vi.fn() },
      patchDraft: vi.fn(), setObjectSaveErrors: vi.fn(), clearObjectEditorState: vi.fn(), setSelectedObjectId: vi.fn(),
      setActiveWorkspaceTabId: vi.fn(), setActiveRightWorkspaceTabIds: vi.fn(), setFocusedWorkspacePanelId: vi.fn(),
      setRightWorkspaceTabGroups: vi.fn(), setWorkspacePanels: vi.fn(), saveManyObjectMutations: vi.fn(async () => okReport()),
      saveObjectMutation, showAppError: vi.fn(),
    }
    const { saveProjectRecord, projectPanelRoute } = makeProjectPanelSave(ctx)
    // A save is tracked until it is dispatched (its name check reads the model first); then the write queue holds it.
    const flushIsDoneAfterOneTurn = async () => {
      let done = false
      void pendingSavesSettled().then(() => { done = true })
      await Promise.resolve()
      return done
    }
    const saved = saveProjectRecord(blankProjectRecord('project_panel1', new Date().toISOString()))
    expect(await flushIsDoneAfterOneTurn()).toBe(false)
    await pendingSavesSettled()
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    release(okReport())
    await saved
    void projectPanelRoute('project_panel2', { type: 'project', id: 'project_panel2' }, ctx.draftField)
    expect(await flushIsDoneAfterOneTurn()).toBe(false)
    await pendingSavesSettled()
    expect(saveObjectMutation).toHaveBeenCalledTimes(2)
    release(okReport())
  })
})




