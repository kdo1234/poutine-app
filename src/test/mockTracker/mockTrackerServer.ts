import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createMockJira, type MockJiraControl, type MockJiraOptions } from './mockJira.ts'
import { listenOnLoopback, readJsonObject } from './mockHttp.ts'
import { at } from '../at'

/**
 * In-repo mock issue tracker (PHASES-1-9-PLAN.md J1) for tests and local
 * development — the tracker mirror is never pointed at a real Jira or Asana
 * in tests. A small generic REST API over an in-memory store:
 *
 *   GET    /api/projects/:project                   → { key, name }
 *   GET    /api/projects/:project/items?updatedSince=&cursor=&limit=
 *                                                   → { items, nextCursor? } (archived included)
 *   POST   /api/projects/:project/items             → 201 item
 *   PATCH  /api/items/:id                           → item
 *   POST   /api/items/:id/archive | /unarchive      → item
 *   DELETE /api/items/:id                           → 204 (a hard delete by a tracker user)
 *   GET    /api/users?email=                        → { users }
 *
 * Every request needs `Authorization: Bearer <token>` (401 otherwise).
 * Paths under `/rest/api/` are a Jira (Cloud v3 or Data Center v2, per
 * `options.jira.flavor`; see mockJira.ts), controlled through `server.jira`.
 * Test controls simulate paging, rate limits (429 + Retry-After), server
 * errors and remote edits. `updated` stamps are strictly increasing.
 *
 * Self-contained (node: imports only) so `scripts/mock-tracker-server.mjs`
 * can run it directly with Node's type stripping.
 */
export type MockTrackerStatus = 'todo' | 'in_progress' | 'done'

export type MockTrackerUser = { accountId: string; email?: string; name: string }

/** A tracker team/group an item can be assigned to, alongside people. */
type MockTrackerGroup = { id: string; name: string }
type MockTrackerAssignee = MockTrackerUser | ({ kind: 'team' } & MockTrackerGroup)

export type MockTrackerItem = {
  id: string
  key: string
  project: string
  title: string
  status: MockTrackerStatus
  dueDate: string | null
  priority: 'high' | 'normal'
  assignees: MockTrackerAssignee[]
  labels: string[]
  archived: boolean
  updated: string
  /** The Poutine task id the item was created from (the create marker). */
  externalRef?: string
}

type MockTrackerRequestLogEntry = { method: string; path: string; status: number }

export type MockTrackerServer = {
  url: string
  token: string
  items(): MockTrackerItem[]
  item(id: string): MockTrackerItem | undefined
  /** Adds an item as if a tracker user created it. */
  seedItem(input: Partial<MockTrackerItem> & { title: string; project?: string }): MockTrackerItem
  /** Edits an item as if a tracker user changed it (bumps `updated`). */
  editItem(id: string, patch: Partial<Omit<MockTrackerItem, 'id' | 'updated'>>): MockTrackerItem
  /** Removes an item as if a tracker user hard-deleted it. */
  deleteItem(id: string): void
  /** Leaves an item out of project listings (outside the link's filter) — still readable by id. */
  setOutOfScope(id: string, out: boolean): void
  addUser(user: MockTrackerUser): void
  addGroup(group: MockTrackerGroup): void
  /** The next `count` requests answer 429 with Retry-After `retryAfterSeconds`. */
  rateLimitNext(count: number, retryAfterSeconds: number): void
  /** The next `count` requests answer `status`. */
  failNext(count: number, status: number): void
  setPageSize(size: number): void
  /** The Jira routes' test controls (mockJira.ts). */
  jira: MockJiraControl
  requestLog(): MockTrackerRequestLogEntry[]
  clearRequestLog(): void
  close(): Promise<void>
}

export type MockTrackerServerOptions = {
  token?: string
  port?: number
  projects?: Array<{ key: string; name: string }>
  users?: MockTrackerUser[]
  groups?: MockTrackerGroup[]
  pageSize?: number
  /** Start of the `updated` clock (ISO). */
  clockStart?: string
  /** Jira flavour and data for the `/rest/api/` routes (default: Cloud). */
  jira?: MockJiraOptions
}

export async function startMockTrackerServer(options: MockTrackerServerOptions = {}): Promise<MockTrackerServer> {
  const token = options.token ?? 'mock-token'
  const projects = new Map((options.projects ?? [{ key: 'MOCK', name: 'Mock project' }]).map((project) => [project.key, project]))
  const users = new Map<string, MockTrackerUser>((options.users ?? []).map((user) => [user.accountId, user]))
  const groups = new Map<string, MockTrackerGroup>((options.groups ?? []).map((group) => [group.id, group]))
  const items = new Map<string, MockTrackerItem>()
  // Items the link's listing leaves out (outside a filter), still readable by id.
  const outOfScope = new Set<string>()
  const log: MockTrackerRequestLogEntry[] = []
  let pageSize = options.pageSize ?? 50
  let nextId = 1
  let clock = Date.parse(options.clockStart ?? '2026-01-01T00:00:00.000Z')
  let rateLimited = 0
  let retryAfterSeconds = 1
  let failures = 0
  let failureStatus = 500
  let serverUrl = ''
  const jira = createMockJira({ clockStart: options.clockStart, ...options.jira }, () => serverUrl)

  const tick = () => {
    clock += 1000
    return new Date(clock).toISOString()
  }
  const keyCounters = new Map<string, number>()
  const nextKey = (project: string) => {
    const next = (keyCounters.get(project) ?? 0) + 1
    keyCounters.set(project, next)
    return `${project}-${next}`
  }

  const userFromInput = (input: unknown): MockTrackerUser | null => {
    if (!input || typeof input !== 'object') return null
    const candidate = input as { accountId?: unknown; email?: unknown; name?: unknown }
    if (typeof candidate.accountId === 'string' && users.has(candidate.accountId)) return users.get(candidate.accountId) ?? null
    if (typeof candidate.email === 'string' && candidate.email) {
      const email = candidate.email.trim().toLowerCase()
      const existing = [...users.values()].find((user) => user.email?.toLowerCase() === email)
      if (existing) return existing
      // Like trackers that invite by email: an unknown address becomes a user.
      const user = { accountId: `acct-${users.size + 1}`, email, name: typeof candidate.name === 'string' ? candidate.name : email }
      users.set(user.accountId, user)
      return user
    }
    return null
  }

  const groupFromInput = (input: unknown): (MockTrackerGroup & { kind: 'team' }) | null => {
    if (!input || typeof input !== 'object') return null
    const candidate = input as { kind?: unknown; id?: unknown; name?: unknown }
    if (candidate.kind !== 'team') return null
    if (typeof candidate.id === 'string' && groups.has(candidate.id)) return { kind: 'team', ...(groups.get(candidate.id) as MockTrackerGroup) }
    if (typeof candidate.name === 'string' && candidate.name) {
      const name = candidate.name
      const existing = [...groups.values()].find((group) => group.name.toLowerCase() === name.toLowerCase())
      if (existing) return { kind: 'team', ...existing }
      // Like trackers that reference a team by name: an unknown group becomes known.
      const group = { id: typeof candidate.id === 'string' && candidate.id ? candidate.id : `grp-${groups.size + 1}`, name }
      groups.set(group.id, group)
      return { kind: 'team', ...group }
    }
    return null
  }

  const assigneeFromInput = (input: unknown): MockTrackerAssignee | null => groupFromInput(input) ?? userFromInput(input)

  const applyPatch = (item: MockTrackerItem, body: Record<string, unknown>) => {
    if (typeof body.title === 'string') item.title = body.title
    if (body.status === 'todo' || body.status === 'in_progress' || body.status === 'done') item.status = body.status
    if ('dueDate' in body) item.dueDate = typeof body.dueDate === 'string' && body.dueDate ? body.dueDate : null
    if (body.priority === 'high' || body.priority === 'normal') item.priority = body.priority
    if (Array.isArray(body.assignees)) item.assignees = body.assignees.map(assigneeFromInput).filter((assignee): assignee is MockTrackerAssignee => Boolean(assignee))
    if (Array.isArray(body.labels)) item.labels = body.labels.filter((label): label is string => typeof label === 'string')
  }

  const createItem = (project: string, body: Record<string, unknown>): MockTrackerItem => {
    const item: MockTrackerItem = {
      id: String(nextId++),
      key: nextKey(project),
      project,
      title: '',
      status: 'todo',
      dueDate: null,
      priority: 'normal',
      assignees: [],
      labels: [],
      archived: false,
      updated: tick(),
      ...(typeof body.externalRef === 'string' && body.externalRef ? { externalRef: body.externalRef } : {}),
    }
    applyPatch(item, body)
    items.set(item.id, item)
    return item
  }

  const readBody = readJsonObject

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'https://mock.invalid')
    const method = request.method ?? 'GET'
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      log.push({ method, path: url.pathname + url.search, status })
      response.writeHead(status, { 'content-type': 'application/json', ...headers })
      response.end(body === undefined ? '' : JSON.stringify(body))
    }
    const jiraRoute = url.pathname.startsWith('/rest/')
    const authorized = jiraRoute ? jira.authorized(request.headers.authorization, token) : request.headers.authorization === `Bearer ${token}`
    if (!authorized) return send(401, { error: 'Invalid or missing token.' })
    if (rateLimited > 0) {
      rateLimited -= 1
      return send(429, { error: 'Too many requests.' }, { 'retry-after': String(retryAfterSeconds) })
    }
    if (failures > 0) {
      failures -= 1
      return send(failureStatus, { error: 'Mock failure.' })
    }
    if (jiraRoute) {
      const result = await jira.handle(method, url, () => readBody(request))
      return send(result.status, result.body)
    }
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts[0] !== 'api') return send(404, { error: 'Not found.' })

    if (parts[1] === 'users' && method === 'GET') {
      const email = url.searchParams.get('email')?.toLowerCase()
      return send(200, { users: [...users.values()].filter((user) => !email || user.email?.toLowerCase() === email) })
    }
    if (parts[1] === 'projects' && parts[2]) {
      const project = projects.get(decodeURIComponent(parts[2]))
      if (!project) return send(404, { error: 'No such project.' })
      if (parts.length === 3 && method === 'GET') return send(200, project)
      if (parts[3] === 'items' && method === 'GET') {
        const since = url.searchParams.get('updatedSince')
        const cursor = Number(url.searchParams.get('cursor') ?? '0') || 0
        const limit = Math.min(Number(url.searchParams.get('limit') ?? pageSize) || pageSize, pageSize)
        // `all`: ignore the listing scope (a lookup by id or marker, like a tracker's own search).
        const everything = url.searchParams.get('all') === 'true'
        const matching = [...items.values()]
          .filter((item) => item.project === project.key && (!since || item.updated >= since) && (everything || !outOfScope.has(item.id)))
          .sort((a, b) => Number(a.id) - Number(b.id))
        const page = matching.slice(cursor, cursor + limit)
        const next = cursor + limit < matching.length ? String(cursor + limit) : undefined
        return send(200, { items: page, ...(next ? { nextCursor: next } : {}) })
      }
      if (parts[3] === 'items' && method === 'POST') {
        const body = await readBody(request)
        if (typeof body.title !== 'string' || !body.title.trim()) return send(400, { error: 'title is required.' })
        return send(201, createItem(project.key, body))
      }
    }
    if (parts[1] === 'items' && parts[2]) {
      const item = items.get(parts[2])
      if (!item) return send(404, { error: 'No such item.' })
      if (parts.length === 3 && method === 'GET') return send(200, item)
      if (parts.length === 3 && method === 'PATCH') {
        applyPatch(item, await readBody(request))
        item.updated = tick()
        return send(200, item)
      }
      if (parts.length === 3 && method === 'DELETE') {
        items.delete(item.id)
        return send(204)
      }
      if (parts[3] === 'archive' && method === 'POST') {
        item.archived = true
        item.updated = tick()
        return send(200, item)
      }
      if (parts[3] === 'unarchive' && method === 'POST') {
        item.archived = false
        item.updated = tick()
        return send(200, item)
      }
    }
    return send(404, { error: 'Not found.' })
  }

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      response.writeHead(500)
      response.end()
    })
  })
  serverUrl = await listenOnLoopback(server, options.port)

  return {
    url: serverUrl,
    token,
    items: () => [...items.values()].map((item) => ({ ...item, assignees: [...item.assignees], labels: [...item.labels] })),
    item: (id) => {
      const item = items.get(id)
      return item ? { ...item, assignees: [...item.assignees], labels: [...item.labels] } : undefined
    },
    seedItem: (input) => {
      const project = input.project ?? at([...projects.keys()], 0)
      const item = createItem(project, { title: input.title })
      Object.assign(item, { ...input, id: item.id, key: input.key ?? item.key, project, updated: item.updated })
      return { ...item }
    },
    editItem: (id, patch) => {
      const item = items.get(id)
      if (!item) throw new Error(`No mock item ${id}`)
      Object.assign(item, patch)
      item.updated = tick()
      return { ...item }
    },
    deleteItem: (id) => { items.delete(id) },
    setOutOfScope: (id, out) => {
      if (out) outOfScope.add(id)
      else outOfScope.delete(id)
    },
    addUser: (user) => { users.set(user.accountId, user) },
    addGroup: (group) => { groups.set(group.id, group) },
    rateLimitNext: (count, seconds) => {
      rateLimited = count
      retryAfterSeconds = seconds
    },
    failNext: (count, status) => {
      failures = count
      failureStatus = status
    },
    setPageSize: (size) => { pageSize = size },
    jira: jira.control,
    requestLog: () => [...log],
    clearRequestLog: () => { log.length = 0 },
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}
