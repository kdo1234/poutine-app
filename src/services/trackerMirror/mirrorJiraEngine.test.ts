import { recordWithDefaults } from '../../domain/newRecord'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockTrackerServer, type MockTrackerServer } from '../../test/mockTracker/mockTrackerServer'
import type { MockJiraFlavor } from '../../test/mockTracker/mockJira'
import { createJiraConnector, jiraArchivedLabel } from './jiraConnector'
import { createMockTrackerConnector } from './mockTrackerConnector'
import { fetchTrackerTransport, type TrackerTransport } from './trackerHttp'
import { personDirectoryFromCandidates } from '../../domain/personResolver'
import type { PersonRecord, TaskRecord } from '../../domain/types'
import type { MirrorClashConflict } from '../../domain/trackerMirror/mirrorConflicts'
import { runMirrorLink, type MirrorRunContext } from '../../domain/trackerMirror/mirrorEngine'
import { mirrorTrackerAccountKey } from '../../domain/trackerMirror/mirrorLinks'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory, noMirrorTeams, type MirrorConflictInbox, type MirrorRecordStore, type MirrorTaskStore } from '../../domain/trackerMirror/mirrorPorts'
import { mirrorTaskIdForExternal } from '../../domain/trackerMirror/mirrorPoutineFields'
import type { MirrorLink, MirrorRecord } from '../../domain/trackerMirror/mirrorTypes'

/**
 * The mirror engine end to end against the mock Jira, both flavours (J2):
 * Jira holds one assignee and, on Cloud, may show only an accountId — the
 * engine keeps extra Poutine assignees Poutine-only and remembers accountIds
 * on people (`[external] trackerAccounts`) so polling never churns.
 */
const projectId = 'project_alpha'
const ids = { cloud: { ana: '557058:ana', bo: '557058:bo', zed: '557058:zed' }, datacenter: { ana: 'ana', bo: 'bo', zed: 'zed' } } as const

let server: MockTrackerServer
let tasks: Map<string, TaskRecord>
let people: PersonRecord[]
let records: MirrorRecord[]
let conflicts: Map<string, MirrorClashConflict>
let taskWrites: number
let personWrites: number
let clock: number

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
    const current = tasks.get(id)
    if (!current) return Promise.reject(new Error(`missing ${id}`))
    tasks.set(id, { ...current, ...patch })
    return Promise.resolve()
  },
}

const recordStore: MirrorRecordStore = {
  load: () => Promise.resolve(records.map((record) => structuredClone(record))),
  save: (_linkId, next) => {
    records = next.map((record) => structuredClone(record))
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

function person(id: string, first: string, email?: string): PersonRecord {
  return recordWithDefaults('person', { id, firstName: first, lastName: '', ...(email ? { emails: [email], primaryEmail: email } : {}), createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })
}

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', { id, name: id, status: 'new', assignees: [], urgent: false, projectId, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', ...overrides })
}

function trackerAccountsOf(personId: string): string[] {
  const value = people.find((candidate) => candidate.id === personId)?.external?.trackerAccounts
  return Array.isArray(value) ? value : []
}

function link(): MirrorLink {
  return {
    id: 'mirror_jira',
    tracker: 'jira',
    siteUrl: server.url,
    flavor: server.jira.flavor,
    external: { projectKey: 'MOCK' },
    poutineProjectId: projectId,
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
  }
}

function transport(): TrackerTransport {
  const authorization = server.jira.flavor === 'cloud' ? `Basic ${Buffer.from(`${server.jira.accountEmail}:${server.token}`).toString('base64')}` : `Bearer ${server.token}`
  return async (request) => {
    const url = new URL(`${server.url}${request.path}`)
    for (const [key, value] of Object.entries(request.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value))
    const response = await fetch(url, { method: request.method, headers: { ...(request.headers ?? {}), authorization }, ...(request.body !== undefined ? { body: request.body } : {}) })
    return { status: response.status, headers: {}, body: await response.text() }
  }
}

function context(overrides: Partial<MirrorRunContext> = {}): MirrorRunContext {
  return {
    link: link(),
    connector: createJiraConnector(transport(), { sleep: () => Promise.resolve() }),
    tasks: taskStore,
    people: createMirrorPeoplePort({
      people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates(people)),
      createPerson: (record) => {
        personWrites += 1
        people.push(structuredClone(record))
        return Promise.resolve()
      },
      trackerAccounts: {
        personFor: (key) => people.find((candidate) => trackerAccountsOf(candidate.id).includes(key))?.id ?? null,
        accountsOf: trackerAccountsOf,
        add: (personId, key) => {
          personWrites += 1
          const target = people.find((candidate) => candidate.id === personId)
          if (target) target.external = { ...target.external, trackerAccounts: [...trackerAccountsOf(personId), key].sort() }
          return Promise.resolve()
        },
      },
      vaultId: 'vault_test',
      now: () => new Date(clock),
    }),
    teams: noMirrorTeams,
    inbox,
    records: recordStore,
    now: () => new Date((clock += 1000)),
    ...overrides,
  }
}

function jiraWrites() {
  return server.requestLog().filter((entry) => entry.method !== 'GET' && !entry.path.includes('/search'))
}

async function startJira(flavor: MockJiraFlavor) {
  server = await startMockTrackerServer({
    jira: {
      flavor,
      users: [
        { id: ids[flavor].ana, displayName: 'Ana Taylor', email: 'ana@example.com' },
        { id: ids[flavor].bo, displayName: 'Bo Chen', email: 'bo@example.com' },
        // Zed never made their email visible and has no Poutine person yet.
        { id: ids[flavor].zed, displayName: 'Zed Park', ...(flavor === 'datacenter' ? { email: 'zed@example.com' } : {}) },
      ],
    },
  })
}

beforeEach(() => {
  tasks = new Map()
  people = [person('person_ana', 'Ana', 'ana@example.com'), person('person_bo', 'Bo', 'bo@example.com')]
  records = []
  conflicts = new Map()
  taskWrites = 0
  personWrites = 0
  clock = Date.parse('2026-09-27T10:00:00.000Z')
})

afterEach(async () => {
  await server.close()
})

describe.each(['cloud', 'datacenter'] as const)('mirror engine × mock Jira (%s)', (flavor) => {
  it('mirrors both ways, then polls without churn', async () => {
    await startJira(flavor)
    const remote = server.jira.seedIssue({ summary: 'From Jira', status: 'In Review', priority: 'Highest', duedate: '2026-10-02', assigneeId: ids[flavor].ana })
    tasks.set('task_local', task('task_local', { name: 'From Poutine', status: 'open', urgent: true, assignees: ['person_bo'] }))

    const first = await runMirrorLink(context())
    expect(first.error).toBeUndefined()
    expect(first.itemErrors).toEqual([])
    expect(first.counts).toMatchObject({ createdLocal: 1, createdRemote: 1 })
    expect(tasks.get(mirrorTaskIdForExternal(link(), remote.id))).toMatchObject({ name: 'From Jira', status: 'open', urgent: true, dueDate: '2026-10-02', assignees: ['person_ana'] })
    expect(server.jira.issues().find((issue) => issue.properties.poutine)).toMatchObject({ summary: 'From Poutine', statusId: '3', priority: 'High', assigneeId: ids[flavor].bo })

    server.clearRequestLog()
    const writesBefore = taskWrites
    const peopleBefore = personWrites
    const second = await runMirrorLink(context())
    const third = await runMirrorLink(context({ since: second.remoteCursor }))
    for (const summary of [second, third]) {
      expect(summary.counts).toEqual({ createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 })
      expect(summary.itemErrors).toEqual([])
    }
    expect(jiraWrites()).toEqual([])
    expect(taskWrites).toBe(writesBefore)
    expect(personWrites).toBe(peopleBefore)
  })

  it('remembers the accountId it assigned by email, so a hidden email still matches', async () => {
    await startJira(flavor)
    tasks.set('task_local', task('task_local', { assignees: ['person_ana'] }))
    await runMirrorLink(context())
    const account = flavor === 'cloud' ? ids.cloud.ana : server.jira.users().find((user) => user.id === 'ana')?.key ?? ''
    expect(trackerAccountsOf('person_ana')).toEqual([mirrorTrackerAccountKey(link(), account)])
    // A Jira user reassigns to Bo and back to Ana: both resolve to people.
    const issue = server.jira.issues()[0]
    server.jira.editIssue(issue?.id ?? '', { assigneeId: ids[flavor].bo })
    await runMirrorLink(context())
    expect(tasks.get('task_local')?.assignees).toEqual(['person_bo'])
    server.jira.editIssue(issue?.id ?? '', { assigneeId: ids[flavor].ana })
    await runMirrorLink(context())
    expect(tasks.get('task_local')?.assignees).toEqual(['person_ana'])
    expect(people).toHaveLength(2)
  })

  it('keeps a person Jira shows without an email, keyed by the tracker account', async () => {
    await startJira(flavor)
    const remote = server.jira.seedIssue({ summary: 'Zed task', assigneeId: ids[flavor].zed })
    await runMirrorLink(context())
    const zed = people.find((candidate) => candidate.firstName === 'Zed')
    expect(zed).toMatchObject({ firstName: 'Zed', lastName: 'Park' })
    if (flavor === 'cloud') {
      expect(zed?.id.startsWith('person_t_')).toBe(true)
      expect(zed?.emails).toBeUndefined()
      expect(trackerAccountsOf(zed?.id ?? '')).toEqual([mirrorTrackerAccountKey(link(), ids.cloud.zed)])
    } else {
      expect(zed?.primaryEmail).toBe('zed@example.com')
    }
    expect(tasks.get(mirrorTaskIdForExternal(link(), remote.id))?.assignees).toEqual([zed?.id])
    server.clearRequestLog()
    const again = await runMirrorLink(context())
    expect(again.counts.updatedLocal + again.counts.updatedRemote).toBe(0)
    expect(jiraWrites()).toEqual([])
    expect(people.filter((candidate) => candidate.firstName === 'Zed')).toHaveLength(1)
  })

  it('mirrors one assignee and keeps the others Poutine-only', async () => {
    await startJira(flavor)
    tasks.set('task_pair', task('task_pair', { assignees: ['person_ana', 'person_bo'] }))
    await runMirrorLink(context())
    const issue = server.jira.issues()[0]
    expect(issue?.assigneeId).toBe(ids[flavor].ana)
    server.clearRequestLog()
    const quiet = await runMirrorLink(context())
    expect(quiet.counts.updatedLocal + quiet.counts.updatedRemote).toBe(0)
    expect(jiraWrites()).toEqual([])
    expect(tasks.get('task_pair')?.assignees).toEqual(['person_ana', 'person_bo'])
    // Jira reassigns Ana's slot to Zed-free Bo: Bo becomes the mirrored one.
    server.jira.editIssue(issue?.id ?? '', { assigneeId: ids[flavor].bo })
    await runMirrorLink(context())
    expect(tasks.get('task_pair')?.assignees).toEqual(['person_bo'])
    server.clearRequestLog()
    await runMirrorLink(context())
    expect(jiraWrites()).toEqual([])
  })

  it('sends a same-field clash to the conflict inbox and merges different fields', async () => {
    await startJira(flavor)
    tasks.set('task_local', task('task_local', { name: 'Base' }))
    await runMirrorLink(context())
    const issue = server.jira.issues()[0]
    server.jira.editIssue(issue?.id ?? '', { summary: 'Jira title', duedate: '2026-12-01' })
    tasks.set('task_local', { ...tasks.get('task_local') as TaskRecord, name: 'Poutine title', urgent: true })
    const summary = await runMirrorLink(context())
    expect(summary.counts.conflicts).toBe(1)
    expect([...conflicts.values()].map((conflict) => conflict.id)).toEqual(['tracker-mirror:mirror_jira:task_local:name'])
    expect(tasks.get('task_local')).toMatchObject({ name: 'Poutine title', dueDate: '2026-12-01', urgent: true })
    expect(server.jira.issue(issue?.id ?? '')).toMatchObject({ summary: 'Jira title', priority: 'High' })
  })

  it('archives instead of deleting, both ways', async () => {
    await startJira(flavor)
    tasks.set('task_gone', task('task_gone'))
    const remote = server.jira.seedIssue({ summary: 'Deleted in Jira' })
    await runMirrorLink(context())
    tasks.delete('task_gone')
    server.jira.deleteIssue(remote.id)
    const summary = await runMirrorLink(context())
    expect(summary.counts).toMatchObject({ archivedLocal: 1, archivedRemote: 1 })
    expect(tasks.get(mirrorTaskIdForExternal(link(), remote.id))?.archived).toBe(true)
    const closed = server.jira.issues().find((issue) => issue.properties.poutine)
    expect(closed).toMatchObject({ statusId: '5', labels: [jiraArchivedLabel] })
  })
})

describe.each(['cloud', 'datacenter'] as const)('mirror engine × mock Jira (%s): archive', (flavor) => {
  it('an archived task is not marked done when archiving closed its issue', async () => {
    await startJira(flavor)
    tasks.set('task_open', task('task_open', { status: 'open' }))
    await runMirrorLink(context())
    tasks.set('task_open', { ...tasks.get('task_open') as TaskRecord, archived: true })
    await runMirrorLink(context())
    expect(server.jira.issues()[0]).toMatchObject({ statusId: '5', labels: [jiraArchivedLabel] })
    server.clearRequestLog()
    const writesBefore = taskWrites
    const after = await runMirrorLink(context())
    expect(tasks.get('task_open')).toMatchObject({ status: 'open', archived: true })
    expect(tasks.get('task_open')?.completedAt).toBeUndefined()
    expect(after.counts.updatedLocal).toBe(0)
    expect(taskWrites).toBe(writesBefore)
    expect(jiraWrites()).toEqual([])
  })
})

describe('mirror engine × mock Jira Data Center: people by their stable key', () => {
  it('keeps the person and the assignment when a Jira user is renamed', async () => {
    await startJira('datacenter')
    tasks.set('task_local', task('task_local', { assignees: ['person_ana'] }))
    await runMirrorLink(context())
    const key = server.jira.users().find((user) => user.id === 'ana')?.key ?? ''
    expect(key).toMatch(/^JIRAUSER/u)
    expect(trackerAccountsOf('person_ana')).toEqual([mirrorTrackerAccountKey(link(), key)])
    expect(server.jira.issues()[0]?.assigneeId).toBe('ana')

    server.jira.renameUser('ana', 'ana.taylor')
    server.clearRequestLog()
    const after = await runMirrorLink(context())
    expect(after.itemErrors).toEqual([])
    expect(tasks.get('task_local')?.assignees).toEqual(['person_ana'])
    expect(people).toHaveLength(2)
    expect(jiraWrites()).toEqual([])
    // Pushing by the key still names the user Jira knows now.
    tasks.set('task_local', { ...tasks.get('task_local') as TaskRecord, assignees: ['person_bo'] })
    await runMirrorLink(context())
    tasks.set('task_local', { ...tasks.get('task_local') as TaskRecord, assignees: ['person_ana'] })
    const back = await runMirrorLink(context())
    expect(back.itemErrors).toEqual([])
    expect(server.jira.issues()[0]?.assigneeId).toBe('ana.taylor')
  })
})

describe('trackers that always show emails', () => {
  it('mirror people by email only — no tracker accounts are written', async () => {
    await startJira('cloud')
    server.addUser({ accountId: 'acct-ana', email: 'ana@example.com', name: 'Ana Taylor' })
    server.seedItem({ title: 'Generic item', assignees: [{ accountId: 'acct-ana', email: 'ana@example.com', name: 'Ana Taylor' }] })
    const summary = await runMirrorLink(context({
      link: { ...link(), tracker: 'mock' },
      connector: createMockTrackerConnector(fetchTrackerTransport(server.url, server.token), { sleep: () => Promise.resolve() }),
    }))
    expect(summary.counts.createdLocal).toBe(1)
    expect([...tasks.values()][0]?.assignees).toEqual(['person_ana'])
    expect(trackerAccountsOf('person_ana')).toEqual([])
    expect(personWrites).toBe(0)
  })
})
