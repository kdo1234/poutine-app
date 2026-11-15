import { afterEach, describe, expect, it } from 'vitest'
import recorded from './fixtures/asana-recorded.json' with { type: 'json' }
import type { MirrorLink, RemoteItem } from '../../domain/trackerMirror/mirrorTypes'
import { startMockAsanaServer } from '../../test/mockTracker/mockAsanaServer'
import { createAsanaConnector } from './asanaConnector'
import type { TrackerRequest, TrackerTransport } from './trackerHttp'
import { at } from '../../test/at';

/**
 * Replays fixtures/asana-recorded.json — Asana REST API 1.0 exchanges in the
 * documented shapes — through the connector: every request it sends must be
 * the next recorded one (method, path, query, body), and it must read the
 * recorded responses correctly. No network, no real Asana.
 */
type Exchange = {
  request: { method: string; path: string; query?: Record<string, string>; body?: unknown }
  response: { status: number; headers?: Record<string, string>; body: unknown }
}

const exchanges = (recorded as { exchanges: Exchange[] }).exchanges

function replayTransport(queue: Exchange[]): TrackerTransport {
  return (request: TrackerRequest) => {
    const next = queue.shift()
    if (!next) throw new Error(`Unexpected request ${request.method} ${request.path}`)
    const query = Object.fromEntries(Object.entries(request.query ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))
    expect({ method: request.method, path: request.path, query, body: request.body === undefined ? undefined : JSON.parse(request.body) as unknown })
      .toEqual({ method: next.request.method, path: next.request.path, query: next.request.query ?? {}, body: next.request.body })
    return Promise.resolve({ status: next.response.status, headers: next.response.headers ?? {}, body: JSON.stringify(next.response.body) })
  }
}

const link: MirrorLink = {
  id: 'mirror_asana',
  tracker: 'asana',
  siteUrl: 'https://app.asana.com',
  external: { projectKey: '1204000000000001' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}

let closeServer: (() => Promise<void>) | null = null
afterEach(async () => {
  await closeServer?.()
  closeServer = null
})

describe('Asana connector — recorded API fixtures', () => {
  it('describes, lists (through a 429 and two pages), creates and archives exactly as recorded', async () => {
    const queue = [...exchanges]
    const sleeps: number[] = []
    const asana = createAsanaConnector(replayTransport(queue), { sleep: (ms) => { sleeps.push(ms); return Promise.resolve() } })

    await expect(asana.describeProject(link)).resolves.toEqual({ projectName: 'Website relaunch' })

    const items: RemoteItem[] = []
    let cursor: string | undefined
    do {
      const page = await asana.listItems(link, cursor ? { cursor } : {})
      items.push(...page.items)
      cursor = page.nextCursor
    } while (cursor)
    expect(sleeps).toEqual([2000])
    expect(items.map((item) => [item.externalId, item.fields.title, item.fields.status, item.archived])).toEqual([
      ['1206000000000101', 'Plan the launch', 'open', false],
      ['1206000000000102', 'Old chore', undefined, true],
      ['1206000000000103', 'Write the post', 'done', false],
    ])
    expect(items[0]).toMatchObject({
      url: 'https://app.asana.com/0/1204000000000001/1206000000000101',
      updated: '2026-09-20T08:15:00.000Z',
      fields: {
        description: 'Kick-off notes',
        dueDate: '2026-10-02',
        labels: ['infra'],
        assignees: [
          { kind: 'person', externalId: '1201000000000051', email: 'ana@example.com', displayName: 'Ana Silva' },
          { kind: 'team', externalId: '1202000000000031', name: 'Engineering' },
        ],
      },
    })
    expect(at(items, 1).fields.labels).toEqual([])

    const created = await asana.createItem(link, {
      title: 'Ship it',
      description: 'From Poutine',
      dueDate: '2026-10-05',
      status: 'open',
      labels: ['release'],
      assignees: [{ kind: 'person', email: 'ana@example.com' }, { kind: 'team', externalId: '1202000000000031', name: 'Engineering' }],
    }, 'task_ship')
    expect(created).toMatchObject({ externalId: '1206000000000104', poutineTaskId: 'task_ship', fields: { status: 'open', labels: ['release'] } })

    const archived = await asana.archiveItem(link, '1206000000000104')
    expect(archived).toMatchObject({ archived: true, updated: '2026-09-27T10:00:06.000Z', fields: { labels: ['release'] } })
    expect(archived?.fields.status).toBeUndefined()
    expect(queue).toEqual([])
  })

  it('the mock Asana server answers tasks in the recorded shape', async () => {
    const server = await startMockAsanaServer({ users: [{ gid: 'u', email: 'u@example.com', name: 'U' }], teamField: { name: 'Team', subtype: 'enum', options: ['A'] } })
    closeServer = server.close
    const seeded = server.seedTask({ name: 'x', assignee: 'u', tagNames: ['t'], teams: ['A'] })
    const recordedTask = at((exchanges.find((exchange) => exchange.request.path === '/api/1.0/tasks' && exchange.response.status === 200)?.response.body as { data: Array<Record<string, unknown>> }).data, 0)
    const mockTask = server.renderedTask(seeded.gid) ?? {}
    for (const key of Object.keys(recordedTask)) expect(mockTask).toHaveProperty(key)
    expect(Object.keys(mockTask.assignee as object).sort()).toEqual(Object.keys(recordedTask.assignee as object).sort())
    expect(Object.keys(at((mockTask.memberships as Array<Record<string, unknown>>), 0)).sort()).toEqual(['project', 'section'])
  })
})
