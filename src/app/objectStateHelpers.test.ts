// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ObjectStateHelpersDeps } from './objectStateHelperDeps'
import { makeObjectStateHelpers } from './objectStateHelpers'
import { kindMapFixture } from '../test/kindMapFixture'
import type { KindRecords } from '../domain/workspaceObjects'
import type { ProjectRecord, TeamRecord } from '../domain/types'
import { createBlankObjectRecord } from '../domain/objectCreation'
import type { ReadModelView } from '../services/readModel/client/types'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import { testReadModelReader, testReadModelView } from '../test/readModelTestClient'
import { taskRecordFixture, projectRecord } from '../test/recordFixtures'

describe('objectStateHelpers project editor state', () => {
  it('does not mark a persisted project dirty when no draft fields are present', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = projectRecord({ description: '', createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: parent.id, ownerId: 'person_owner', members: ['person_member'] })

    const state = makeObjectStateHelpers(deps({
      records: kindMapFixture<KindRecords>(() => [], { project: [parent, child] }),
      readModelView: testReadModelView(await indexOf([parent, child])),
      objectFieldDrafts: {},
    })).editorStates.project(child.id)

    expect(state).toEqual({ dirty: false, valid: true })
  })

  it('treats a project as not valid while its name cannot be checked (no read model)', () => {
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child' })
    const state = makeObjectStateHelpers(deps({ records: kindMapFixture<KindRecords>(() => [], { project: [child] }), objectFieldDrafts: {} })).editorStates.project(child.id)
    expect(state.valid).toBe(false)
  })

  it('rejects a rename onto a name an unloaded project holds', async () => {
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child' })
    const unloaded = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_far', name: 'Far Away' })
    const state = makeObjectStateHelpers(deps({
      records: kindMapFixture<KindRecords>(() => [], { project: [child] }),
      readModelView: testReadModelView(await indexOf([child, unloaded])),
      objectFieldDrafts: { project_child: { name: 'far away' } },
    })).editorStates.project(child.id)
    expect(state.valid).toBe(false)
  })

  it('marks a persisted project dirty when a reference field is explicitly cleared', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: parent.id })

    const state = makeObjectStateHelpers(deps({
      records: kindMapFixture<KindRecords>(() => [], { project: [parent, child] }),
      readModelView: testReadModelView(await indexOf([parent, child])),
      objectFieldDrafts: { project_child: { parentProjectId: '' } },
    })).editorStates.project(child.id)

    expect(state).toEqual({ dirty: true, valid: true })
  })

  it('answers an event-time editor state through the client (no render answer needed)', async () => {
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_child', name: 'Child' })
    const unloaded = projectRecord({ description: '', members: [], createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-02T10:00:00.000Z', id: 'project_far', name: 'Far Away' })
    const index = await indexOf([child, unloaded])
    const helpers = makeObjectStateHelpers(deps({ records: kindMapFixture<KindRecords>(() => [], { project: [child] }), objectFieldDrafts: { project_child: { name: 'far away' } } }))
    expect(await resolveReadModelView(testReadModelReader(index), (view) => helpers.editorStatesFor(view).editorStates.project(child.id).valid)).toBe(false)
    const renamed = makeObjectStateHelpers(deps({ records: kindMapFixture<KindRecords>(() => [], { project: [child] }), objectFieldDrafts: { project_child: { name: 'Brand new' } } }))
    expect(await resolveReadModelView(testReadModelReader(index), (view) => renamed.editorStatesFor(view).editorStates.project(child.id).valid)).toBe(true)
  })
})

describe('objectStateHelpers team cycles', () => {
  const storage = createBlankObjectRecord('team', { id: 'team_storage', name: 'Storage', subteams: [] }) as TeamRecord
  const edges = [{ teamId: 'team_platform', subteamId: 'team_infra' }, { teamId: 'team_infra', subteamId: 'team_storage' }]
  const drafts = { team_storage: { subteams: ['team_platform'] } }

  function edgesView(status: 'success' | 'loading'): ReadModelView {
    return {
      scope: 'vault_test',
      read: () => undefined,
      state: (op: string) => (op === 'teamSubteamEdges'
        ? { data: status === 'success' ? edges : undefined, status, error: undefined, isFetching: status !== 'success' }
        : { data: undefined, status: 'success', error: undefined, isFetching: false }),
      withScope() { return edgesView(status) },
    } as unknown as ReadModelView
  }

  it('rejects a sub-team cycle the loaded teams do not show, once the read model has the graph', () => {
    const loadedOnly = makeObjectStateHelpers(deps({ records: kindMapFixture<KindRecords>(() => [], { team: [storage] }), objectFieldDrafts: drafts })).editorStates.team(storage)
    expect(loadedOnly).toEqual({ dirty: true, valid: true })
    const withEdges = makeObjectStateHelpers(deps({
      records: kindMapFixture<KindRecords>(() => [], { team: [storage] }), objectFieldDrafts: drafts, readModelView: edgesView('success'),
    })).editorStates.team(storage)
    expect(withEdges).toEqual({ dirty: true, valid: false })
    const waiting = makeObjectStateHelpers(deps({
      records: kindMapFixture<KindRecords>(() => [], { team: [storage] }), objectFieldDrafts: drafts, readModelView: edgesView('loading'),
    })).editorStates.team(storage)
    expect(waiting).toEqual({ dirty: true, valid: false })
  })
})

describe('objectStateHelpers sequences', () => {
  it('numbers a new task past an unloaded task of the same project (vault-wide MAX through the client)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_far', name: 'Far', projectId: 'project_p', sequence: 7 })] })
    const helpers = makeObjectStateHelpers(deps({ readModel: testReadModelReader(index) }))
    await expect(helpers.nextTaskSequenceForContext({ kind: 'project', id: 'project_p' })).resolves.toBe(8)
    await expect(makeObjectStateHelpers(deps()).nextTaskSequenceForContext({ kind: 'project', id: 'project_p' })).resolves.toBe(1)
  })
})

async function indexOf(projects: ProjectRecord[]) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects: projects })
  return index
}

function deps(overrides: Partial<ObjectStateHelpersDeps> = {}): ObjectStateHelpersDeps {
  const objectFieldDrafts = overrides.objectFieldDrafts ?? {}
  return {
    tasks: [],
    notes: [],
    records: kindMapFixture<KindRecords>(() => []),
    objectFieldDrafts,
    draftField: <T,>(key: string, field: string, fallback: T) => (
      objectFieldDrafts[key]?.[field] !== undefined ? objectFieldDrafts[key][field] : fallback
    ) as T,
    taskEditorDraft: vi.fn() as never,
    projectParticipantIdsFor: vi.fn((key: string, record?: ProjectRecord) => {
      if (objectFieldDrafts[key]?.participant === undefined) return record?.members ?? []
      return objectFieldDrafts[key].participant as string[]
    }),
    transcriptDraftValuesFor: () => ({ transcriptProjectDraftValue: vi.fn(() => ''), transcriptTaskDraftValue: vi.fn(() => '') }),
    ...overrides,
  }
}


