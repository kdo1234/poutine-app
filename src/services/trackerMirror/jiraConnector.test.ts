import { HttpError } from '../../domain/httpClient'
import { afterEach, describe, expect, it } from 'vitest'
import type { MirrorLink, TrackerConnector } from '../../domain/trackerMirror/mirrorTypes'
import { startMockTrackerServer, type MockTrackerServer } from '../../test/mockTracker/mockTrackerServer'
import type { MockJiraFlavor, MockJiraOptions } from '../../test/mockTracker/mockJira'
import { availableTrackerKinds, loadTrackerConnector } from './connectorRegistry'
import { createJiraConnector, jiraArchivedLabel } from './jiraConnector'
import { type TrackerTransport } from './trackerHttp'

let server: MockTrackerServer | null = null

afterEach(async () => {
  await server?.close()
  server = null
})

const ana = { cloud: '557058:ana', datacenter: 'ana' } as const
const bo = { cloud: '557058:bo', datacenter: 'bo' } as const
/** The id the connector reports: Cloud's accountId, Data Center's stable user key (users get
 *  keys in the order the mock knows them). */
const accountOf = { ana: { cloud: ana.cloud, datacenter: 'JIRAUSER10000' }, bo: { cloud: bo.cloud, datacenter: 'JIRAUSER10001' } } as const

async function start(flavor: MockJiraFlavor, extra: Partial<MockJiraOptions> = {}) {
  server = await startMockTrackerServer({
    jira: {
      flavor,
      users: [
        { id: ana[flavor], displayName: 'Ana Taylor', email: 'ana@example.com' },
        { id: bo[flavor], displayName: 'Bo Chen', email: 'bo@example.com', emailVisible: true },
      ],
      teams: [{ id: 'team-uuid-1', name: 'Platform' }],
      groups: ['platform-devs'],
      ...extra,
    },
  })
  return server
}

/** The relay's job in the app: site + this device's credential. */
function transport(target: MockTrackerServer, token = target.token): TrackerTransport {
  const authorization = target.jira.flavor === 'cloud'
    ? `Basic ${Buffer.from(`${target.jira.accountEmail}:${token}`).toString('base64')}`
    : `Bearer ${token}`
  return async (request) => {
    const url = new URL(`${target.url}${request.path}`)
    for (const [key, value] of Object.entries(request.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value))
    const response = await fetch(url, { method: request.method, headers: { ...(request.headers ?? {}), authorization }, ...(request.body !== undefined ? { body: request.body } : {}) })
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => { headers[key] = value })
    return { status: response.status, headers, body: await response.text() }
  }
}

function link(target: MockTrackerServer, overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_jira',
    tracker: 'jira',
    siteUrl: target.url,
    flavor: target.jira.flavor,
    external: { projectKey: 'MOCK' },
    poutineProjectId: 'project_alpha',
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

function connector(target: MockTrackerServer, token?: string): TrackerConnector {
  return createJiraConnector(transport(target, token), { sleep: () => Promise.resolve() })
}

async function listAll(jira: TrackerConnector, target: MirrorLink, since?: string) {
  const items = []
  let cursor: string | undefined
  do {
    const page = await jira.listItems(target, { ...(since ? { since } : {}), ...(cursor ? { cursor } : {}) })
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

describe.each(['cloud', 'datacenter'] as const)('Jira connector (%s)', (flavor) => {
  it('detects the flavour from serverInfo and names the project', async () => {
    const target = await start(flavor)
    const { flavor: _stored, ...unknownFlavor } = link(target)
    expect(await connector(target).describeProject(unknownFlavor)).toEqual({ projectName: 'Mock project', flavor })
  })

  it('creates an issue with the marker, assignee by email, status by transition and priority', async () => {
    const target = await start(flavor)
    const created = await connector(target).createItem(link(target), {
      title: 'Ship it',
      description: 'Do **this** first',
      status: 'open',
      dueDate: '2026-10-01',
      urgent: true,
      assignees: [{ kind: 'person', email: 'ana@example.com' }],
      labels: ['mirror'],
    }, 'task_abc')
    expect(created).toMatchObject({
      key: 'MOCK-1',
      poutineTaskId: 'task_abc',
      archived: false,
      fields: { title: 'Ship it', description: 'Do **this** first', status: 'open', dueDate: '2026-10-01', urgent: true, labels: ['mirror'] },
    })
    // Cloud hides Ana's email; the connector found her by exact email and
    // reports the address it pushed next to her accountId.
    expect(created.fields.assignees).toEqual([{ kind: 'person', externalId: accountOf.ana[flavor], displayName: 'Ana Taylor', email: 'ana@example.com' }])
    const stored = target.jira.issue('MOCK-1')
    expect(stored).toMatchObject({ assigneeId: ana[flavor], priority: 'High', statusId: '3', properties: { poutine: { taskId: 'task_abc' } } })
    expect(stored?.description).toEqual(flavor === 'cloud'
      ? { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Do ' }, { type: 'text', text: 'this', marks: [{ type: 'strong' }] }, { type: 'text', text: ' first' }] }] }
      : 'Do *this* first')
  })

  it('pages the scope, archived issues included, with categories, status map and hidden emails', async () => {
    const target = await start(flavor, { pageSize: 2 })
    target.jira.seedIssue({ summary: 'todo', assigneeId: ana[flavor] })
    target.jira.seedIssue({ summary: 'review', status: 'In Review', assigneeId: bo[flavor], priority: 'Highest' })
    target.jira.seedIssue({ summary: 'done', status: 'Done', duedate: '2026-11-02', labels: [jiraArchivedLabel, 'x'] })
    target.jira.seedIssue({ summary: 'marked', properties: { poutine: { taskId: 'task_m' } } })
    const items = await listAll(connector(target), link(target, { statusMap: { 'In Review': 'done' } }))
    expect(items.map((item) => [item.key, item.fields.title, item.fields.status, item.archived, item.fields.urgent])).toEqual([
      ['MOCK-1', 'todo', 'new', false, false],
      ['MOCK-2', 'review', 'done', false, true],
      // Archived: its status is not read (archiving closes the issue).
      ['MOCK-3', 'done', undefined, true, false],
      ['MOCK-4', 'marked', 'new', false, false],
    ])
    expect(items[2]?.fields).toMatchObject({ dueDate: '2026-11-02', labels: ['x'] })
    expect(items[3]?.poutineTaskId).toBe('task_m')
    expect(items[0]?.fields.assignees).toEqual([flavor === 'cloud'
      ? { kind: 'person', externalId: ana.cloud, displayName: 'Ana Taylor' }
      : { kind: 'person', externalId: accountOf.ana.datacenter, displayName: 'Ana Taylor', email: 'ana@example.com' }])
    expect(items[1]?.fields.assignees).toEqual([{ kind: 'person', externalId: accountOf.bo[flavor], displayName: 'Bo Chen', email: 'bo@example.com' }])
    expect(items.every((item) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(item.updated))).toBe(true)
  })

  it('lists incrementally from an updated stamp and ANDs the link JQL', async () => {
    const target = await start(flavor)
    const scoped = link(target, { external: { projectKey: 'MOCK', jql: 'labels = keep' } })
    target.jira.seedIssue({ summary: 'ancient', labels: ['keep'] })
    target.jira.advanceClock(48 * 3_600_000)
    const since = new Date(target.jira.seedIssue({ summary: 'new', labels: ['keep'] }).updated).toISOString()
    target.jira.seedIssue({ summary: 'other' })
    expect((await listAll(connector(target), scoped, since)).map((item) => item.fields.title)).toEqual(['new'])
    expect((await listAll(connector(target), scoped)).map((item) => item.fields.title)).toEqual(['ancient', 'new'])
  })

  it('reads one issue by id outside the link JQL, and answers null for a deleted one', async () => {
    const target = await start(flavor)
    const scoped = link(target, { external: { projectKey: 'MOCK', jql: 'labels = keep' } })
    const seeded = target.jira.seedIssue({ summary: 'not kept' })
    expect(await listAll(connector(target), scoped)).toEqual([])
    expect(await connector(target).getItem(scoped, seeded.id)).toMatchObject({ externalId: seeded.id, fields: { title: 'not kept' } })
    target.jira.deleteIssue(seeded.id)
    expect(await connector(target).getItem(scoped, seeded.id)).toBeNull()
  })

  it('finds the issue a create made by its marker property, outside the link JQL too', async () => {
    const target = await start(flavor)
    const scoped = link(target, { external: { projectKey: 'MOCK', jql: 'labels = keep' } })
    target.jira.seedIssue({ summary: 'someone else' })
    const created = await connector(target).createItem(scoped, { title: 'made by Poutine' }, 'task_made')
    const since = new Date(target.jira.issue(created.externalId)?.created ?? 0).toISOString()
    expect(await connector(target).findCreatedItem(scoped, 'task_made', since)).toMatchObject({ externalId: created.externalId, poutineTaskId: 'task_made' })
    expect(await connector(target).findCreatedItem(scoped, 'task_other', since)).toBeNull()
  })

  it('updates fields, walks the workflow to the target status and unassigns', async () => {
    const target = await start(flavor)
    const seeded = target.jira.seedIssue({ summary: 'Old', assigneeId: ana[flavor], duedate: '2026-01-01' })
    const updated = await connector(target).updateItem(link(target), seeded.id, { title: 'New', status: 'done', dueDate: null, urgent: false, assignees: [] })
    expect(updated.fields).toMatchObject({ title: 'New', status: 'done', dueDate: null, urgent: false, assignees: [] })
    expect(target.jira.issue(seeded.id)).toMatchObject({ summary: 'New', statusId: '5', duedate: null, assigneeId: null, priority: 'Medium' })
    const reopened = await connector(target).updateItem(link(target), seeded.id, { status: 'new' })
    expect(reopened.fields.status).toBe('new')
  })

  it('S28: closes a skipped task with the poutine-skipped label, reads it back as skipped, and drops the label on reopen', async () => {
    const target = await start(flavor)
    const created = await connector(target).createItem(link(target), { title: 'Skipped at birth', status: 'skipped', labels: ['a'] }, 'task_skip')
    expect(target.jira.issue(created.externalId)).toMatchObject({ statusId: '5', labels: ['a', 'poutine-skipped'] })
    expect(created.fields).toMatchObject({ status: 'skipped', labels: ['a'] })

    const seeded = target.jira.seedIssue({ summary: 'x', labels: ['a'] })
    const skipped = await connector(target).updateItem(link(target), seeded.id, { status: 'skipped' })
    expect(target.jira.issue(seeded.id)).toMatchObject({ statusId: '5', labels: ['a', 'poutine-skipped'] })
    expect(skipped.fields).toMatchObject({ status: 'skipped', labels: ['a'] })
    // A labels edit keeps the skipped label; a status edit decides it.
    await connector(target).updateItem(link(target), seeded.id, { labels: ['b'] })
    expect(target.jira.issue(seeded.id)?.labels).toEqual(['b', 'poutine-skipped'])
    const done = await connector(target).updateItem(link(target), seeded.id, { status: 'done', labels: ['b'] })
    expect(target.jira.issue(seeded.id)).toMatchObject({ statusId: '5', labels: ['b'] })
    expect(done.fields.status).toBe('done')
    await connector(target).updateItem(link(target), seeded.id, { status: 'skipped' })
    const reopened = await connector(target).updateItem(link(target), seeded.id, { status: 'new' })
    expect(target.jira.issue(seeded.id)?.labels).toEqual(['b'])
    expect(reopened.fields.status).toBe('new')
  })

  it('prefers the transition to the status named in the status map', async () => {
    const target = await start(flavor)
    const seeded = target.jira.seedIssue({ summary: 'x', status: 'In Progress' })
    await connector(target).updateItem(link(target, { statusMap: { 'In Review': 'done' } }), seeded.id, { status: 'done' })
    expect(target.jira.issue(seeded.id)?.statusId).toBe('4')
  })

  it('archives by closing and labelling, never deleting, and unarchives by removing the label', async () => {
    const target = await start(flavor)
    const seeded = target.jira.seedIssue({ summary: 'x', labels: ['a'] })
    const archived = await connector(target).archiveItem(link(target), seeded.id)
    expect(archived).toMatchObject({ archived: true, fields: { labels: ['a'] } })
    expect(archived?.fields).not.toHaveProperty('status')
    expect(target.jira.issue(seeded.id)?.statusId).toBe('5')
    expect(target.jira.issue(seeded.id)?.labels).toEqual(['a', jiraArchivedLabel])
    const again = await connector(target).unarchiveItem(link(target), seeded.id)
    expect(again?.archived).toBe(false)
    expect(target.jira.issues()).toHaveLength(1)
  })

  it('pushes the other fields and reports an assignee Jira does not know', async () => {
    const target = await start(flavor)
    const seeded = target.jira.seedIssue({ summary: 'x' })
    await expect(connector(target).updateItem(link(target), seeded.id, { title: 'y', assignees: [{ kind: 'person', email: 'nobody@example.com' }] }))
      .rejects.toThrow(/nobody@example\.com/u)
    expect(target.jira.issue(seeded.id)?.summary).toBe('y')
  })

  it('maps authentication failures and rate limits to typed errors', async () => {
    const target = await start(flavor)
    await expect(connector(target, 'wrong').listItems(link(target), {})).rejects.toMatchObject({ code: 'auth' })
    target.rateLimitNext(1, 0)
    expect((await connector(target).listItems(link(target), {})).items).toEqual([])
    target.rateLimitNext(5, 120)
    const error = await connector(target).listItems(link(target), {}).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({ code: 'rate-limited', retryAfterMs: 120_000 })
  })
})

describe('Jira teams', () => {
  it('reads and writes the Atlassian Teams field on Cloud', async () => {
    const target = await start('cloud')
    const seeded = target.jira.seedIssue({ summary: 'x', team: 'team-uuid-1' })
    const [item] = await listAll(connector(target), link(target))
    expect(item?.fields.assignees).toEqual([{ kind: 'team', externalId: 'team-uuid-1', name: 'Platform' }])
    await connector(target).updateItem(link(target), seeded.id, { assignees: [{ kind: 'person', email: 'bo@example.com' }] })
    expect(target.jira.issue(seeded.id)).toMatchObject({ team: null, assigneeId: bo.cloud })
    await connector(target).updateItem(link(target), seeded.id, { assignees: [{ kind: 'team', externalId: 'team-uuid-1', name: 'Platform' }] })
    expect(target.jira.issue(seeded.id)).toMatchObject({ team: 'team-uuid-1', assigneeId: null })
  })

  it('maps a configured group-picker field to Poutine team names on Data Center', async () => {
    const target = await start('datacenter')
    const configured = link(target, { options: { teamGroups: ['Platform=platform-devs'] } })
    const seeded = target.jira.seedIssue({ summary: 'x', team: 'platform-devs' })
    const [item] = await listAll(connector(target), configured)
    expect(item?.fields.assignees).toEqual([{ kind: 'team', externalId: 'group:platform-devs', name: 'Platform' }])
    await connector(target).updateItem(link(target, { options: { teamGroups: ['Platform=platform-devs'] } }), seeded.id, { assignees: [] })
    expect(target.jira.issue(seeded.id)?.team).toBeNull()
    await connector(target).updateItem(configured, seeded.id, { assignees: [{ kind: 'team', externalId: 'team_local', name: 'Platform' }] })
    expect(target.jira.issue(seeded.id)?.team).toBe('platform-devs')
    // Without a mapping a Data Center link has no team field.
    const [unmapped] = await listAll(connector(target), link(target))
    expect(unmapped?.fields.assignees).toEqual([])
  })
})

describe('Jira registration', () => {
  it('is offered in every build and loaded on demand', async () => {
    expect(availableTrackerKinds(false)).toContain('jira')
    const loaded = await loadTrackerConnector('jira', () => Promise.reject(new Error('unused')))
    expect(loaded?.tracker).toBe('jira')
  })
})
