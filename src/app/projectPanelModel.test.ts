import { describe, expect, it, vi } from 'vitest'
import { projectDraftModel, projectNameDraftPatch, projectPanelFieldRules, projectReferenceFieldRules, projectRelatedCreateOptions, projectRelatedSectionHeading, projectRelatedSectionModels, projectRelatedSectionRules, relatedProjectListScope } from './projectPanelModel'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { noteRecordFixture, projectRecord, sourceRecord, taskRecord, transcriptRecord } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { relatedFilterStateKey } from './relatedListFilters'
import type { ProjectNameAvailability } from '../domain/projectNameAvailability'
import type { TaskRecord } from '../domain/types'
import { readModelReferenceResolution } from '../test/referenceResolutionFixtures'
import { at } from '../test/at';

/** Names already taken (test stand-in for the read-model lookup). */
function namesTaken(...names: string[]): ProjectNameAvailability {
  return (name, { selfName }) => {
    const wanted = name.trim().toLocaleLowerCase()
    if (selfName?.trim().toLocaleLowerCase() === wanted) return 'available'
    return names.some((candidate) => candidate.toLocaleLowerCase() === wanted) ? 'taken' : 'available'
  }
}


describe('projectDraftModel', () => {
  it('derives project drafts, duplicate names, owner references, and blocked parent options', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const project = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_current', name: 'Current', ownerId: 'person_owner', parentProjectId: parent.id })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: project.id })
    const draftField = vi.fn((key, field, fallback) => {
      if (key !== 'project_current') return fallback
      if (field === 'name') return 'Other'
      if (field === 'favorite') return true
      if (field === 'owner') return 'person_owner'
      if (field === 'parentProjectId') return 'project_child'
      return fallback
    })

    const model = projectDraftModel(project.id, 'Current', {
      existingProject: project,
      references: await readModelReferenceResolution([parent, project, child]),
      projectNameAvailability: namesTaken(...['Current', 'Other', 'Child', 'Parent']),
      draftField,
      projectParticipantIdsFor: () => ['person_owner'],
    })

    expect(model).toMatchObject({
      key: 'project_current',
      existingProject: project,
      name: 'Other',
      description: '',
      favorite: true,
      owner: 'person_owner',
      parent: 'project_child',
      generatedProjectId: 'project_current',
      currentProjectId: 'project_current',
      parentReferenceId: 'project_child',
      parentIsDescendant: true,
      parentInvalid: true,
      nameInvalid: true,
      fieldErrors: {},
    })
    expect(model.blockedParentProjectIds).toEqual(new Set(['project_child', 'project_current']))
    expect(projectPanelFieldRules.name.field).toBe('name')
    expect(projectPanelFieldRules.favorite.field).toBe('favorite')
    expect(projectReferenceFieldRules.parent).toMatchObject({
      field: 'parentProjectId',
      draftFieldName: 'parentProjectId',
      blockedMessage: 'Parent project cannot be this project or one of its child projects.',
    })
    expect(projectNameDraftPatch('description', 'Next')).toEqual({ description: 'Next' })
    expect(projectNameDraftPatch('favorite', true)).toEqual({ favorite: true })
  })

  it('ignores stale name-key drafts for persisted project panels', async () => {
    const project = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_sample_child', name: 'Sample child' })
    const draftField = vi.fn((key, field, fallback) => {
      if (key === 'Sample child' && field === 'name') return 's'
      return fallback
    })

    const model = projectDraftModel(project.id, 'Sample child', {
      existingProject: project,
      references: await readModelReferenceResolution([project]),
      projectNameAvailability: namesTaken(...['Sample child']),
      draftField,
      projectParticipantIdsFor: () => [],
    })

    expect(model.key).toBe('project_sample_child')
    expect(model.name).toBe('Sample child')
  })

  it('keys two unsaved New project panels by their provisional ids, never one shared draft (APP-2)', async () => {
    const drafts: Record<string, Record<string, unknown>> = {
      'project_prov_a': { name: 'Alpha draft', description: 'First panel' },
      'project_prov_b': { name: 'Beta draft', description: 'Second panel' },
    }
    const draftField = vi.fn((key: string, field: string, fallback: unknown) => drafts[key]?.[field] ?? fallback)
    const deps = {
      existingProject: undefined,
      references: await readModelReferenceResolution([]),
      projectNameAvailability: namesTaken(),
      draftField: draftField as <T>(key: string, field: string, fallback: T) => T,
      projectParticipantIdsFor: () => [],
    }

    const first = projectDraftModel('project_prov_a', '', deps)
    const second = projectDraftModel('project_prov_b', '', deps)

    expect(first).toMatchObject({ key: 'project_prov_a', name: 'Alpha draft', description: 'First panel' })
    expect(second).toMatchObject({ key: 'project_prov_b', name: 'Beta draft', description: 'Second panel' })
  })

  it('tells a parent with the same name apart from the project itself by id', async () => {
    const current = projectRecord({ id: 'project_same_a', name: 'Same Name' })
    const other = projectRecord({ id: 'project_same_b', name: 'Same Name' })
    const parentDraft = (parent: string) => vi.fn((key: string, field: string, fallback: unknown) => key === 'project_same_a' && field === 'parentProjectId' ? parent : fallback)
    const deps = async (parent: string) => ({
      existingProject: current,
      references: await readModelReferenceResolution([current, other]),
      projectNameAvailability: namesTaken(),
      draftField: parentDraft(parent) as <T>(key: string, field: string, fallback: T) => T,
      projectParticipantIdsFor: () => [],
    })

    // The picker writes the chosen project's id: the other "Same Name" is a valid parent.
    expect(projectDraftModel(current.id, current.name, await deps(other.id))).toMatchObject({ parentReferenceId: other.id, parentIsSelf: false, parentInvalid: false })
    expect(projectDraftModel(current.id, current.name, await deps(current.id))).toMatchObject({ parentReferenceId: current.id, parentIsSelf: true, parentInvalid: true })
  })

  it('blocks a picked descendant parent and never matches a typed parent name (KIND-3)', async () => {
    const current = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_current', name: 'Current' })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: 'project_current' })
    const grandchild = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_grandchild', name: 'Grandchild', parentProjectId: 'project_child' })
    const sibling = projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_sibling', name: 'Sibling' })
    // Only the open project is loaded; the hierarchy comes from the read model.
    const references = await readModelReferenceResolution([current, child, grandchild, sibling])
    const modelFor = (parent: string) => projectDraftModel(current.id, 'Current', {
      existingProject: current,
      references,
      projectNameAvailability: namesTaken(...['Current', 'Child', 'Sibling']),
      draftField: vi.fn((key, field, fallback) => key === 'project_current' && field === 'parentProjectId' ? parent : fallback),
      projectParticipantIdsFor: () => [],
    })

    expect(modelFor('project_grandchild')).toMatchObject({ parentReferenceId: 'project_grandchild', parentInvalid: true })
    expect(modelFor('project_sibling')).toMatchObject({ parentReferenceId: 'project_sibling', parentInvalid: false })
    expect(modelFor('Sibling')).toMatchObject({ parent: 'Sibling', parentReferenceId: '' })
    expect(modelFor('').blockedParentProjectIds).toEqual(new Set(['project_current', 'project_child', 'project_grandchild']))
  })
})

describe('projectRelatedSectionModels', () => {
  it('uses project related section rules for indexed records and create defaults', async () => {
    const index = await testVaultReadModelOf([
      projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: 'project_current' }),
      projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_old', name: 'Child archived', parentProjectId: 'project_current', archived: true }),
      projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_sibling', name: 'Sibling', parentProjectId: 'project_current' }),
      projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_away', name: 'Child away', parentProjectId: 'project_other' }),
      taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_0', name: 'Open alpha', projectId: 'project_current', sequence: 1 }),
      taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_1', name: 'Open beta', projectId: 'project_current', sequence: 2 }),
      taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_closed', name: 'Closed item', projectId: 'project_current', sequence: 3 }),
      taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_away', name: 'Open elsewhere', projectId: 'project_other' }),
      transcriptRecord({ transcript: '', participants: [], taskSuggestions: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'transcript_1', name: 'Client call', projectId: 'project_current' }),
      transcriptRecord({ transcript: '', participants: [], taskSuggestions: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'transcript_other', name: 'Standup', projectId: 'project_current' }),
      transcriptRecord({ transcript: '', participants: [], taskSuggestions: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'transcript_away', name: 'Other call', projectId: 'project_other' }),
      noteRecordFixture({ id: 'note_plan', body: '# Launch plan', projectId: 'project_current' }),
      noteRecordFixture({ id: 'note_misc', body: '# Misc', projectId: 'project_current' }),
      noteRecordFixture({ id: 'note_away', body: '# Away plan', projectId: 'project_other' }),
      sourceRecord({ id: 'source_spec', name: 'Spec sheet', mediaType: 'other', originalFileName: 'spec.zip', projectId: 'project_current' }),
      sourceRecord({ id: 'source_misc', name: 'Misc', mediaType: 'text', projectId: 'project_current' }),
      sourceRecord({ id: 'source_away', name: 'Spec elsewhere', mediaType: 'image', projectId: 'project_other' }),
    ])
    const readModel = testReadModelView(index)

    const models = projectRelatedSectionModels({
      projectId: 'project_current',
      readModel,
      // Keyed by the project's id (APP-2); a same-named project's entries never apply.
      filtersByKind: {
        project: {
          project_current: 'child',
          [relatedFilterStateKey('project_current')]: JSON.stringify({ archive: 'withArchived' }),
          Current: 'by name',
          [relatedFilterStateKey('Current')]: JSON.stringify({ archive: 'archived' }),
        },
        task: { project_current: 'open', Current: 'by name' },
        note: { project_current: 'plan', Current: 'by name' },
        transcript: { project_current: 'call', Current: 'by name' },
        source: { project_current: 'spec', Current: 'by name' },
      },
      configs: objectKindRelatedSections('project'),
      compareTasksBySequence: (left, right) => (left.sequence ?? 0) - (right.sequence ?? 0),
    })

    expect(models.map((model) => [model.relatedKind, model.filterValue, model.records.map((record) => record.id), model.total])).toEqual([
      ['project', 'child', ['project_child', 'project_old'], 3],
      ['task', 'open', ['task_0', 'task_1'], 3],
      ['note', 'plan', ['note_plan'], 2],
      ['transcript', 'call', ['transcript_1'], 2],
      ['source', 'spec', ['source_spec'], 2],
    ])
    expect(at(models, 0).projectRows?.map((row) => row.id)).toEqual(['project_child', 'project_old'])
    expect(at(models, 1).taskRows?.map((row) => row.id)).toEqual(['task_0', 'task_1'])
    expect(projectRelatedCreateOptions('project', { currentProjectId: 'project_current', existingProject: undefined })).toEqual({ parentProjectId: 'project_current' })
    expect(projectRelatedCreateOptions('task', { currentProjectId: 'project_current', existingProject: undefined })).toEqual({ projectId: 'project_current' })
    expect(projectRelatedCreateOptions('note', { currentProjectId: 'project_current', existingProject: undefined })).toEqual({ projectId: 'project_current' })
    expect(projectRelatedCreateOptions('transcript', { currentProjectId: 'project_current', existingProject: projectRecord({ id: 'project_current', name: 'Current', description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', ownerId: 'person_owner' }) })).toEqual({
      projectId: 'project_current',
      participants: ['person_owner'],
    })
  })

  it('shows exactly the related sections kinds/project.kind.toml declares, Notes included (A6)', () => {
    const declared = objectPanelDefinition('project').panel.relatedSections.map((section) => [section.objectType, section.title])
    expect(projectRelatedSectionRules.map((rule) => [rule.relatedKind, rule.label])).toEqual(declared)
    expect(objectKindRelatedSections('project').map((config) => config.relatedKind)).toEqual(declared.map(([kind]) => kind))
    expect(declared.map(([kind]) => kind)).toContain('note')
    const subprojects = projectRelatedSectionRules.find((rule) => rule.relatedKind === 'project')
    expect(subprojects?.label).toBe('Subprojects')
    expect(subprojects && projectRelatedSectionHeading(subprojects, 3)).toBe('Subprojects (3)')
    expect(projectRelatedSectionRules.map((rule) => rule.collapsedLabel)).toEqual(['Subproject', 'Task', 'Note', 'Transcript', undefined])
  })

  it('defaults project sublists to active child projects', async () => {
    const index = await testVaultReadModelOf([
      projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: 'project_current' }),
      projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_old', name: 'Old child', parentProjectId: 'project_current', archived: true }),
      projectRecord({ description: '', members: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'project_away', name: 'Away', parentProjectId: 'project_other' }),
    ])
    const readModel = testReadModelView(index)

    const models = projectRelatedSectionModels({
      projectId: 'project_current',
      readModel,
      filtersByKind: {
        project: {},
        task: {},
        note: {},
        transcript: {},
        source: {},
      },
      configs: objectKindRelatedSections('project'),
      compareTasksBySequence: (left, right) => (left.sequence ?? 0) - (right.sequence ?? 0),
    })

    const projects = models.find((model) => model.relatedKind === 'project')
    expect(projects?.records.map((record) => record.id)).toEqual(['project_child'])
    expect(projects?.total).toBe(1)
    expect(projects?.label).toBe('Subprojects (1)')
  })

  it('includes child-project tasks, notes and transcripts unless Include subprojects is off or the descendant read is unknown', async () => {
    const index = await testVaultReadModelOf([
      projectRecord({ id: 'project_child', name: 'Child', parentProjectId: 'project_current' }),
      taskRecord({ id: 'task_child', name: 'Nested task', projectId: 'project_child' }),
      noteRecordFixture({ id: 'note_child', body: 'Nested note', projectId: 'project_child' }),
      transcriptRecord({ id: 'transcript_child', name: 'Nested call', projectId: 'project_child' }),
    ])
    const readModel = testReadModelView(index)
    const deps = {
      projectId: 'project_current',
      readModel,
      filtersByKind: { project: {}, task: {}, note: {}, transcript: {}, source: {} },
      configs: objectKindRelatedSections('project'),
      compareTasksBySequence: (left: TaskRecord, right: TaskRecord) => (left.sequence ?? 0) - (right.sequence ?? 0),
    }
    const included = projectRelatedSectionModels(deps)
    expect(included.find((model) => model.relatedKind === 'task')?.records.map((record) => record.id)).toEqual(['task_child'])
    expect(included.find((model) => model.relatedKind === 'note')?.records.map((record) => record.id)).toEqual(['note_child'])
    expect(included.find((model) => model.relatedKind === 'transcript')?.records.map((record) => record.id)).toEqual(['transcript_child'])
    const excluded = projectRelatedSectionModels({ ...deps, includeSubprojects: false })
    expect(excluded.find((model) => model.relatedKind === 'task')?.records).toEqual([])
    expect(relatedProjectListScope('project_current', undefined, true)).toEqual({ projectId: 'project_current' })
    expect(relatedProjectListScope('project_current', ['project_child'], true)).toEqual({ projectIds: ['project_current', 'project_child'] })
  })

  it('collapses empty related sections that have no search', async () => {
    const index = await testVaultReadModelOf([projectRecord()])
    const models = projectRelatedSectionModels({
      projectId: 'project_current',
      readModel: testReadModelView(index),
      filtersByKind: { project: { project_current: 'zzz' }, task: {}, note: {}, transcript: {}, source: {} },
      configs: objectKindRelatedSections('project'),
      compareTasksBySequence: () => 0,
    })
    expect(models.find((model) => model.relatedKind === 'project')?.collapsible).toBe(false)
    expect(models.filter((model) => model.relatedKind !== 'project').every((model) => model.collapsible)).toBe(true)
  })
})






