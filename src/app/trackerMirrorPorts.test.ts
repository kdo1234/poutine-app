import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import type { MirrorLink } from '../domain/trackerMirror/mirrorTypes'
import type { TaskRecord } from '../domain/types'
import type { PersonRecord, TeamRecord } from '../domain/types'
import { createAppMirrorTaskStore, createAppMirrorTrackerAccounts, createGitMirrorChangeOwner, createReadModelMirrorTeamPort, prefetchingMirrorTaskStore, readModelMirrorPersonLookup, type AppMirrorPortDeps } from './trackerMirrorPorts'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { ReadModelUnavailableError } from '../services/readModel/client/types'
import { makeEmptyObjectMutationReport, type SaveObjectRequest } from './objectMutationCoordinator'
import { at } from '../test/at';

const root = '/vault'

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', { id, name: id, status: 'new', assignees: [], urgent: false, projectId: 'project_alpha', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', ...overrides })
}

function harness(tasks: TaskRecord[], pageLimit = 2, options: { cap?: number } = {}) {
  const files = new Map(tasks.map((record) => [`${root}/task/${record.id}.toml`, serializeWorkspaceObject('task', record, { preserveUnknownFrom: null })]))
  const saves: SaveObjectRequest[] = []
  const queries: unknown[] = []
  const deps: AppMirrorPortDeps = {
    vaultPath: root,
    readModel: () => fakeReadModelReader({
      listRows: ({ input }) => {
        queries.push(input)
        const projectId = (input.filters as { projectId?: string } | undefined)?.projectId
        const matching = tasks.filter((record) => record.projectId === projectId)
        const limit = Math.min(input.page.limit, options.cap ?? input.page.limit)
        return { rows: matching.slice(input.page.offset, input.page.offset + limit).map((record) => ({ id: record.id })), totalCount: matching.length, page: { limit, offset: input.page.offset } } as never
      },
    }),
    saveObjectMutation: (request) => {
      saves.push(request)
      return Promise.resolve(makeEmptyObjectMutationReport())
    },
    readVaultText: (path) => Promise.resolve(files.get(path) ?? null),
    listPageSize: pageLimit,
  }
  return { store: createAppMirrorTaskStore(deps), saves, queries, files }
}

describe('app mirror task store', () => {
  it('lists every task of the project (archived too) through the read model, reading full records from disk', async () => {
    const { store, queries } = harness([task('task_a'), task('task_b', { archived: true, assignees: ['person_x'] }), task('task_c'), task('task_other', { projectId: 'project_other' })])
    const listed = await store.listProjectTasks('project_alpha')
    expect(listed.map((record) => record.id).sort()).toEqual(['task_a', 'task_b', 'task_c'])
    expect(listed.find((record) => record.id === 'task_b')).toMatchObject({ archived: true, assignees: ['person_x'] })
    expect(queries[0]).toMatchObject({ kind: 'task', filters: { projectId: 'project_alpha', archive: 'withArchived', status: 'all' } })
  })

  it('reads past a page the read model capped below the size that was asked for', async () => {
    const tasks = Array.from({ length: 5 }, (_, index) => task(`task_${index}`))
    const { store, queries } = harness(tasks, 10, { cap: 2 })
    expect((await store.listProjectTasks('project_alpha')).map((record) => record.id)).toEqual(['task_0', 'task_1', 'task_2', 'task_3', 'task_4'])
    expect(queries.map((query) => (query as { page: { offset: number } }).page.offset)).toEqual([0, 2, 4])
  })

  it('fails listing when the vault index is not loaded (never an empty project)', async () => {
    const store = createAppMirrorTaskStore({ vaultPath: root, readModel: () => testReadModelReader(null), saveObjectMutation: () => Promise.resolve(makeEmptyObjectMutationReport()) })
    await expect(store.listProjectTasks('project_alpha')).rejects.toThrow('The vault index is not ready yet.')
  })

  it('reads a single task and reports a deleted one as null', async () => {
    const { store } = harness([task('task_a')])
    expect((await store.readTask('task_a'))?.name).toBe('task_a')
    expect(await store.readTask('task_gone')).toBeNull()
  })

  it('throws for a task file that exists but cannot be parsed (READ-2: unreadable is never "deleted")', async () => {
    const { store, files } = harness([task('task_a'), task('task_b')])
    files.set(`${root}/task/task_b.toml`, 'name = "unterminated\n[[[')
    await expect(store.readTask('task_b')).rejects.toThrow(/task_b/)
    await expect(store.patchTask('task_b', { name: 'x' })).rejects.toThrow(/task_b/)
    // A listing reads the other tasks; the unreadable one is left out (the engine meets it through readTask).
    expect((await store.listProjectTasks('project_alpha')).map((record) => record.id)).toEqual(['task_a'])
  })

  it('creates and patches through the object mutation coordinator', async () => {
    const { store, saves } = harness([task('task_a')])
    await store.createTask(task('task_new'))
    await store.patchTask('task_a', { name: 'Renamed' })
    expect(saves.map((request) => [request.kind, request.object.id, request.source])).toEqual([['task', 'task_new', 'orchestrator'], ['task', 'task_a', 'orchestrator']])
    expect(at(saves, 1).previous).toMatchObject({ name: 'task_a' })
    expect(at(saves, 1).object).toMatchObject({ name: 'Renamed' })
  })
})

describe('readModelMirrorPersonLookup', () => {
  const ana = { id: 'person_a', firstName: 'Ana', lastName: 'Silva', emails: ['ana@x.io'], favorite: false, archived: false, createdAt: '', updatedAt: '' }

  it('answers each question with a bounded lookup (never the whole person table), kept for the run', async () => {
    const asked: string[] = []
    const people = readModelMirrorPersonLookup(fakeReadModelReader({
      personCandidatesByIds: ({ ids }) => {
        asked.push(`byIds:${ids.join(',')}`)
        return ids.includes('person_a') ? [ana] : []
      },
      personIdsForEmail: ({ email }) => {
        asked.push(`email:${email}`)
        return email === 'ana@x.io' ? ['person_a'] : []
      },
      personNameMatches: ({ query }) => {
        asked.push(`name:${query}`)
        return { name: query === 'Ana Silva' ? [ana] : [], firstName: query === 'Ana' ? [ana] : [], prefix: [], fuzzy: [] }
      },
    }))
    expect((await people.byId('person_a'))?.emails).toEqual(['ana@x.io'])
    expect(await people.byId('person_nobody')).toBeNull()
    expect((await people.byEmail('ana@x.io')).map((person) => person.id)).toEqual(['person_a'])
    expect((await people.byEmail(' Ana@X.io ')).map((person) => person.id)).toEqual(['person_a'])
    expect(await people.byEmail('bo@x.io')).toEqual([])
    expect((await people.nameCandidates('Ana Silva')).map((person) => person.id)).toEqual(['person_a'])
    expect((await people.nameCandidates('Ana')).map((person) => person.id)).toEqual(['person_a'])
    await people.byId('person_a')
    await people.nameCandidates('Ana')
    expect(asked).toEqual(['byIds:person_a', 'byIds:person_nobody', 'email:ana@x.io', 'byIds:person_a', 'email:bo@x.io', 'name:Ana Silva', 'name:Ana'])
  })

  it('defers the run when the read model is unavailable (READ-2: unknown is never nobody)', async () => {
    const unavailable = () => { throw new ReadModelUnavailableError(['vault_test']) }
    const people = readModelMirrorPersonLookup(fakeReadModelReader({ personCandidatesByIds: unavailable, personIdsForEmail: unavailable, personNameMatches: unavailable }))
    await expect(people.byId('person_a')).rejects.toThrow('The vault index is not ready yet.')
    await expect(people.byEmail('ana@x.io')).rejects.toThrow('The vault index is not ready yet.')
    await expect(people.nameCandidates('Ana')).rejects.toThrow('The vault index is not ready yet.')
  })

  it('redirects the ids it prefetched', async () => {
    const asked: string[][] = []
    const people = readModelMirrorPersonLookup(fakeReadModelReader({
      personRedirects: ({ ids }) => {
        asked.push([...ids])
        return (ids.includes('person_old') ? { person_old: 'person_a' } : {}) as Record<string, string>
      },
    }))
    expect(people.redirect('person_old')).toBeNull()
    await people.prefetchRedirects(['person_old', 'person_a', 'person_old'])
    await people.prefetchRedirects(['person_old'])
    expect(asked).toEqual([['person_old', 'person_a']])
    expect(people.redirect('person_old')).toBe('person_a')
    expect(people.redirect('person_a')).toBeNull()
  })

  it('looks up the merge survivors of every assignee of the tasks a run reads', async () => {
    const asked: string[][] = []
    const people = readModelMirrorPersonLookup(fakeReadModelReader({
      personRedirects: ({ ids }) => {
        asked.push([...ids])
        return (ids.includes('person_old00001') ? { person_old00001: 'person_a0000001' } : {}) as Record<string, string>
      },
    }))
    const { store } = harness([task('task_a', { assignees: ['person_old00001'] }), task('task_b', { projectId: 'project_other', assignees: ['person_b0000001'] })])
    const runStore = prefetchingMirrorTaskStore(store, people)
    await runStore.listProjectTasks('project_alpha')
    expect(people.redirect('person_old00001')).toBe('person_a0000001')
    await runStore.readTask('task_b')
    expect(asked).toEqual([['person_old00001'], ['person_b0000001']])
  })
})

const mirrorLink: MirrorLink = {
  id: 'mirror_one',
  tracker: 'mock',
  siteUrl: 'http://127.0.0.1:4010',
  external: { projectKey: 'MOCK' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}

describe('createReadModelMirrorTeamPort', () => {
  /** A reader over a real read model holding these teams. */
  async function teamsReader(teams: Array<{ id: string; name: string; archived?: boolean }>) {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: teams.map((team) => ({ ...createBlankObjectRecord('team'), ...team }) as TeamRecord) })
    return testReadModelReader(index)
  }
  const port = async (teams: Array<{ id: string; name: string; archived?: boolean }>, extra: Partial<Parameters<typeof createReadModelMirrorTeamPort>[0]> = {}) =>
    createReadModelMirrorTeamPort({ readModel: await teamsReader(teams), ...extra })

  it('maps an external team to the one Poutine team with that exact title, case-insensitively', async () => {
    const teams = await port([{ id: 'team_design', name: 'Design' }])
    expect(await teams.teamForExternal(mirrorLink, { externalId: 'grp-1', name: 'design' })).toBe('team_design')
  })

  it('finds a team beyond any capped page of team rows (a bounded exact-title lookup, READ-1)', async () => {
    const many = Array.from({ length: 300 }, (_, index) => ({ id: `team_t${String(index).padStart(4, '0')}`, name: `Team ${String(index).padStart(4, '0')}` }))
    const teams = await port([...many, { id: 'team_zz_last', name: 'Zz Last' }])
    expect(await teams.teamForExternal(mirrorLink, { externalId: 'grp-z', name: 'Zz Last' })).toBe('team_zz_last')
  })

  it('leaves a name that two teams share unmapped (KIND-3: exactly one id or unresolved)', async () => {
    const teams = await port([{ id: 'team_design_a', name: 'Design' }, { id: 'team_design_b', name: 'Design' }])
    expect(await teams.teamForExternal(mirrorLink, { externalId: 'grp-1', name: 'Design' })).toBeNull()
  })

  it('maps an archived team when no active team has the title', async () => {
    const teams = await port([{ id: 'team_old', name: 'Legacy', archived: true }])
    expect(await teams.teamForExternal(mirrorLink, { externalId: 'grp-3', name: 'Legacy' })).toBe('team_old')
  })

  it('defers when the read model cannot answer (READ-2: unknown is never "no team")', async () => {
    const teams = createReadModelMirrorTeamPort({ readModel: testReadModelReader(null) })
    await expect(Promise.resolve(teams.teamForExternal(mirrorLink, { externalId: 'grp-1', name: 'Design' }))).rejects.toThrow()
  })

  it('leaves an unrecognized external team unmapped — the mirror never creates a team', async () => {
    const teams = await port([{ id: 'team_design', name: 'Design' }])
    expect(await teams.teamForExternal(mirrorLink, { externalId: 'grp-2', name: 'Ghosts' })).toBeNull()
  })

  it('has no external ref for a team an inbound listing never mentioned', async () => {
    const teams = await port([{ id: 'team_design', name: 'Design' }])
    expect(teams.externalForTeam(mirrorLink, 'team_design')).toBeNull()
  })

  it('remembers a matched team for the push direction, for the rest of the run', async () => {
    const teams = await port([{ id: 'team_design', name: 'Design' }])
    await teams.teamForExternal(mirrorLink, { externalId: 'grp-1', name: 'Design' })
    expect(teams.externalForTeam(mirrorLink, 'team_design')).toEqual({ externalId: 'grp-1', name: 'Design' })
  })

  it('falls back to a mapping learned by an earlier run when nothing matched this run', async () => {
    const teams = await port([], { knownExternalTeams: () => ({ team_ops: { externalId: 'grp-9', name: 'Ops' } }) })
    expect(teams.externalForTeam(mirrorLink, 'team_ops')).toEqual({ externalId: 'grp-9', name: 'Ops' })
  })

  it('calls onTeamMatched when a new mapping is learned, so the caller can persist it', async () => {
    const matched: Array<[string, { externalId: string; name?: string }]> = []
    const teams = await port([{ id: 'team_design', name: 'Design' }], { onTeamMatched: (id, ref) => matched.push([id, ref]) })
    await teams.teamForExternal(mirrorLink, { externalId: 'grp-1', name: 'Design' })
    expect(matched).toEqual([['team_design', { externalId: 'grp-1', name: 'Design' }]])
  })

  it('delegates isTeamId to the domain pattern', async () => {
    const teams = await port([])
    expect(teams.isTeamId('team_abc123')).toBe(true)
    expect(teams.isTeamId('person_abc')).toBe(false)
  })
})

describe('app mirror tracker accounts', () => {
  it('reads the link site\'s accounts from the read model and adds one to the person on disk', async () => {
    const ana: PersonRecord = recordWithDefaults('person', { id: 'person_ana', firstName: 'Ana', lastName: '', emails: ['ana@example.com'], primaryEmail: 'ana@example.com', external: { source: 'rest', managedFields: ['firstName'], trackerAccounts: ['jira-other:x'] }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })
    const files = new Map([[`${root}/person/person_ana.toml`, serializeWorkspaceObject('person', ana, { preserveUnknownFrom: null })]])
    const saves: SaveObjectRequest[] = []
    const prefixes: string[] = []
    const accounts = await createAppMirrorTrackerAccounts({
      vaultPath: root,
      readModel: () => fakeReadModelReader({
        personTrackerAccounts: ({ prefix }) => {
          prefixes.push(prefix)
          return [{ account: 'jira-acme:557058:bo', personId: 'person_bo' }]
        },
      }),
      saveObjectMutation: (request) => {
        saves.push(request)
        return Promise.resolve(makeEmptyObjectMutationReport())
      },
      readVaultText: (path) => Promise.resolve(files.get(path) ?? null),
      now: () => new Date('2026-09-27T10:00:00.000Z'),
    }, 'jira-acme:')
    expect(prefixes).toEqual(['jira-acme:'])
    expect(accounts.personFor('jira-acme:557058:bo')).toBe('person_bo')
    expect(accounts.personIds()).toEqual(['person_bo'])
    expect(accounts.accountsOf('person_bo')).toEqual(['jira-acme:557058:bo'])
    await accounts.add('person_ana', 'jira-acme:557058:ana')
    expect(saves).toHaveLength(1)
    expect(saves[0]?.object).toMatchObject({ id: 'person_ana', updatedAt: '2026-09-27T10:00:00.000Z', external: { source: 'rest', managedFields: ['firstName'], trackerAccounts: ['jira-acme:557058:ana', 'jira-other:x'] } })
    expect(accounts.personFor('jira-acme:557058:ana')).toBe('person_ana')
    await accounts.add('person_ana', 'jira-acme:557058:ana')
    expect(saves).toHaveLength(1)
  })
})

describe('createGitMirrorChangeOwner', () => {
  const device = 'd6a96a70-f577-45c4-9c86-f61696af71f5'
  const save = (id: string, at: string) => `save: macos Alex’s MacBook Pro ${id} ${at}`
  const owner = (entries: Array<{ subject: string; committedAt: string }> | 'fails' | 'no-history', localDeviceId = device) => {
    const asked: string[] = []
    const history = entries === 'no-history'
      ? undefined
      : async (_root: string, path: string) => {
        asked.push(path)
        if (entries === 'fails') return { ok: false as const, reason: 'git failed' }
        return { ok: true as const, entries }
      }
    return { asked, ownerOf: createGitMirrorChangeOwner({ vaultPath: root, localDeviceId: () => localDeviceId, history }) }
  }

  it('a change this device saved is its own, with the commit time', async () => {
    const { asked, ownerOf } = owner([{ subject: save(device, '2026-11-01T01:29:40.475Z'), committedAt: '2026-11-01T01:29:40.000Z' }])
    expect(await ownerOf('task_a')).toEqual({ own: true, changedAt: new Date('2026-11-01T01:29:40.000Z') })
    expect(asked).toEqual(['/vault/task/task_a.toml'])
  })

  it('another device\'s save is not this device\'s, and says when it was made', async () => {
    const { ownerOf } = owner([{ subject: save('5fdffc7c-5e0c-423b-85ea-d85e39905514', '2026-11-01T01:31:04.573Z'), committedAt: '2026-11-01T01:31:04.000Z' }])
    expect(await ownerOf('task_a')).toEqual({ own: false, changedAt: new Date('2026-11-01T01:31:04.000Z') })
  })

  it('matches the device id as a whole word, never as part of another id', async () => {
    const { ownerOf } = owner([{ subject: save(`${device}-2`, '2026-11-01T01:31:04.573Z'), committedAt: '2026-11-01T01:31:04.000Z' }])
    expect((await ownerOf('task_a')).own).toBe(false)
  })

  it('counts as its own when it can\'t tell: no sync identity, no history API, no commit, a failed read', async () => {
    const commit = [{ subject: save('5fdffc7c-5e0c-423b-85ea-d85e39905514', 'x'), committedAt: '2026-11-01T01:31:04.000Z' }]
    expect(await owner(commit, '').ownerOf('task_a')).toEqual({ own: true })
    expect(await owner('no-history').ownerOf('task_a')).toEqual({ own: true })
    expect(await owner([]).ownerOf('task_a')).toEqual({ own: true })
    expect(await owner('fails').ownerOf('task_a')).toEqual({ own: true })
  })

  it('an unreadable commit time leaves the change undated', async () => {
    const { ownerOf } = owner([{ subject: save('5fdffc7c-5e0c-423b-85ea-d85e39905514', 'x'), committedAt: 'not a time' }])
    expect(await ownerOf('task_a')).toEqual({ own: false })
  })
})
