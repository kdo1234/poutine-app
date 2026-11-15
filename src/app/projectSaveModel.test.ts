// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ProjectRecord } from '../domain/types'
import { applyProjectDraftToRecord, buildProjectSaveModel } from './projectSaveModel'
import { projectNameAvailabilityFromReadModel } from './projectNameReadModel'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { testReadModelView } from '../test/readModelTestClient'
import { projectRecordFixture, projectRecord } from '../test/recordFixtures'
import type { ProjectNameAvailability } from '../domain/projectNameAvailability'
import { readModelReferenceResolution, unavailableReferenceResolution } from '../test/referenceResolutionFixtures'
import { at } from '../test/at';

/** Names already taken (test stand-in for the read-model lookup). */
function namesTaken(...names: string[]): ProjectNameAvailability {
  return (name, { selfName }) => {
    const wanted = name.trim().toLocaleLowerCase()
    if (selfName?.trim().toLocaleLowerCase() === wanted) return 'available'
    return names.some((candidate) => candidate.toLocaleLowerCase() === wanted) ? 'taken' : 'available'
  }
}


describe('projectSaveModel invalid marks (FR33)', () => {
  const project = projectRecord({ id: 'project_bad', name: 'Bad', description: 'shown', invalidFields: { description: { message: 'Description is bad.', shown: 'shown' }, ownerId: { message: 'Owner is bad.', shown: '' } } })
  const save = async (drafts: Record<string, unknown>) => applyProjectDraftToRecord({
    existingProject: project, currentName: project.name, nextName: project.name, projectId: project.id, draftKey: `project:${project.id}`, now: '2026-06-03T00:00:00.000Z',
  }, {
    draftField: vi.fn((_key, field, fallback) => (field in drafts ? drafts[field] : fallback)),
    hasDraftField: (_key, field) => field in drafts,
    references: await readModelReferenceResolution([project]),
    projectNameAvailability: namesTaken(),
    projectParticipantIdsFor: vi.fn((_key, record) => record?.members ?? []),
  })
  it('picking the stand-in itself drops the mark', async () => {
    const next = await save({ description: 'shown' })
    expect(Object.keys(next.invalidFields ?? {})).toEqual(['ownerId'])
  })
  it('an untouched field, or another field edited, keeps the mark', async () => {
    expect(Object.keys((await save({})).invalidFields ?? {})).toEqual(['description', 'ownerId'])
    expect(Object.keys((await save({ favorite: true })).invalidFields ?? {})).toEqual(['description', 'ownerId'])
  })
})

describe('projectSaveModel', () => {
  it('preserves unchanged persisted project fields when no draft fields exist', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = projectRecord({ createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child', description: 'Existing description', favorite: true, ownerId: 'person_owner', members: ['person_member'], parentProjectId: parent.id, pinned: true, archived: true })

    const next = applyProjectDraftToRecord({
      existingProject: child,
      currentName: child.name,
      nextName: child.name,
      projectId: 'project_new',
      draftKey: `project:${child.id}`,
      now: '2026-06-03T00:00:00.000Z',
    }, {
      draftField: vi.fn((_key, _field, fallback) => fallback),
      references: await readModelReferenceResolution([parent, child]),
      projectNameAvailability: namesTaken(...[parent.name, child.name]),
      projectParticipantIdsFor: vi.fn((_key, record) => record?.members ?? []),
    })

    expect(next).toMatchObject({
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
    })
  })

  it('builds validity metadata without requiring callers to reconstruct project fields', async () => {
    const project = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_alpha', name: 'Alpha' })

    const model = buildProjectSaveModel({
      existingProject: project,
      currentName: 'Alpha',
      nextName: 'Alpha',
      projectId: 'project_new',
      draftKey: 'project:project_alpha',
      now: '2026-06-03T00:00:00.000Z',
    }, {
      draftField: vi.fn((_key, _field, fallback) => fallback),
      references: await readModelReferenceResolution([project]),
      projectNameAvailability: namesTaken(...['Alpha']),
      projectParticipantIdsFor: vi.fn((_key, record) => record?.members ?? []),
    })

    expect(model).toMatchObject({
      previousId: 'project_alpha',
      idChanged: false,
      nameChanged: false,
      duplicate: false,
      parentInvalid: false,
      valid: true,
      nextProject: expect.objectContaining({ id: 'project_alpha', name: 'Alpha' }),
    })
  })

  it('checks duplicate names against the whole vault through the read-model availability lookup', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [projectRecordFixture({ id: 'project_unloaded', name: 'Unloaded Name' })] })
    const input = { currentName: '', nextName: 'unloaded name', projectId: 'project_new', draftKey: 'project:new', now: '2026-06-03T00:00:00.000Z' }

    const taken = buildProjectSaveModel(input, { ...(await projectDeps()), projectNameAvailability: projectNameAvailabilityFromReadModel(testReadModelView(index)) })
    expect(taken).toMatchObject({ duplicate: true, valid: false })

    const unchecked = buildProjectSaveModel(input, { ...(await projectDeps()), projectNameAvailability: projectNameAvailabilityFromReadModel(null) })
    expect(unchecked).toMatchObject({ duplicate: false, nameUnchecked: true, valid: false })

    const free = buildProjectSaveModel({ ...input, nextName: 'Fresh' }, { ...(await projectDeps()), projectNameAvailability: projectNameAvailabilityFromReadModel(testReadModelView(index)) })
    expect(free).toMatchObject({ duplicate: false, nameUnchecked: false, valid: true })
  })

  it('persists explicit parent clears and parent changes', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const replacementParent = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_replacement', name: 'Replacement' })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: parent.id })

    const cleared = applyProjectDraftToRecord({
      existingProject: child,
      currentName: child.name,
      nextName: child.name,
      projectId: 'project_new',
      draftKey: `project:${child.id}`,
      now: '2026-06-03T00:00:00.000Z',
    }, await projectDeps({
      drafts: { [`project:${child.id}`]: { parentProjectId: '' } },
      projectRecords: [parent, replacementParent, child],
      projects: [parent.name, replacementParent.name, child.name],
    }))

    const changed = applyProjectDraftToRecord({
      existingProject: child,
      currentName: child.name,
      nextName: child.name,
      projectId: 'project_new',
      draftKey: `project:${child.id}`,
      now: '2026-06-03T00:00:00.000Z',
    }, await projectDeps({
      drafts: { [`project:${child.id}`]: { parentProjectId: replacementParent.id } },
      projectRecords: [parent, replacementParent, child],
      projects: [parent.name, replacementParent.name, child.name],
    }))

    expect(cleared.parentProjectId).toBeUndefined()
    expect(changed.parentProjectId).toBe(replacementParent.id)
    // A typed name the user never picked saves no parent (KIND-3: never matched by name).
    const typed = applyProjectDraftToRecord({
      existingProject: child,
      currentName: child.name,
      nextName: child.name,
      projectId: 'project_new',
      draftKey: `project:${child.id}`,
      now: '2026-06-03T00:00:00.000Z',
    }, await projectDeps({
      drafts: { [`project:${child.id}`]: { parentProjectId: replacementParent.name } },
      projectRecords: [parent, replacementParent, child],
      projects: [parent.name, replacementParent.name, child.name],
    }))
    expect(typed.parentProjectId).toBeUndefined()
  })

  it('persists explicit owner clears and member changes', async () => {
    const project = projectRecord({ description: '', createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child', ownerId: 'person_owner', members: ['person_member'] })

    const next = applyProjectDraftToRecord({
      existingProject: project,
      currentName: project.name,
      nextName: project.name,
      projectId: 'project_new',
      draftKey: `project:${project.id}`,
      now: '2026-06-03T00:00:00.000Z',
    }, await projectDeps({
      drafts: { [`project:${project.id}`]: { ownerId: '', members: ['person_new_member'] } },
      projectRecords: [project],
      projects: [project.name],
    }))

    expect(next.ownerId).toBeUndefined()
    expect(next.members).toEqual(['person_new_member'])
  })

  it('blocks self-parent and descendant parent saves', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: parent.id })
    const grandchild = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_grandchild', name: 'Grandchild', parentProjectId: child.id })

    const selfParent = buildProjectSaveModel({
      existingProject: child,
      currentName: child.name,
      nextName: child.name,
      projectId: 'project_new',
      draftKey: `project:${child.id}`,
      now: '2026-06-03T00:00:00.000Z',
    }, await projectDeps({
      drafts: { [`project:${child.id}`]: { parentProjectId: child.id } },
      projectRecords: [parent, child, grandchild],
      projects: [parent.name, child.name, grandchild.name],
    }))

    const descendantParent = buildProjectSaveModel({
      existingProject: parent,
      currentName: parent.name,
      nextName: parent.name,
      projectId: 'project_new',
      draftKey: `project:${parent.id}`,
      now: '2026-06-03T00:00:00.000Z',
    }, await projectDeps({
      drafts: { [`project:${parent.id}`]: { parentProjectId: grandchild.id } },
      projectRecords: [parent, child, grandchild],
      projects: [parent.name, child.name, grandchild.name],
    }))

    expect(selfParent).toMatchObject({ valid: false, parentInvalid: true, parentIsSelf: true })
    expect(descendantParent).toMatchObject({ valid: false, parentInvalid: true, parentIsDescendant: true })
  })

  it('checks a picked parent for cycles over the whole vault, failing closed without a read model', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: `project_p${position}`, name: `Project ${position}` }))
    const root = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_root', name: 'Root' })
    const deep = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_deep', name: 'Deep', parentProjectId: 'project_p299' })
    const vault = [...crowd.map((project, position) => position === 299 ? { ...project, parentProjectId: root.id } : project), root, deep]
    const input = (existingProject: ProjectRecord) => ({
      existingProject,
      currentName: existingProject.name,
      nextName: existingProject.name,
      projectId: 'project_new',
      draftKey: `project:${existingProject.id}`,
      now: '2026-06-03T00:00:00.000Z',
    })
    const deps = async (projectId: string, parent: string) => ({ ...(await projectDeps({ projectRecords: vault })), ...{ draftField: (key: string, field: string, fallback: unknown) => key === `project:${projectId}` && field === 'parentProjectId' ? parent : fallback, hasDraftField: (key: string, field: string) => key === `project:${projectId}` && field === 'parentProjectId' } })

    const picked = buildProjectSaveModel(input(at(crowd, 5)), await deps(at(crowd, 5).id, 'project_p299'))
    expect(picked).toMatchObject({ valid: true, nextProject: expect.objectContaining({ parentProjectId: 'project_p299' }) })
    const cycle = buildProjectSaveModel(input(root), await deps(root.id, 'project_deep'))
    expect(cycle).toMatchObject({ valid: false, parentIsDescendant: true, nextProject: expect.objectContaining({ parentProjectId: 'project_deep' }) })
    // A parent that resolves but whose cycle check can't run is refused.
    const resolvedDeps = await deps(at(crowd, 5).id, 'project_root')
    const unchecked = buildProjectSaveModel(input(at(crowd, 5)), { ...resolvedDeps, references: { ...resolvedDeps.references, parentCheck: unavailableReferenceResolution().parentCheck } })
    expect(unchecked).toMatchObject({ valid: false, parentInvalid: true })
  })
})

async function projectDeps(input: {
  drafts?: Record<string, Record<string, unknown>>
  projectRecords?: ProjectRecord[]
  projects?: string[]
} = {}) {
  const drafts = input.drafts ?? {}
  const references = await readModelReferenceResolution(input.projectRecords ?? [])
  return {
    draftField: vi.fn((key: string, field: string, fallback: unknown) => (
      Object.prototype.hasOwnProperty.call(drafts[key] ?? {}, field) ? at(drafts, key)[field] : fallback
    )),
    hasDraftField: vi.fn((key: string, field: string) => Object.prototype.hasOwnProperty.call(drafts[key] ?? {}, field)),
    references,
    projectNameAvailability: namesTaken(...(input.projects ?? [])),
    projectParticipantIdsFor: vi.fn((key: string, record?: ProjectRecord) => {
      if (!Object.prototype.hasOwnProperty.call(drafts[key] ?? {}, 'members')) return record?.members ?? []
      return drafts[key]?.members as string[]
    }),
  }
}


