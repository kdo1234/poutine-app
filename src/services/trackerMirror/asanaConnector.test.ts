import { HttpError } from '../../domain/httpClient'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockAsanaServer, type MockAsanaServer, type MockAsanaServerOptions } from '../../test/mockTracker/mockAsanaServer'
import type { MirrorLink, RemoteItem } from '../../domain/trackerMirror/mirrorTypes'
import { asanaSectionStatus, createAsanaConnector } from './asanaConnector'
import { fetchTrackerTransport } from './trackerHttp'
import { at } from '../../test/at';

let server: MockAsanaServer
const sleeps: number[] = []
const sleep = (ms: number) => {
  sleeps.push(ms)
  return Promise.resolve()
}

const defaultOptions: MockAsanaServerOptions = {
  users: [
    { gid: 'u-ana', email: 'ana@example.com', name: 'Ana Silva' },
    { gid: 'u-bo', email: 'bo@example.com', name: 'Bo Chen' },
  ],
  teams: [{ gid: 't-eng', name: 'Engineering' }, { gid: 't-design', name: 'Design' }],
  teamField: { name: 'Team', subtype: 'enum', options: ['Engineering', 'Design'] },
}

async function restart(options: MockAsanaServerOptions) {
  await server.close()
  server = await startMockAsanaServer(options)
}

function link(overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_asana',
    tracker: 'asana',
    siteUrl: server.url,
    external: { projectKey: server.projectGid },
    poutineProjectId: 'project_alpha',
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

function connector(token = server.token) {
  return createAsanaConnector(fetchTrackerTransport(server.url, token), { sleep })
}

async function listAll(target = link(), since?: string): Promise<RemoteItem[]> {
  const items: RemoteItem[] = []
  const asana = connector()
  let cursor: string | undefined
  do {
    const page = await asana.listItems(target, { ...(since ? { since } : {}), ...(cursor ? { cursor } : {}) })
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

beforeEach(async () => {
  sleeps.length = 0
  server = await startMockAsanaServer(defaultOptions)
})

afterEach(async () => {
  await server.close()
})

describe('Asana connector — capabilities and project', () => {
  it('holds one person per task, teams, labels and description, lists incrementally, and has no urgent field', () => {
    const { capabilities } = connector()
    expect(capabilities).toMatchObject({ incremental: true, teams: true, maxPersonAssignees: 1 })
    expect([...capabilities.fields].sort()).toEqual(['archived', 'assignees', 'description', 'dueDate', 'labels', 'status', 'title'])
  })

  it('describes the linked project', async () => {
    await expect(connector().describeProject(link())).resolves.toEqual({ projectName: 'Mock Asana project' })
  })

  it('sends the personal access token and reports a bad one as an auth error', async () => {
    await expect(connector('wrong').describeProject(link())).rejects.toMatchObject({ code: 'auth', status: 401 })
  })

  it('reports an unknown project as not-found', async () => {
    await expect(connector().describeProject(link({ external: { projectKey: '999' } }))).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('Asana connector — reading tasks', () => {
  it('normalizes name, notes, due_on, assignee by email, tags, team field and permalink', async () => {
    const seeded = server.seedTask({ name: 'Plan', notes: 'Details', due_on: '2026-10-02', assignee: 'u-ana', section: 'Doing', tagNames: ['infra', 'q4'], teams: ['Engineering'] })
    const item = at(await listAll(), 0)
    expect(item).toMatchObject({
      externalId: seeded.gid,
      url: `https://app.asana.com/0/${server.projectGid}/${seeded.gid}`,
      updated: seeded.modified_at,
      archived: false,
      fields: { title: 'Plan', description: 'Details', dueDate: '2026-10-02', status: 'open', labels: ['infra', 'q4'] },
    })
    expect(item.poutineTaskId).toBeUndefined()
    expect(item.fields.assignees).toEqual([
      { kind: 'person', email: 'ana@example.com', externalId: 'u-ana', displayName: 'Ana Silva' },
      { kind: 'team', externalId: 't-eng', name: 'Engineering' },
    ])
  })

  it('maps completed and sections to Poutine statuses, with the link status map winning', async () => {
    server.seedTask({ name: 'todo', section: 'To do' })
    server.seedTask({ name: 'doing', section: 'Doing' })
    server.seedTask({ name: 'finished', section: 'Doing', completed: true })
    const statuses = (await listAll()).map((item) => [item.fields.title, item.fields.status])
    expect(statuses).toEqual([['todo', 'new'], ['doing', 'open'], ['finished', 'done']])
    const mapped = await listAll(link({ statusMap: { Doing: 'new' } }))
    expect(mapped.find((item) => item.fields.title === 'doing')?.fields.status).toBe('new')
  })

  it('pages through every task with offset tokens, completed and archived ones included', async () => {
    server.setPageSize(2)
    for (const name of ['a', 'b', 'c', 'd', 'e']) server.seedTask({ name })
    server.editTask(at(server.tasks(), 2).gid, { completed: true })
    server.editTask(at(server.tasks(), 3).gid, { completed: true, tagNames: ['Archived'] })
    const items = await listAll()
    expect(items.map((item) => item.fields.title)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(items.map((item) => item.archived)).toEqual([false, false, false, true, false])
    const listRequests = server.requestLog().filter((entry) => entry.path.startsWith('/api/1.0/tasks?'))
    expect(listRequests).toHaveLength(3)
    expect(listRequests.every((entry) => entry.path.includes('limit=100') && entry.path.includes('opt_fields='))).toBe(true)
  })

  it('lists incrementally with modified_since', async () => {
    server.seedTask({ name: 'old' })
    const changed = server.editTask(server.seedTask({ name: 'new' }).gid, { name: 'newer' })
    const items = await listAll(link(), changed.modified_at)
    expect(items.map((item) => item.fields.title)).toEqual(['newer'])
  })

  it('treats the archive tag as archived (not a label) and leaves the status out while archived', async () => {
    server.seedTask({ name: 'gone', tagNames: ['Archived', 'infra'], completed: true })
    const item = at(await listAll(), 0)
    expect(item.archived).toBe(true)
    expect(item.fields.labels).toEqual(['infra'])
    expect(item.fields.status).toBeUndefined()
  })

  it('reads a multi-enum team field as several teams', async () => {
    await restart({ ...defaultOptions, teamField: { name: 'Team', subtype: 'multi_enum', options: ['Engineering', 'Design'] } })
    server.seedTask({ name: 'both', teams: ['Engineering', 'Design'] })
    const item = at(await listAll(), 0)
    expect(item.fields.assignees).toEqual([
      { kind: 'team', externalId: 't-eng', name: 'Engineering' },
      { kind: 'team', externalId: 't-design', name: 'Design' },
    ])
  })

  it('without a team field reports people only', async () => {
    await restart({ users: defaultOptions.users })
    server.seedTask({ name: 'solo', assignee: 'u-bo' })
    const item = at(await listAll(), 0)
    expect(item.fields.assignees).toEqual([{ kind: 'person', email: 'bo@example.com', externalId: 'u-bo', displayName: 'Bo Chen' }])
  })
})

describe('Asana connector — writing tasks', () => {
  it('creates a task in the linked project and section, with the Poutine marker in `external`', async () => {
    const created = await connector().createItem(link(), {
      title: 'Ship it',
      description: 'Body',
      status: 'open',
      dueDate: '2026-10-01',
      labels: ['release'],
      assignees: [{ kind: 'person', email: 'ana@example.com' }, { kind: 'team', externalId: 't-design', name: 'Design' }],
    }, 'task_abc')
    expect(created).toMatchObject({ poutineTaskId: 'task_abc', archived: false, fields: { title: 'Ship it', description: 'Body', status: 'open', dueDate: '2026-10-01', labels: ['release'] } })
    expect(created.fields.assignees).toEqual([
      { kind: 'person', email: 'ana@example.com', externalId: 'u-ana', displayName: 'Ana Silva' },
      { kind: 'team', externalId: 't-design', name: 'Design' },
    ])
    const stored = server.task(created.externalId)
    expect(stored).toMatchObject({ section: server.sectionGid('Doing'), assignee: 'u-ana', external: { gid: 'poutine:task_abc', data: 'task_abc' } })
    expect(at((await listAll()), 0).poutineTaskId).toBe('task_abc')
  })

  it('creates a `new` task in the first section that maps to new and a done one completed', async () => {
    const fresh = await connector().createItem(link(), { title: 'fresh', status: 'new' }, 'task_new')
    const done = await connector().createItem(link(), { title: 'done', status: 'done' }, 'task_done')
    expect(server.task(fresh.externalId)).toMatchObject({ section: server.sectionGid('To do'), completed: false })
    expect(server.task(done.externalId)).toMatchObject({ completed: true })
    expect(done.fields.status).toBe('done')
  })

  it('reads one task by id and answers null for a deleted one; finds a create by its marker', async () => {
    const asana = connector()
    const created = await asana.createItem(link(), { title: 'made by Poutine' }, 'task_made')
    server.seedTask({ name: 'someone else' })
    expect(await asana.getItem(link(), created.externalId)).toMatchObject({ externalId: created.externalId, poutineTaskId: 'task_made' })
    expect(await asana.findCreatedItem(link(), 'task_made', '2026-01-01T00:00:00.000Z')).toMatchObject({ externalId: created.externalId })
    expect(await asana.findCreatedItem(link(), 'task_other', '2026-01-01T00:00:00.000Z')).toBeNull()
    server.deleteTask(created.externalId)
    expect(await asana.getItem(link(), created.externalId)).toBeNull()
  })

  it('never creates a second task when Asana says the marker is already taken (the first create landed)', async () => {
    server.seedTask({ name: 'one', external: { gid: 'poutine:task_one', data: 'task_one' } })
    await expect(connector().createItem(link(), { title: 'one' }, 'task_one')).rejects.toMatchObject({ code: 'http', status: 400 })
    expect(server.tasks().map((task) => task.name)).toEqual(['one'])
  })

  it('sends a create once: a create that failed with a 5xx is not resent', async () => {
    const asana = connector()
    await asana.listItems(link(), {}) // loads the project context first
    server.failNext(1, 503)
    await expect(asana.createItem(link(), { title: 'one' }, 'task_one')).rejects.toMatchObject({ code: 'http', status: 503 })
    expect(server.requestLog().filter((entry) => entry.method === 'POST' && entry.path.startsWith('/api/1.0/tasks?'))).toHaveLength(1)
  })

  it('creates without the marker when Asana refuses `external` for this token', async () => {
    server.rejectExternal(true)
    const asana = connector()
    const first = await asana.createItem(link(), { title: 'one' }, 'task_one')
    const second = await asana.createItem(link(), { title: 'two' }, 'task_two')
    expect(first.poutineTaskId).toBeUndefined()
    expect(second.poutineTaskId).toBeUndefined()
    expect(server.tasks().map((task) => task.name)).toEqual(['one', 'two'])
    // The refusal is remembered: only the first create tried `external`.
    expect(server.requestLog().filter((entry) => entry.method === 'POST' && entry.path.startsWith('/api/1.0/tasks?') && entry.status === 400)).toHaveLength(1)
  })

  it('updates fields, moves sections for status, completes for done and clears the due date', async () => {
    const seeded = server.seedTask({ name: 'Old', section: 'To do', due_on: '2026-10-01', assignee: 'u-ana' })
    const updated = await connector().updateItem(link(), seeded.gid, { title: 'New', status: 'open', dueDate: null, description: 'Notes', assignees: [{ kind: 'person', email: 'bo@example.com' }] })
    expect(updated.fields).toMatchObject({ title: 'New', status: 'open', dueDate: null, description: 'Notes' })
    expect(server.task(seeded.gid)).toMatchObject({ section: server.sectionGid('Doing'), assignee: 'u-bo', due_on: null, completed: false })
    const done = await connector().updateItem(link(), seeded.gid, { status: 'done' })
    expect(done.fields.status).toBe('done')
    expect(server.task(seeded.gid)?.completed).toBe(true)
    const reopened = await connector().updateItem(link(), seeded.gid, { status: 'open' })
    expect(reopened.fields.status).toBe('open')
    expect(server.task(seeded.gid)?.completed).toBe(false)
  })

  it('S28: completes a skipped task with the poutine-skipped tag, reads it back as skipped, and drops the tag on reopen', async () => {
    const created = await connector().createItem(link(), { title: 'Skipped at birth', status: 'skipped' }, 'task_skip')
    const skipTag = server.tagGid('poutine-skipped') ?? ''
    expect(server.task(created.externalId)).toMatchObject({ completed: true, tags: [skipTag] })
    expect(created.fields).toMatchObject({ status: 'skipped', labels: [] })

    const seeded = server.seedTask({ name: 'x', section: 'Doing', tagNames: ['keep'] })
    const keep = server.tagGid('keep') ?? ''
    const skipped = await connector().updateItem(link(), seeded.gid, { status: 'skipped' })
    expect(server.task(seeded.gid)).toMatchObject({ completed: true, tags: [keep, skipTag] })
    expect(skipped.fields).toMatchObject({ status: 'skipped', labels: ['keep'] })
    // A labels edit keeps the skipped tag; a status edit decides it.
    await connector().updateItem(link(), seeded.gid, { labels: [] })
    expect(server.task(seeded.gid)?.tags).toEqual([skipTag])
    const done = await connector().updateItem(link(), seeded.gid, { status: 'done' })
    expect(server.task(seeded.gid)).toMatchObject({ completed: true, tags: [] })
    expect(done.fields.status).toBe('done')
    await connector().updateItem(link(), seeded.gid, { status: 'skipped' })
    const reopened = await connector().updateItem(link(), seeded.gid, { status: 'open' })
    expect(server.task(seeded.gid)).toMatchObject({ completed: false, tags: [] })
    expect(reopened.fields.status).toBe('open')
  })

  it('does not move a task whose section already maps to the status', async () => {
    const seeded = server.seedTask({ name: 'x', section: 'Doing' })
    server.clearRequestLog()
    await connector().updateItem(link(), seeded.gid, { status: 'open' })
    expect(server.requestLog().some((entry) => entry.path.includes('/addTask'))).toBe(false)
  })

  it('unassigns people and teams', async () => {
    const seeded = server.seedTask({ name: 'x', assignee: 'u-ana', teams: ['Design'] })
    const updated = await connector().updateItem(link(), seeded.gid, { assignees: [] })
    expect(updated.fields.assignees).toEqual([])
    expect(server.task(seeded.gid)).toMatchObject({ assignee: null, customValues: { [server.teamFieldGid ?? '']: [] } })
  })

  it('sets labels with addTag/removeTag (never through PUT), creating missing tags and keeping the archive tag', async () => {
    const seeded = server.seedTask({ name: 'x', tagNames: ['old', 'keep'] })
    const updated = await connector().updateItem(link(), seeded.gid, { labels: ['keep', 'fresh'] })
    expect(updated.fields.labels?.slice().sort()).toEqual(['fresh', 'keep'])
    expect(server.tagGid('fresh')).toBeDefined()
    expect(server.requestLog().filter((entry) => entry.method === 'PUT')).toEqual([])
  })

  it('reports an unknown assignee email as an item error, not a run-stopping one', async () => {
    const seeded = server.seedTask({ name: 'x' })
    const error = await connector().updateItem(link(), seeded.gid, { assignees: [{ kind: 'person', email: 'stranger@example.com' }] }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({ code: 'http', status: 400 })
  })

  it('reports a deleted task as not-found', async () => {
    const seeded = server.seedTask({ name: 'x' })
    server.deleteTask(seeded.gid)
    await expect(connector().updateItem(link(), seeded.gid, { title: 'y' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('Asana connector — archive is complete + tag, never delete', () => {
  it('archives by completing and tagging, and unarchives by removing the tag', async () => {
    const seeded = server.seedTask({ name: 'x', section: 'Doing' })
    const archived = await connector().archiveItem(link(), seeded.gid)
    expect(archived?.archived).toBe(true)
    const tag = server.tagGid('Archived') ?? ''
    expect(server.task(seeded.gid)).toMatchObject({ completed: true, tags: [tag] })
    const again = await connector().archiveItem(link(), seeded.gid)
    expect(again?.archived).toBe(true)
    expect(server.tasks()).toHaveLength(1)
    const restored = await connector().unarchiveItem(link(), seeded.gid)
    expect(restored?.archived).toBe(false)
    expect(server.task(seeded.gid)?.tags).toEqual([])
    expect(server.requestLog().some((entry) => entry.method === 'DELETE')).toBe(false)
  })

  it('uses the archive tag the link names', async () => {
    const seeded = server.seedTask({ name: 'x' })
    await connector().archiveItem(link({ options: { archiveTag: 'Poutine: archived' } }), seeded.gid)
    expect(server.tagGid('Poutine: archived')).toBeDefined()
    expect(server.tagGid('Archived')).toBeUndefined()
  })
})

describe('Asana connector — rate limits and errors', () => {
  it('waits out a short 429 using Retry-After and retries', async () => {
    server.rateLimitNext(2, 4)
    await expect(connector().describeProject(link())).resolves.toEqual({ projectName: 'Mock Asana project' })
    expect(sleeps).toEqual([4000, 4000])
  })

  it('stops with rate-limited when Asana asks for a long wait', async () => {
    server.rateLimitNext(1, 120)
    await expect(connector().listItems(link(), {})).rejects.toMatchObject({ code: 'rate-limited', retryAfterMs: 120_000 })
  })

  it('retries server errors, then gives up with an http error', async () => {
    server.failNext(1, 503)
    await expect(connector().describeProject(link())).resolves.toMatchObject({ projectName: 'Mock Asana project' })
    server.failNext(10, 500)
    await expect(connector().describeProject(link())).rejects.toMatchObject({ code: 'http', status: 500 })
  })
})

describe('asanaSectionStatus', () => {
  it('guesses common section names and defaults to open', () => {
    const target = { statusMap: undefined }
    expect(asanaSectionStatus(target, 'To do')).toBe('new')
    expect(asanaSectionStatus(target, 'Backlog')).toBe('new')
    expect(asanaSectionStatus(target, 'Untitled section')).toBe('new')
    expect(asanaSectionStatus(target, 'In progress')).toBe('open')
    expect(asanaSectionStatus(target, 'Done')).toBe('done')
    expect(asanaSectionStatus(target, 'Launch')).toBe('open')
    expect(asanaSectionStatus({ statusMap: { launch: 'done' } }, 'Launch')).toBe('done')
  })
})
