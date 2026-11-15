import { HttpError } from '../../domain/httpClient'
import { afterEach, describe, expect, it } from 'vitest'
import type { MirrorLink } from '../../domain/trackerMirror/mirrorTypes'
import cloudFixture from '../../test/mockTracker/fixtures/jira-cloud.json' with { type: 'json' }
import dataCenterFixture from '../../test/mockTracker/fixtures/jira-datacenter.json' with { type: 'json' }
import { startMockTrackerServer, type MockTrackerServer } from '../../test/mockTracker/mockTrackerServer'
import { createJiraConnector } from './jiraConnector'
import { type TrackerRequest, type TrackerTransport } from './trackerHttp'

/**
 * Recorded Jira API fixtures (src/test/mockTracker/fixtures/jira-*.json, in
 * the documented Cloud v3 / Data Center v2 response shapes, with the extra
 * fields real sites send) replayed through the Jira connector; and a check
 * that the mock Jira answers in the same shapes, so connector tests against
 * the mock stay honest. Nothing here talks to a real Jira.
 */
type Exchange = {
  request: { method: string; path: string; query?: Record<string, string>; bodyIncludes?: unknown }
  response: { status: number; headers?: Record<string, string>; body: unknown }
}
type Fixture = { site: string; exchanges: Exchange[] }

function includes(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== 'object') return actual === expected
  if (!actual || typeof actual !== 'object') return false
  return Object.entries(expected).every(([key, value]) => includes((actual as Record<string, unknown>)[key], value))
}

function replay(fixture: Fixture, keep: (exchange: Exchange) => boolean = () => true) {
  const exchanges = fixture.exchanges.filter(keep)
  const used = new Set<number>()
  const requests: TrackerRequest[] = []
  const transport: TrackerTransport = (request) => {
    requests.push(request)
    const index = exchanges.findIndex((exchange, position) => !used.has(position)
      && exchange.request.method === request.method
      && exchange.request.path === request.path
      && Object.entries(exchange.request.query ?? {}).every(([key, value]) => String(request.query?.[key]) === value)
      && (exchange.request.bodyIncludes === undefined || includes(JSON.parse(request.body ?? 'null'), exchange.request.bodyIncludes)))
    if (index < 0) return Promise.reject(new Error(`No recorded exchange for ${request.method} ${request.path} ${request.body ?? ''}`))
    used.add(index)
    const { status, headers = {}, body } = exchanges[index]?.response ?? { status: 500, body: '' }
    return Promise.resolve({ status, headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
  }
  return { transport, requests }
}

function link(fixture: Fixture, overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_fixture',
    tracker: 'jira',
    siteUrl: fixture.site,
    external: { projectKey: 'ED' },
    poutineProjectId: 'project_alpha',
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

const noSleep = { sleep: () => Promise.resolve() }
const cloud = cloudFixture as Fixture
const dataCenter = dataCenterFixture as Fixture

describe('recorded Jira Cloud (REST v3) exchanges', () => {
  it('detects Cloud and reads the project', async () => {
    const { transport } = replay(cloud)
    expect(await createJiraConnector(transport, noSleep).describeProject(link(cloud))).toEqual({ projectName: 'Engineering Delivery', flavor: 'cloud' })
  })

  it('reads a search/jql page: ADF, hidden emails, teams, time zones, the marker and archived issues', async () => {
    const { transport, requests } = replay(cloud)
    const jira = createJiraConnector(transport, noSleep)
    const first = await jira.listItems(link(cloud, { flavor: 'cloud' }), {})
    expect(first.nextCursor).toBe('CAEaAggD')
    expect(first.items[0]).toEqual({
      externalId: '10068',
      key: 'ED-24',
      url: 'https://acme.atlassian.net/browse/ED-24',
      updated: '2026-09-20T04:03:11.412Z',
      poutineTaskId: 'task_x7q2',
      archived: false,
      fields: {
        title: 'Rotate the staging certificates',
        description: 'Before **Friday**, ask @Ana Taylor\n\n- api\n- web',
        status: 'open',
        assignees: [
          { kind: 'person', externalId: '557058:f58131cb-b67d-43c7-b30d-6b58d40bd077', displayName: 'Ana Taylor' },
          { kind: 'team', externalId: '36885b3c-1bf0-4f85-a357-c5b858c31de4', name: 'Platform' },
        ],
        dueDate: '2026-10-02',
        urgent: true,
        labels: ['security'],
      },
    })
    expect(first.items[1]).toMatchObject({ key: 'ED-27', archived: true, updated: '2026-09-21T06:00:00.000Z', fields: { labels: [], description: '', assignees: [{ kind: 'person', email: 'bo@example.com' }] } })
    // Archived: its (closed) status is not read.
    expect(first.items[1]?.fields).not.toHaveProperty('status')
    expect(first.items[1]).not.toHaveProperty('poutineTaskId')
    const search = JSON.parse(requests.find((request) => request.path === '/rest/api/3/search/jql')?.body ?? '{}') as { jql: string; fields: string[]; properties: string[] }
    expect(search).toMatchObject({ jql: 'project = "ED" ORDER BY key ASC', properties: ['poutine'] })
    expect(search.fields).toContain('customfield_10001')
    const second = await jira.listItems(link(cloud, { flavor: 'cloud' }), { cursor: first.nextCursor })
    expect(second).toEqual({ items: [] })
  })

  it('moves an issue through a recorded transition list', async () => {
    const { transport, requests } = replay(cloud)
    const moved = await createJiraConnector(transport, noSleep).updateItem(link(cloud, { flavor: 'cloud' }), '10068', { status: 'open' })
    expect(moved.fields.status).toBe('open')
    expect(requests.filter((request) => request.method === 'POST').map((request) => [request.path, request.body])).toEqual([['/rest/api/3/issue/10068/transitions', '{"transition":{"id":"21"}}']])
  })

  it('finds a hidden-email user by exact email', async () => {
    const { transport } = replay(cloud)
    expect(await createJiraConnector(transport, noSleep).accountForEmail?.(link(cloud, { flavor: 'cloud' }), 'Ana@Example.com')).toBe('557058:f58131cb-b67d-43c7-b30d-6b58d40bd077')
  })

  it('maps a missing project and a rate limit to typed errors', async () => {
    const { transport } = replay(cloud)
    await expect(createJiraConnector(transport, noSleep).describeProject(link(cloud, { external: { projectKey: 'NOPE' } }))).rejects.toMatchObject({ code: 'not-found' })
    const limited = await createJiraConnector(replay(cloud).transport, noSleep).listItems(link(cloud, { flavor: 'cloud', external: { projectKey: 'LIMIT' } }), {}).catch((error: unknown) => error)
    expect(limited).toBeInstanceOf(HttpError)
    expect(limited).toMatchObject({ code: 'rate-limited', retryAfterMs: 90_000 })
  })
})

describe('recorded Jira Data Center (REST v2) exchanges', () => {
  const opsLink = (overrides: Partial<MirrorLink> = {}) => link(dataCenter, { external: { projectKey: 'OPS' }, ...overrides })

  it('detects Data Center from a Server deployment', async () => {
    const { transport } = replay(dataCenter)
    expect(await createJiraConnector(transport, noSleep).describeProject(opsLink())).toEqual({ projectName: 'Operations', flavor: 'datacenter' })
  })

  it('reads a search page: wiki markup, names, visible emails, status map and priorities', async () => {
    const { transport, requests } = replay(dataCenter)
    const page = await createJiraConnector(transport, noSleep).listItems(opsLink({ flavor: 'datacenter', statusMap: { 'Waiting for vendor': 'new' } }), {})
    expect(page.nextCursor).toBeUndefined()
    expect(page.items[0]).toMatchObject({
      key: 'OPS-7',
      updated: '2026-09-26T14:45:02.000Z',
      poutineTaskId: 'task_p0',
      fields: {
        description: '## Steps\n\n1. drain **agent-1**\n2. run `apt upgrade`\n\nSee [runbook](https://wiki.example.internal/runbook)',
        status: 'new',
        urgent: true,
        dueDate: '2026-10-15',
        // Data Center users are their stable key (a rename keeps it), not the login name.
        assignees: [{ kind: 'person', externalId: 'JIRAUSER10100', displayName: 'Jane Doe', email: 'Jane.Doe@Example.com' }],
      },
    })
    expect(page.items[1]?.fields).toMatchObject({ status: 'new', urgent: false, assignees: [], labels: ['infra'] })
    expect(JSON.parse(requests[0]?.body ?? '{}')).toMatchObject({ jql: 'project = "OPS" ORDER BY key ASC', startAt: 0 })
  })

  it('finds a user key by email and reports an expired token as an auth error', async () => {
    const { transport } = replay(dataCenter)
    expect(await createJiraConnector(transport, noSleep).accountForEmail?.(opsLink({ flavor: 'datacenter' }), 'jane.doe@example.com')).toBe('JIRAUSER10100')
    const expired = replay(dataCenter, (exchange) => exchange.request.path !== '/rest/api/2/project/OPS' || exchange.response.status === 401)
    await expect(createJiraConnector(expired.transport, noSleep).describeProject(opsLink())).rejects.toMatchObject({ code: 'auth' })
  })
})

describe('the mock Jira answers in the recorded shapes', () => {
  let server: MockTrackerServer | null = null
  afterEach(async () => {
    await server?.close()
    server = null
  })

  type Spec = { [key: string]: Spec | true }
  const issueSpec: Spec = {
    id: true,
    key: true,
    self: true,
    fields: { summary: true, status: { id: true, name: true, statusCategory: { key: true, name: true } }, assignee: { displayName: true, active: true }, duedate: true, priority: { id: true, name: true }, labels: true, updated: true },
  }
  const kind = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)
  function shape(value: unknown, spec: Spec): unknown {
    if (!value || typeof value !== 'object') return kind(value)
    return Object.fromEntries(Object.entries(spec).map(([key, child]) => {
      const inner = (value as Record<string, unknown>)[key]
      return [key, child === true ? kind(inner) : shape(inner, child)]
    }))
  }
  const firstIssue = (fixture: Fixture, path: string) => ((fixture.exchanges.find((exchange) => exchange.request.path === path)?.response.body as { issues: unknown[] }).issues[0])

  it.each([
    ['cloud', cloud, '/rest/api/3/search/jql', { accountId: true }],
    ['datacenter', dataCenter, '/rest/api/2/search', { name: true, key: true, emailAddress: true }],
  ] as const)('%s search issues', async (flavor, fixture, path, userSpec) => {
    server = await startMockTrackerServer({ jira: { flavor, users: [{ id: flavor === 'cloud' ? '557058:ana' : 'jdoe', displayName: 'Ana Taylor', email: 'ana@example.com' }] } })
    server.jira.seedIssue({ summary: 'Shape', assigneeId: flavor === 'cloud' ? '557058:ana' : 'jdoe', duedate: '2026-10-02' })
    const authorization = flavor === 'cloud' ? `Basic ${Buffer.from(`${server.jira.accountEmail}:${server.token}`).toString('base64')}` : `Bearer ${server.token}`
    const response = await fetch(`${server.url}${path}`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify({ jql: 'project = MOCK', properties: ['poutine'] }) })
    const mockIssue = ((await response.json()) as { issues: unknown[] }).issues[0]
    const spec: Spec = { ...issueSpec, fields: { ...(issueSpec.fields as Spec), assignee: { ...((issueSpec.fields as Spec).assignee as Spec), ...userSpec } } }
    expect(shape(mockIssue, spec)).toEqual(shape(firstIssue(fixture, path), spec))
    const updated = (mockIssue as { fields: { updated: string } }).fields.updated
    expect(updated).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{4}$/u)
  })
})
