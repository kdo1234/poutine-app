import { recordWithDefaults } from '../../domain/newRecord'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockGitLabServer, type MockGitLabServer } from '../../test/mockTracker/mockGitLabServer'
import { createMirrorMemoryWorld, personTrackerAccountKeys, type MirrorMemoryWorld } from '../../test/mirrorMemoryWorld'
import type { PersonRecord, TaskRecord } from '../../domain/types'
import { noMirrorTeams } from '../../domain/trackerMirror/mirrorPorts'
import { runMirrorLink, type MirrorRunContext } from '../../domain/trackerMirror/mirrorEngine'
import { mirrorTrackerAccountKey } from '../../domain/trackerMirror/mirrorLinks'
import { mirrorTaskIdForExternal } from '../../domain/trackerMirror/mirrorPoutineFields'
import type { MirrorLink } from '../../domain/trackerMirror/mirrorTypes'
import { createGitLabConnector } from './gitlabConnector'
import { fetchTrackerTransport } from './trackerHttp'
import { at as itemAt } from '../../test/at';

/**
 * GitLab end to end: the mirror engine driving the GitLab connector against
 * the mock GitLab (a non-admin's view), with in-memory Poutine ports and the
 * person tracker-account store (src/test/mirrorMemoryWorld.ts). People are
 * GitLab user ids: the token user and public emails match by email; everyone
 * else needs the people mapping.
 */
const projectId = 'project_alpha'
let server: MockGitLabServer
let world: MirrorMemoryWorld
let clock: number

const at = '2026-01-01T00:00:00Z'
const ana = { id: 11, username: 'ana', name: 'Ana Silva', email: 'ana@corp.example' }
const bo = { id: 12, username: 'bo', name: 'Bo Chen', email: 'bo.private@corp.example', publicEmail: 'bo@example.com' }
const cy = { id: 13, username: 'cy', name: 'Cy Diaz', email: 'cy.private@corp.example' }

const person = (id: string, first: string, email?: string): PersonRecord => (recordWithDefaults('person', {
  id, firstName: first, lastName: '', ...(email ? { emails: [email], primaryEmail: email } : {}), createdAt: at, updatedAt: at,
}))

function link(overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_gitlab',
    tracker: 'gitlab',
    siteUrl: server.url,
    external: { projectKey: String(server.projectId) },
    poutineProjectId: projectId,
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', { id, name: id, status: 'new', assignees: [], urgent: false, projectId, createdAt: at, updatedAt: at, ...overrides })
}

const mapAccount = (personId: string, gitlabUserId: number) => world.mapAccount(personId, mirrorTrackerAccountKey(link(), String(gitlabUserId)))
const accountsOfPerson = (id: string) => personTrackerAccountKeys(world.people.find((candidate) => candidate.id === id))

function context(overrides: Partial<MirrorRunContext> = {}): MirrorRunContext {
  return {
    link: link(),
    connector: createGitLabConnector(fetchTrackerTransport(server.url, server.token), { sleep: () => Promise.resolve() }),
    tasks: world.taskStore,
    people: world.peoplePort({ now: () => new Date(clock) }),
    teams: noMirrorTeams,
    inbox: world.inbox,
    records: world.records,
    now: () => new Date((clock += 1000)),
    ...overrides,
  }
}

const writeRequests = () => server.requestLog().filter((entry) => entry.method !== 'GET')
const noChanges = { createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 }
const importedId = (iid: number) => mirrorTaskIdForExternal(link(), `${server.projectId}:${iid}`)

beforeEach(async () => {
  server = await startMockGitLabServer({ users: [ana, bo, cy], selfId: ana.id })
  world = createMirrorMemoryWorld([person('person_ana', 'Ana', 'ana@corp.example'), person('person_bo', 'Bo', 'bo@example.com'), person('person_cy', 'Cy', 'cy@poutine.example')])
  clock = Date.parse('2026-09-27T10:00:00.000Z')
})

afterEach(async () => {
  await server.close()
})

describe('GitLab mirror — both ways, then quiet', () => {
  it('imports issues, pushes tasks, matches the token user and public emails, and a second poll writes nothing', async () => {
    const remote = server.seedIssue({ title: 'From GitLab', labels: ['status::in-progress', 'priority::high'], dueDate: '2026-10-02', assigneeIds: [ana.id] })
    server.seedIssue({ title: 'Bo’s issue', assigneeIds: [bo.id] })
    world.tasks.set('task_local', task('task_local', { name: 'From Poutine', status: 'open', assignees: ['person_bo'], dueDate: '2026-10-05', urgent: true }))

    const first = await runMirrorLink(context())

    expect(first.error).toBeUndefined()
    expect(first.itemErrors).toEqual([])
    expect(first.counts).toMatchObject({ createdLocal: 2, createdRemote: 1 })
    expect(world.tasks.get(importedId(remote.iid))).toMatchObject({ name: 'From GitLab', status: 'open', urgent: true, dueDate: '2026-10-02', assignees: ['person_ana'] })
    expect(world.tasks.get(importedId(2))?.assignees).toEqual(['person_bo'])
    const pushed = server.issues().find((issue) => issue.description.includes('poutine:task_local'))
    expect(pushed).toMatchObject({ title: 'From Poutine', state: 'opened', dueDate: '2026-10-05', assigneeIds: [bo.id] })
    expect(pushed?.labels.sort()).toEqual(['priority::high', 'status::in-progress'])
    // Each matched GitLab id is stored on its person.
    expect(accountsOfPerson('person_ana')).toEqual([mirrorTrackerAccountKey(link(), '11')])
    expect(accountsOfPerson('person_bo')).toEqual([mirrorTrackerAccountKey(link(), '12')])

    server.clearRequestLog()
    const writes = world.taskWrites
    const peopleWrites = world.personWrites
    const second = await runMirrorLink(context())
    expect(second.counts).toEqual(noChanges)
    expect(second.itemErrors).toEqual([])
    expect(writeRequests()).toEqual([])
    expect(world.taskWrites).toBe(writes)
    expect(world.personWrites).toBe(peopleWrites)
  })

  it('a GitLab close marks the task done; a Poutine reopen to "open" reopens with the status label; incremental runs push too', async () => {
    const remote = server.seedIssue({ title: 'x' })
    const first = await runMirrorLink(context())
    const taskId = importedId(remote.iid)
    expect(world.tasks.get(taskId)?.status).toBe('new')

    server.editIssue(remote.iid, { state: 'closed' })
    const second = await runMirrorLink(context({ since: first.remoteCursor }))
    expect(world.tasks.get(taskId)).toMatchObject({ status: 'done' })
    expect(world.tasks.get(taskId)?.completedAt).toBeTruthy()

    world.tasks.set(taskId, { ...world.tasks.get(taskId) as TaskRecord, status: 'open' })
    await runMirrorLink(context({ since: second.remoteCursor }))
    expect(server.issue(remote.iid)).toMatchObject({ state: 'opened', labels: ['status::in-progress'] })
  })
})

describe('GitLab mirror — people mapping', () => {
  it('an assignee with a hidden email is reported, kept on GitLab, never made a person, and joins the task once mapped', async () => {
    const remote = server.seedIssue({ title: 'Cy’s issue', assigneeIds: [cy.id] })
    const peopleBefore = world.people.length

    const first = await runMirrorLink(context())

    const taskId = importedId(remote.iid)
    expect(world.tasks.get(taskId)?.assignees).toEqual([])
    expect(world.people).toHaveLength(peopleBefore)
    expect(first.itemErrors).toEqual([expect.stringMatching(/^#1: GitLab user Cy Diaz \(@cy\) is not mapped to a Poutine person/u)])

    // A Poutine edit on an incremental run keeps the unmapped GitLab assignee.
    world.tasks.set(taskId, { ...world.tasks.get(taskId) as TaskRecord, dueDate: '2026-12-01' })
    const second = await runMirrorLink(context({ since: first.remoteCursor }))
    expect(second.itemErrors).toEqual([])
    expect(server.issue(remote.iid)).toMatchObject({ dueDate: '2026-12-01', assigneeIds: [cy.id] })

    // Polling again is quiet (reported once).
    server.clearRequestLog()
    const third = await runMirrorLink(context())
    expect(third.itemErrors).toEqual([])
    expect(writeRequests()).toEqual([])

    // The user maps GitLab user 13 to Cy: the next full run adds Cy to the task, with no GitLab write.
    mapAccount('person_cy', cy.id)
    server.clearRequestLog()
    const fourth = await runMirrorLink(context())
    expect(fourth.counts).toMatchObject({ updatedLocal: 1, updatedRemote: 0 })
    expect(world.tasks.get(taskId)?.assignees).toEqual(['person_cy'])
    expect(writeRequests()).toEqual([])
    server.clearRequestLog()
    const fifth = await runMirrorLink(context())
    expect(fifth.counts).toEqual(noChanges)
    expect(writeRequests()).toEqual([])
  })

  it('a mapped person is pushed by their GitLab id; a person GitLab cannot find is reported and the other fields still sync', async () => {
    mapAccount('person_cy', cy.id)
    world.people.push(person('person_mia', 'Mia', 'mia@poutine.example'))
    world.tasks.set('task_cy', task('task_cy', { name: 'For Cy', assignees: ['person_cy'] }))
    world.tasks.set('task_mia', task('task_mia', { name: 'For Mia', assignees: ['person_mia'], dueDate: '2026-11-11' }))

    const summary = await runMirrorLink(context())

    expect(server.issues().find((issue) => issue.title === 'For Cy')?.assigneeIds).toEqual([cy.id])
    const mia = server.issues().find((issue) => issue.title === 'For Mia')
    expect(mia).toMatchObject({ assigneeIds: [], dueDate: '2026-11-11' })
    expect(summary.itemErrors).toEqual([expect.stringMatching(/For Mia: GitLab has no user for mia@poutine\.example/u)])
    // The issue is adopted by its marker on the next run (never created twice).
    await runMirrorLink(context())
    expect(server.issues().filter((issue) => issue.title === 'For Mia')).toHaveLength(1)
    expect(world.tasks.get('task_mia')?.assignees).toEqual(['person_mia'])
  })
})

describe('GitLab mirror — markers, archives and deletes', () => {
  it('adopts an issue carrying a Poutine marker after a run that died before saving its records', async () => {
    world.tasks.set('task_local', task('task_local', { name: 'Once only' }))
    await runMirrorLink(context())
    world.savedRecords = []
    const summary = await runMirrorLink(context())
    expect(summary.counts.createdRemote).toBe(0)
    expect(server.issues().filter((issue) => issue.title === 'Once only')).toHaveLength(1)
    expect(world.savedRecords.map((record) => record.taskId)).toEqual(['task_local'])
  })

  it('a Poutine archive closes and labels the issue (never deletes) and keeps the Poutine status', async () => {
    world.tasks.set('task_local', task('task_local', { status: 'open' }))
    await runMirrorLink(context())
    world.tasks.set('task_local', { ...world.tasks.get('task_local') as TaskRecord, archived: true })

    const summary = await runMirrorLink(context())

    expect(summary.counts.archivedRemote).toBe(1)
    expect(server.issues()[0]).toMatchObject({ state: 'closed' })
    expect(itemAt(server.issues(), 0).labels).toContain('poutine-archived')
    server.clearRequestLog()
    const writes = world.taskWrites
    await runMirrorLink(context())
    expect(writeRequests()).toEqual([])
    expect(world.taskWrites).toBe(writes)
    expect(world.tasks.get('task_local')).toMatchObject({ status: 'open', archived: true })
  })

  it('a GitLab delete archives the Poutine task on the next full listing', async () => {
    const remote = server.seedIssue({ title: 'doomed' })
    await runMirrorLink(context())
    server.deleteIssue(remote.iid)
    const summary = await runMirrorLink(context())
    expect(summary.counts.archivedLocal).toBe(1)
    expect(world.tasks.get(importedId(remote.iid))?.archived).toBe(true)
  })

  it('stops the run on a long 429 and reports how long GitLab asked to wait', async () => {
    server.seedIssue({ title: 'x' })
    server.rateLimitNext(1, 90)
    const summary = await runMirrorLink(context())
    expect(summary).toMatchObject({ errorCode: 'rate-limited', retryAfterMs: 90_000 })
    expect(world.tasks.size).toBe(0)
  })
})

describe('GitLab mirror — a person GitLab cannot match keeps the GitLab assignee', () => {
  const hasNoUser = (who: RegExp) => [expect.stringMatching(new RegExp(`GitLab has no user for ${who.source}`, 'u'))]
  const assigneeWrites = () => writeRequests().filter((entry) => JSON.stringify(entry.body ?? {}).includes('assignee_ids'))

  /** A task Ana holds, mirrored to an issue assigned to GitLab user 11. */
  async function mirroredToAna(options: MirrorLink['options'] = undefined) {
    const linkOptions = options ? { link: link({ options }) } : {}
    world.tasks.set('task_a', task('task_a', { name: 'Shared', assignees: ['person_ana'] }))
    const first = await runMirrorLink(context(linkOptions))
    expect(first.itemErrors).toEqual([])
    const issue = server.issues().find((candidate) => candidate.title === 'Shared')
    expect(issue?.assigneeIds).toEqual([ana.id])
    return { iid: issue?.iid ?? 0, linkOptions, cursor: first.remoteCursor }
  }
  const reassign = (assignees: string[], extra: Partial<TaskRecord> = {}) => world.tasks.set('task_a', { ...world.tasks.get('task_a') as TaskRecord, assignees, ...extra })

  it('a reassignment to a person GitLab cannot find keeps GitLab’s assignee, saves the other fields, and is retried until the person is mapped', async () => {
    const { iid, cursor } = await mirroredToAna()
    reassign(['person_cy'], { dueDate: '2026-12-24' })

    const first = await runMirrorLink(context({ since: cursor }))
    expect(first.itemErrors).toEqual(hasNoUser(/cy@poutine\.example/u))
    expect(server.issue(iid)).toMatchObject({ assigneeIds: [ana.id], dueDate: '2026-12-24' })

    // Every later run tries again (incremental and full), reports again, and never unassigns.
    const second = await runMirrorLink(context({ since: first.remoteCursor }))
    expect(second.itemErrors).toEqual(hasNoUser(/cy@poutine\.example/u))
    server.clearRequestLog()
    const third = await runMirrorLink(context())
    expect(third.itemErrors).toEqual(hasNoUser(/cy@poutine\.example/u))
    expect(assigneeWrites()).toEqual([])
    expect(server.issue(iid)?.assigneeIds).toEqual([ana.id])
    expect(world.tasks.get('task_a')?.assignees).toEqual(['person_cy'])

    // Mapped: the next run pushes Cy, then polling is quiet.
    mapAccount('person_cy', cy.id)
    const fourth = await runMirrorLink(context())
    expect(fourth.itemErrors).toEqual([])
    expect(server.issue(iid)?.assigneeIds).toEqual([cy.id])
    server.clearRequestLog()
    const fifth = await runMirrorLink(context())
    expect(fifth.counts).toEqual(noChanges)
    expect(writeRequests()).toEqual([])
  })

  it('a create for a person GitLab cannot find is reported again on the next run and pushes them once mapped', async () => {
    world.tasks.set('task_cy', task('task_cy', { name: 'For Cy', assignees: ['person_cy'] }))

    const first = await runMirrorLink(context())
    expect(first.itemErrors).toEqual(hasNoUser(/cy@poutine\.example/u))
    const second = await runMirrorLink(context())
    expect(second.itemErrors).toEqual(hasNoUser(/cy@poutine\.example/u))
    const issue = server.issues().filter((candidate) => candidate.title === 'For Cy')
    expect(issue.map((candidate) => candidate.assigneeIds)).toEqual([[]])
    expect(world.tasks.get('task_cy')?.assignees).toEqual(['person_cy'])

    mapAccount('person_cy', cy.id)
    const third = await runMirrorLink(context())
    expect(third.itemErrors).toEqual([])
    expect(server.issues().find((candidate) => candidate.title === 'For Cy')?.assigneeIds).toEqual([cy.id])
  })

  it('on a multiple-assignee link a partly matched reassignment keeps every GitLab assignee until all are matched', async () => {
    server.setMultipleAssignees(true)
    const { iid, linkOptions } = await mirroredToAna({ multipleAssignees: true })
    reassign(['person_bo', 'person_cy'])

    const first = await runMirrorLink(context(linkOptions))
    expect(first.itemErrors).toEqual(hasNoUser(/cy@poutine\.example/u))
    expect(server.issue(iid)?.assigneeIds).toEqual([ana.id])
    const second = await runMirrorLink(context(linkOptions))
    expect(second.itemErrors).toEqual(hasNoUser(/cy@poutine\.example/u))
    expect(second.counts.conflicts).toBe(0)
    expect(server.issue(iid)?.assigneeIds).toEqual([ana.id])
    expect(world.tasks.get('task_a')?.assignees).toEqual(['person_bo', 'person_cy'])

    mapAccount('person_cy', cy.id)
    const third = await runMirrorLink(context(linkOptions))
    expect(third.itemErrors).toEqual([])
    expect(server.issue(iid)?.assigneeIds).toEqual([bo.id, cy.id])
  })

  it('a real unassign in Poutine still clears the GitLab assignee', async () => {
    const { iid } = await mirroredToAna()
    reassign([])
    const summary = await runMirrorLink(context())
    expect(summary.itemErrors).toEqual([])
    expect(server.issue(iid)?.assigneeIds).toEqual([])
    server.clearRequestLog()
    expect((await runMirrorLink(context())).counts).toEqual(noChanges)
    expect(writeRequests()).toEqual([])
  })
})
