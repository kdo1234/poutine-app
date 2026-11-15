// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createPendingTargetStore } from './pendingReferenceTargets'
import type { PendingSingleReferenceTarget } from '../components/panelComposition'
import { discardPanelDraftsDeps } from '../test/discardPanelDraftsDeps'
import { discardWorkspacePanelDrafts, objectEditStateKey } from './discardWorkspacePanelDrafts'

const deps = discardPanelDraftsDeps

describe('discardWorkspacePanelDrafts', () => {
  it('derives object edit-state keys mechanically', () => {
    expect(objectEditStateKey('task', 'task_1')).toBe('task:task_1')
  })

  it('clears task draft and edit state through shared object key cleanup', () => {
    const nextDeps = deps({
      isWorkspaceObjectPersisted: vi.fn(() => false),
    })

    discardWorkspacePanelDrafts([{ id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' }], nextDeps)

    expect(nextDeps.clearDraft).toHaveBeenCalledWith('task_1')
    expect(nextDeps.discardObjectEditState).toHaveBeenCalledWith(['task:task_1'])
  })

  it('discards any kind\'s drafts, edit state, expanded fields, related filters and unsaved object (KIND-2)', () => {
    const nextDeps = deps({ isWorkspaceObjectPersisted: vi.fn(() => false) })

    discardWorkspacePanelDrafts([{ id: 'team:team_1', vaultId: 'vault_test', type: 'team', teamId: 'team_1' }], nextDeps)

    expect(nextDeps.clearDraft).toHaveBeenCalledWith('team_1')
    expect(nextDeps.discardObjectEditState).toHaveBeenCalledWith(['team:team_1'])
    expect(nextDeps.discardUnsavedWorkspaceObject).toHaveBeenCalledWith('team', 'team_1')
    const updateTextareas = vi.mocked(nextDeps.setExpandedTextareas).mock.calls[0]?.[0] as (current: Record<string, boolean>) => Record<string, boolean>
    expect(updateTextareas({ 'team:team_1:description': true, 'team:team_2:description': true })).toEqual({ 'team:team_2:description': true })
  })

  it('clears the related-list filters of the kind\'s schema related sections', () => {
    const nextDeps = deps()
    discardWorkspacePanelDrafts([{ id: 'paper:paper_1', vaultId: 'vault_test', type: 'paper', paperId: 'paper_1' }], nextDeps)
    const relatedKinds = vi.mocked(nextDeps.relatedFilters.set).mock.calls.map(([viewing, related]) => `${viewing}:${related}`)
    expect(relatedKinds).toEqual(expect.arrayContaining(['paper:task', 'paper:note']))
  })

  it('drops only the closed panel\'s pending targets: the one waiting on it and the ones it requested (APP-2)', () => {
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('task:task_1', { objectKey: 'note:note_a', recordId: 'note_a', fieldKey: 'taskId', draftFieldName: 'task', refKind: 'task' })
    pendingSingleReferenceTargets.set('project:project_new', { objectKey: 'task:task_1', recordId: 'task_1', fieldKey: 'projectId', draftFieldName: 'project', refKind: 'project' })
    pendingSingleReferenceTargets.set('task:task_2', { objectKey: 'note:note_b', recordId: 'note_b', fieldKey: 'taskId', draftFieldName: 'task', refKind: 'task' })
    discardWorkspacePanelDrafts([{ id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' }], deps({ pendingSingleReferenceTargets }))
    expect(pendingSingleReferenceTargets.get('task:task_1')).toBeNull()
    expect(pendingSingleReferenceTargets.get('project:project_new')).toBeNull()
    expect(pendingSingleReferenceTargets.get('task:task_2')).not.toBeNull()
  })

  it('clears only the closed person panel\'s id-keyed drafts (never another new-person panel\'s)', () => {
    const nextDeps = deps()
    nextDeps.pendingPeopleArrayPersonTargets.set('person:person_new', { kind: 'task', recordId: 'task_1', field: 'assignees', draftKey: 'task_1', people: [] })
    nextDeps.pendingSingleReferenceTargets.set('person:person_new', { objectKey: 'task:task_1', recordId: 'task_1', fieldKey: 'owner', draftFieldName: 'owner', refKind: 'person' })
    nextDeps.pendingSingleReferenceTargets.set('person:', { objectKey: 'task:task_2', recordId: 'task_2', fieldKey: 'owner', draftFieldName: 'owner', refKind: 'person' })

    discardWorkspacePanelDrafts([{ id: 'person:person_new', vaultId: 'vault_test', type: 'person', personId: 'person_new' }], nextDeps)

    expect(nextDeps.clearDraft).toHaveBeenCalledWith('person_new')
    expect(nextDeps.discardObjectEditState).toHaveBeenCalledWith(['person:person_new'])
    expect(nextDeps.pendingPeopleArrayPersonTargets.get('person:person_new')).toBeNull()
    expect(nextDeps.pendingSingleReferenceTargets.get('person:person_new')).toBeNull()
    expect(nextDeps.pendingSingleReferenceTargets.get('person:')).not.toBeNull()
  })

  it('preserves pending person targets when an unsaved person is saved during close', () => {
    const nextDeps = deps()
    nextDeps.pendingPeopleArrayPersonTargets.set('person:person_new', { kind: 'task', recordId: 'task_1', field: 'assignees', draftKey: 'task_1', people: [] })
    nextDeps.pendingSingleReferenceTargets.set('person:person_new', { objectKey: 'task:task_1', recordId: 'task_1', fieldKey: 'owner', draftFieldName: 'owner', refKind: 'person' })

    discardWorkspacePanelDrafts(
      [{ id: 'person:person_new', vaultId: 'vault_test', type: 'person', personId: 'person_new' }],
      nextDeps,
      { preservePendingTargetsForPanelIds: new Set(['person:person_new']) },
    )

    expect(nextDeps.pendingPeopleArrayPersonTargets.get('person:person_new')).not.toBeNull()
    expect(nextDeps.pendingSingleReferenceTargets.get('person:person_new')).not.toBeNull()
    expect(nextDeps.clearDraft).toHaveBeenCalledWith('person_new')
  })

  it('discards unsaved page and document objects through the coordinator boundary', () => {
    const nextDeps = deps({
      isWorkspaceObjectPersisted: vi.fn(() => false),
    })

    discardWorkspacePanelDrafts([
      { id: 'paper:paper_new', vaultId: 'vault_test', type: 'paper', paperId: 'paper_new' },
      { id: 'source:source_new', vaultId: 'vault_test', type: 'source', sourceId: 'source_new' },
    ], nextDeps)

    expect(nextDeps.discardUnsavedWorkspaceObject).toHaveBeenCalledWith('paper', 'paper_new')
    expect(nextDeps.discardUnsavedWorkspaceObject).toHaveBeenCalledWith('source', 'source_new')
  })
})
