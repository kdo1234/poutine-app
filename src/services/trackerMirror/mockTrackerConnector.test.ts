import { HttpError } from '../../domain/httpClient'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockTrackerServer, type MockTrackerServer } from '../../test/mockTracker/mockTrackerServer'
import type { MirrorLink } from '../../domain/trackerMirror/mirrorTypes'
import { createMockTrackerConnector } from './mockTrackerConnector'
import { createTrackerHttpClient, fetchTrackerTransport } from './trackerHttp'
import { at } from '../../test/at';

let server: MockTrackerServer
const sleeps: number[] = []
const sleep = (ms: number) => {
  sleeps.push(ms)
  return Promise.resolve()
}

function link(overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_test',
    tracker: 'mock',
    siteUrl: server.url,
    external: { projectKey: 'MOCK' },
    poutineProjectId: 'project_alpha',
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

function connector(token = server.token) {
  return createMockTrackerConnector(fetchTrackerTransport(server.url, token), { sleep })
}

beforeEach(async () => {
  sleeps.length = 0
  server = await startMockTrackerServer({ users: [{ accountId: 'acct-ana', email: 'ana@example.com', name: 'Ana' }] })
})

afterEach(async () => {
  await server.close()
})

describe('mock tracker connector', () => {
  it('creates an item with the Poutine marker and reads it back canonically', async () => {
    const created = await connector().createItem(link(), {
      title: 'Ship it',
      status: 'open',
      dueDate: '2026-10-01',
      urgent: true,
      assignees: [{ kind: 'person', email: 'ana@example.com' }],
    }, 'task_abc')
    expect(created).toMatchObject({
      externalId: '1',
      key: 'MOCK-1',
      poutineTaskId: 'task_abc',
      archived: false,
      fields: { title: 'Ship it', status: 'open', dueDate: '2026-10-01', urgent: true },
    })
    expect(created.fields.assignees).toEqual([{ kind: 'person', email: 'ana@example.com', externalId: 'acct-ana', displayName: 'Ana' }])
    expect(server.item('1')).toMatchObject({ status: 'in_progress', priority: 'high', externalRef: 'task_abc' })
  })

  it('updates, archives and unarchives without deleting', async () => {
    const seeded = server.seedItem({ title: 'Old' })
    const updated = await connector().updateItem(link(), seeded.id, { title: 'New', status: 'done', dueDate: null })
    expect(updated.fields).toMatchObject({ title: 'New', status: 'done', dueDate: null })
    expect((await connector().archiveItem(link(), seeded.id))?.archived).toBe(true)
    expect(server.item(seeded.id)?.archived).toBe(true)
    expect((await connector().unarchiveItem(link(), seeded.id))?.archived).toBe(false)
    expect(server.items()).toHaveLength(1)
  })

  it('S28: closes a skipped task with the poutine-skipped label, reads it back as skipped, and drops the label on reopen', async () => {
    const created = await connector().createItem(link(), { title: 'Skipped at birth', status: 'skipped' }, 'task_skip')
    expect(server.item(created.externalId)).toMatchObject({ status: 'done', labels: ['poutine-skipped'] })
    expect(created.fields).toMatchObject({ status: 'skipped', labels: [] })
    const seeded = server.seedItem({ title: 'x', labels: ['keep'] })
    expect((await connector().updateItem(link(), seeded.id, { status: 'skipped' })).fields).toMatchObject({ status: 'skipped', labels: ['keep'] })
    expect(server.item(seeded.id)).toMatchObject({ status: 'done', labels: ['keep', 'poutine-skipped'] })
    await connector().updateItem(link(), seeded.id, { labels: [] })
    expect(server.item(seeded.id)?.labels).toEqual(['poutine-skipped'])
    expect((await connector().updateItem(link(), seeded.id, { status: 'done' })).fields.status).toBe('done')
    expect(server.item(seeded.id)).toMatchObject({ status: 'done', labels: [] })
    await connector().updateItem(link(), seeded.id, { status: 'skipped' })
    expect((await connector().updateItem(link(), seeded.id, { status: 'new' })).fields.status).toBe('new')
    expect(server.item(seeded.id)).toMatchObject({ status: 'todo', labels: [] })
  })

  it('pages through every item, archived ones included, and lists incrementally', async () => {
    server.setPageSize(2)
    for (const title of ['a', 'b', 'c', 'd', 'e']) server.seedItem({ title })
    server.editItem('3', { archived: true })
    const titles: string[] = []
    let cursor: string | undefined
    do {
      const page = await connector().listItems(link(), cursor ? { cursor } : {})
      titles.push(...page.items.map((item) => item.fields.title ?? ''))
      cursor = page.nextCursor
    } while (cursor)
    expect(titles).toEqual(['a', 'b', 'c', 'd', 'e'])
    const since = server.item('3')?.updated ?? ''
    const changed = await connector().listItems(link(), { since })
    expect(changed.items.map((item) => item.externalId)).toEqual(['3'])
    expect(at(changed.items, 0).archived).toBe(true)
  })

  it('maps statuses through the link status map', async () => {
    server.seedItem({ title: 'x', status: 'in_progress' })
    const page = await connector().listItems(link({ statusMap: { in_progress: 'new' } }), {})
    expect(at(page.items, 0).fields.status).toBe('new')
  })

  it('raises an auth error for a bad token', async () => {
    await expect(connector('wrong').describeProject(link())).rejects.toMatchObject({ code: 'auth', status: 401 })
  })

  it('waits out a short rate limit and retries', async () => {
    server.rateLimitNext(2, 3)
    await expect(connector().describeProject(link())).resolves.toEqual({ projectName: 'Mock project' })
    expect(sleeps).toEqual([3000, 3000])
  })

  it('stops with rate-limited when Retry-After is too long', async () => {
    server.rateLimitNext(1, 600)
    const error = await connector().describeProject(link()).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({ code: 'rate-limited', retryAfterMs: 600_000 })
  })

  it('retries server errors with backoff, then gives up with an http error', async () => {
    server.failNext(1, 503)
    await expect(connector().describeProject(link())).resolves.toMatchObject({ projectName: 'Mock project' })
    server.failNext(10, 500)
    await expect(connector().describeProject(link())).rejects.toMatchObject({ code: 'http', status: 500 })
  })

  it('reports a missing item as not-found', async () => {
    await expect(connector().updateItem(link(), '999', { title: 'x' })).rejects.toMatchObject({ code: 'not-found' })
  })

  it('declares team support', () => {
    expect(connector().capabilities.teams).toBe(true)
  })

  it('round-trips a team assignee alongside a person', async () => {
    const created = await connector().createItem(link(), {
      title: 'Ship it',
      assignees: [{ kind: 'person', email: 'ana@example.com' }, { kind: 'team', externalId: 'grp-eng', name: 'Engineering' }],
    }, 'task_abc')
    expect(created.fields.assignees).toEqual(expect.arrayContaining([
      { kind: 'person', email: 'ana@example.com', externalId: 'acct-ana', displayName: 'Ana' },
      { kind: 'team', externalId: 'grp-eng', name: 'Engineering' },
    ]))
    const fetched = await connector().updateItem(link(), created.externalId, {})
    expect(fetched.fields.assignees).toEqual(expect.arrayContaining([{ kind: 'team', externalId: 'grp-eng', name: 'Engineering' }]))
  })

  it('a team seeded directly on the mock server lists back as a team assignee', async () => {
    const seeded = server.seedItem({ title: 'Design review', assignees: [{ kind: 'team', id: 'grp-design', name: 'Design' }] })
    const page = await connector().listItems(link(), {})
    expect(page.items.find((item) => item.externalId === seeded.id)?.fields.assignees).toEqual([{ kind: 'team', externalId: 'grp-design', name: 'Design' }])
  })
})

describe('tracker http helpers', () => {
  it('never resends a create: a POST that failed in transit or with a 5xx is tried once (it may have landed)', async () => {
    let calls = 0
    const offline = createTrackerHttpClient(() => { calls += 1; return Promise.reject(new Error('socket hang up')) }, { sleep })
    await expect(offline.json({ method: 'POST', path: '/items', json: { title: 'x' } })).rejects.toMatchObject({ code: 'network' })
    expect(calls).toBe(1)
    calls = 0
    const failing = createTrackerHttpClient(() => { calls += 1; return Promise.resolve({ status: 502, headers: {}, body: '' }) }, { sleep })
    await expect(failing.json({ method: 'POST', path: '/items', json: { title: 'x' } })).rejects.toMatchObject({ code: 'http', status: 502 })
    expect(calls).toBe(1)
  })

  it('retries idempotent requests: reads, PUT/DELETE, and a POST marked idempotent (a search)', async () => {
    for (const request of [{ method: 'GET' as const, path: '/x' }, { method: 'PUT' as const, path: '/x' }, { method: 'DELETE' as const, path: '/x' }, { method: 'POST' as const, path: '/search', idempotent: true }]) {
      let calls = 0
      const client = createTrackerHttpClient(() => {
        calls += 1
        return calls === 1 ? Promise.reject(new Error('reset')) : Promise.resolve({ status: 200, headers: {}, body: '{"ok":true}' })
      }, { sleep })
      await expect(client.json(request)).resolves.toEqual({ ok: true })
      expect(calls).toBe(2)
    }
  })

  it('retries any request the tracker answered 429 (it was not applied)', async () => {
    let calls = 0
    const client = createTrackerHttpClient(() => {
      calls += 1
      const headers: Record<string, string> = calls === 1 ? { 'retry-after': '1' } : {}
      return Promise.resolve({ status: calls === 1 ? 429 : 201, headers, body: calls === 1 ? '' : '{"id":"1"}' })
    }, { sleep })
    await expect(client.json({ method: 'POST', path: '/items' })).resolves.toEqual({ id: '1' })
    expect(calls).toBe(2)
  })

  it('turns a transport exception into a network error after retries', async () => {
    const client = createTrackerHttpClient(() => Promise.reject(new Error('offline')), { sleep, maxRetries: 1 })
    await expect(client.json({ method: 'GET', path: '/x' })).rejects.toMatchObject({ code: 'network' })
  })
})
