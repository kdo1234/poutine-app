import { recordWithDefaults } from '../../domain/newRecord'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockAsanaServer, type MockAsanaServer } from '../../test/mockTracker/mockAsanaServer'
import { personDirectoryFromCandidates } from '../../domain/personResolver'
import type { PersonRecord, TaskRecord } from '../../domain/types'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory, type MirrorConflictInbox, type MirrorRecordStore, type MirrorTaskStore, type MirrorTeamPort } from '../../domain/trackerMirror/mirrorPorts'
import type { MirrorClashConflict } from '../../domain/trackerMirror/mirrorConflicts'
import { runMirrorLink, type MirrorRunContext } from '../../domain/trackerMirror/mirrorEngine'
import { mirrorTaskIdForExternal } from '../../domain/trackerMirror/mirrorPoutineFields'
import type { MirrorLink, MirrorRecord } from '../../domain/trackerMirror/mirrorTypes'
import { createAsanaConnector } from './asanaConnector'
import { fetchTrackerTransport } from './trackerHttp'

/**
 * J3 end to end: the J1 mirror engine driving the Asana connector against the
 * mock Asana server (never a real Asana), with in-memory Poutine ports.
 */
const projectId = 'project_alpha'
let server: MockAsanaServer
let tasks: Map<string, TaskRecord>
let people: PersonRecord[]
let savedRecords: MirrorRecord[]
let conflicts: Map<string, MirrorClashConflict>
let taskWrites: number
let clock: number

const at = '2026-01-01T00:00:00Z'
const person = (id: string, first: string, email: string): PersonRecord => (recordWithDefaults('person', { id, firstName: first, lastName: '', emails: [email], primaryEmail: email, createdAt: at, updatedAt: at }))

function link(overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_asana',
    tracker: 'asana',
    siteUrl: server.url,
    external: { projectKey: server.projectGid },
    poutineProjectId: projectId,
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', { id, name: id, status: 'new', assignees: [], urgent: false, projectId, createdAt: at, updatedAt: at, ...overrides })
}

/** Name-matching team port, as src/app/trackerMirrorPorts.ts wires T1. */
function teamPort(rows: Array<{ id: string; title: string }>): MirrorTeamPort {
  const learned = new Map<string, { externalId: string; name?: string }>()
  return {
    isTeamId: (id) => id.startsWith('team_'),
    teamForExternal: (_link, ref) => {
      const row = rows.find((candidate) => candidate.title.toLowerCase() === (ref.name ?? '').toLowerCase())
      if (!row) return null
      learned.set(row.id, { externalId: ref.externalId, ...(ref.name ? { name: ref.name } : {}) })
      return row.id
    },
    externalForTeam: (_link, teamId) => learned.get(teamId) ?? null,
  }
}

const taskStore: MirrorTaskStore = {
  listProjectTasks: (id) => Promise.resolve([...tasks.values()].filter((candidate) => candidate.projectId === id).map((candidate) => ({ ...candidate }))),
  readTask: (id) => Promise.resolve(tasks.has(id) ? { ...tasks.get(id) as TaskRecord } : null),
  createTask: (record) => {
    taskWrites += 1
    tasks.set(record.id, { ...record })
    return Promise.resolve()
  },
  patchTask: (id, patch) => {
    taskWrites += 1
    tasks.set(id, { ...tasks.get(id) as TaskRecord, ...patch })
    return Promise.resolve()
  },
}

const records: MirrorRecordStore = {
  load: () => Promise.resolve(structuredClone(savedRecords)),
  save: (_linkId, next) => {
    savedRecords = structuredClone(next)
    return Promise.resolve()
  },
}

const inbox: MirrorConflictInbox = {
  openConflictIds: () => Promise.resolve(new Set(conflicts.keys())),
  record: (conflict) => {
    conflicts.set(conflict.id, conflict)
    return Promise.resolve()
  },
}

let teams: MirrorTeamPort

function context(overrides: Partial<MirrorRunContext> = {}): MirrorRunContext {
  return {
    link: link(),
    connector: createAsanaConnector(fetchTrackerTransport(server.url, server.token), { sleep: () => Promise.resolve() }),
    tasks: taskStore,
    people: createMirrorPeoplePort({
      people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates(people)),
      createPerson: (created) => {
        people.push(created)
        return Promise.resolve()
      },
      vaultId: 'vault_test',
      now: () => new Date(clock),
    }),
    teams,
    inbox,
    records,
    now: () => new Date((clock += 1000)),
    ...overrides,
  }
}

const writeRequests = () => server.requestLog().filter((entry) => entry.method !== 'GET')
const noChanges = { createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 }

beforeEach(async () => {
  server = await startMockAsanaServer({
    users: [
      { gid: 'u-ana', email: 'ana@example.com', name: 'Ana Silva' },
      { gid: 'u-bo', email: 'bo@example.com', name: 'Bo Chen' },
    ],
    teams: [{ gid: 't-eng', name: 'Engineering' }],
    teamField: { name: 'Team', subtype: 'enum', options: ['Engineering'] },
  })
  tasks = new Map()
  people = [person('person_ana', 'Ana', 'ana@example.com'), person('person_bo', 'Bo', 'bo@example.com')]
  savedRecords = []
  conflicts = new Map()
  taskWrites = 0
  clock = Date.parse('2026-09-27T10:00:00.000Z')
  teams = teamPort([{ id: 'team_eng', title: 'Engineering' }])
})

afterEach(async () => {
  await server.close()
})

describe('Asana mirror — both ways, then quiet', () => {
  it('imports Asana tasks, pushes Poutine tasks, and a second poll writes nothing anywhere', async () => {
    const remote = server.seedTask({ name: 'From Asana', section: 'Doing', due_on: '2026-10-02', assignee: 'u-bo', teams: ['Engineering'] })
    tasks.set('task_local', task('task_local', { name: 'From Poutine', status: 'open', assignees: ['person_ana', 'person_bo'], dueDate: '2026-10-05' }))

    const first = await runMirrorLink(context())

    expect(first.error).toBeUndefined()
    expect(first.itemErrors).toEqual([])
    expect(first.counts).toMatchObject({ createdLocal: 1, createdRemote: 1 })
    expect(tasks.get(mirrorTaskIdForExternal(link(), remote.gid))).toMatchObject({ name: 'From Asana', status: 'open', dueDate: '2026-10-02', assignees: ['person_bo', 'team_eng'] })
    const pushed = server.tasks().find((candidate) => candidate.external?.data === 'task_local')
    expect(pushed).toMatchObject({ name: 'From Poutine', assignee: 'u-ana', due_on: '2026-10-05', completed: false, section: server.sectionGid('Doing') })

    server.clearRequestLog()
    const writes = taskWrites
    const second = await runMirrorLink(context())
    expect(second.counts).toEqual(noChanges)
    expect(writeRequests()).toEqual([])
    expect(taskWrites).toBe(writes)
    expect(tasks.get('task_local')?.assignees).toEqual(['person_ana', 'person_bo'])
  })

  it('Asana completing a task marks it done; a Poutine status moves the Asana section; incremental runs push too', async () => {
    const remote = server.seedTask({ name: 'x', section: 'To do' })
    const first = await runMirrorLink(context())
    const taskId = mirrorTaskIdForExternal(link(), remote.gid)
    expect(tasks.get(taskId)?.status).toBe('new')

    server.editTask(remote.gid, { completed: true })
    const second = await runMirrorLink(context({ since: first.remoteCursor }))
    expect(tasks.get(taskId)).toMatchObject({ status: 'done' })

    tasks.set(taskId, { ...tasks.get(taskId) as TaskRecord, status: 'open' })
    await runMirrorLink(context({ since: second.remoteCursor }))
    expect(server.task(remote.gid)).toMatchObject({ completed: false, section: server.sectionGid('Doing') })
  })
})

describe('Asana mirror — clashes and deletes', () => {
  it('the same field changed on both sides goes to the conflict inbox; other fields still sync', async () => {
    const remote = server.seedTask({ name: 'Title', section: 'To do' })
    await runMirrorLink(context())
    const taskId = mirrorTaskIdForExternal(link(), remote.gid)
    tasks.set(taskId, { ...tasks.get(taskId) as TaskRecord, name: 'Poutine title', dueDate: '2026-11-01' })
    server.editTask(remote.gid, { name: 'Asana title' })

    const summary = await runMirrorLink(context())

    expect(summary.counts.conflicts).toBe(1)
    expect([...conflicts.values()].map((conflict) => conflict.id)).toEqual([`tracker-mirror:mirror_asana:${taskId}:name`])
    expect(server.task(remote.gid)).toMatchObject({ name: 'Asana title', due_on: '2026-11-01' })
    expect(tasks.get(taskId)?.name).toBe('Poutine title')
  })

  it('a Poutine archive completes and tags the Asana task (never deletes) and keeps the Poutine status', async () => {
    tasks.set('task_local', task('task_local', { status: 'open' }))
    await runMirrorLink(context())
    tasks.set('task_local', { ...tasks.get('task_local') as TaskRecord, archived: true })

    const summary = await runMirrorLink(context())

    expect(summary.counts.archivedRemote).toBe(1)
    const pushed = server.tasks()[0]
    expect(pushed).toMatchObject({ completed: true, tags: [server.tagGid('Archived')] })
    expect(server.requestLog().some((entry) => entry.method === 'DELETE')).toBe(false)
    server.clearRequestLog()
    const writes = taskWrites
    await runMirrorLink(context())
    expect(writeRequests()).toEqual([])
    expect(taskWrites).toBe(writes)
    expect(tasks.get('task_local')).toMatchObject({ status: 'open', archived: true })
  })

  it('an Asana delete archives the Poutine task on the next full listing', async () => {
    const remote = server.seedTask({ name: 'doomed' })
    await runMirrorLink(context())
    server.deleteTask(remote.gid)
    const summary = await runMirrorLink(context())
    expect(summary.counts.archivedLocal).toBe(1)
    expect(tasks.get(mirrorTaskIdForExternal(link(), remote.gid))?.archived).toBe(true)
  })
})

describe('Asana mirror — teams and people', () => {
  it('pushes a Poutine team assignment into the Team field once Asana has shown the team', async () => {
    server.seedTask({ name: 'teamed', teams: ['Engineering'] })
    tasks.set('task_local', task('task_local', { assignees: ['team_eng'] }))
    await runMirrorLink(context())
    await runMirrorLink(context())
    const pushed = server.tasks().find((candidate) => candidate.external?.data === 'task_local')
    expect(pushed?.customValues[server.teamFieldGid ?? '']).toHaveLength(1)
    server.clearRequestLog()
    await runMirrorLink(context())
    expect(writeRequests()).toEqual([])
  })

  it('an unknown Asana assignee becomes an email-keyed person', async () => {
    server.addUser({ gid: 'u-cy', email: 'cy@example.com', name: 'Cy Diaz' })
    const remote = server.seedTask({ name: 'x', assignee: 'u-cy' })
    await runMirrorLink(context())
    const [assignee] = tasks.get(mirrorTaskIdForExternal(link(), remote.gid))?.assignees ?? []
    expect(people.find((candidate) => candidate.id === assignee)).toMatchObject({ firstName: 'Cy', lastName: 'Diaz', primaryEmail: 'cy@example.com' })
  })
})

describe('Asana mirror — rate limits', () => {
  it('stops the run on a long 429 and reports how long Asana asked to wait', async () => {
    server.seedTask({ name: 'x' })
    server.rateLimitNext(1, 90)
    const summary = await runMirrorLink(context())
    expect(summary).toMatchObject({ errorCode: 'rate-limited', retryAfterMs: 90_000 })
    expect(tasks.size).toBe(0)
  })
})
