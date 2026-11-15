import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenOnLoopback, mockExchange, type MockRequestLogEntry } from './mockHttp.ts'
import { scalarText } from '../../domain/scalarText.ts'
import { compareCodePoints } from '../../domain/compareCodePoints.ts'

/**
 * The GitLab flavour of the in-repo mock tracker (docs/tracker-mirror.md
 * "GitLab" and "Mock tracker"): a small, faithful subset of the GitLab REST
 * API v4 as a NON-admin user sees it, over an in-memory store, for the GitLab
 * connector's tests and real-app checks. `npm run tracker:gitlab:live` checks
 * the connector against a real GitLab in a throwaway container; this mock is
 * what every other test uses.
 *
 *   GET  /api/v4/version                         → { version, revision, enterprise }
 *   GET  /api/v4/user                            → the token's user, private email included
 *   GET  /api/v4/users/:id                       → a user; `public_email` only (never the private one)
 *   GET  /api/v4/users?search=                   → name / username substring, or an exact public email
 *   GET  /api/v4/projects/:id-or-encoded-path    → project (+ the token user's permissions)
 *   GET  /api/v4/projects/:id/members/all        → paged members (id, username, name — no email)
 *   GET  /api/v4/projects/:id/issues             → paged issues (state, labels, milestone, search,
 *                                                  updated_after, created_after, order_by, sort,
 *                                                  per_page, page)
 *   GET  /api/v4/projects/:id/issues/:iid        → issue
 *   POST /api/v4/projects/:id/issues             → 201 issue (labels created on the fly)
 *   PUT  /api/v4/projects/:id/issues/:iid        → issue (labels / add_labels / remove_labels,
 *                                                  assignee_ids, due_date, state_event close|reopen)
 *   POST /api/graphql                            → only the multiple-assignees probe
 *
 * Auth: `PRIVATE-TOKEN: <token>` or `Authorization: Bearer <token>`. Like
 * GitLab: an unknown token (or personal access tokens disabled) → 401
 * `{ message: "401 Unauthorized" }`; an expired or revoked one → 401
 * `{ error: "invalid_token", error_description }`; a write with a read-only
 * scope → 403 `insufficient_scope`. Pagination: `x-page`, `x-per-page`,
 * `x-next-page` ('' on the last page), `x-total`, `x-total-pages`, `link`.
 * Without Premium (`multipleAssignees: false`, CE / Free) only the first of
 * several `assignee_ids` is kept, silently, as GitLab does; ids of users who
 * are not project members are ignored. `updated_at` stamps strictly increase
 * and only change when a write changed something. Test controls simulate
 * rate limits (429 + Retry-After), server errors, token problems and edits /
 * deletes by GitLab users.
 *
 * Self-contained (node: imports only) so `scripts/mock-tracker-server.mjs`
 * can run it directly with Node's type stripping.
 */
type MockGitLabUser = { id: number; username: string; name: string; email: string; publicEmail?: string }
type MockGitLabIssue = {
  id: number
  iid: number
  title: string
  description: string
  state: 'opened' | 'closed'
  labels: string[]
  assigneeIds: number[]
  dueDate: string | null
  milestone: string | null
  createdAt: string
  updatedAt: string
  closedAt: string | null
}
type MockGitLabSeed = Partial<Omit<MockGitLabIssue, 'id' | 'iid' | 'createdAt' | 'updatedAt' | 'closedAt'>> & { title: string }
type MockGitLabRequestLogEntry = MockRequestLogEntry
type MockGitLabTokenState = 'active' | 'expired' | 'revoked'

export type MockGitLabServerOptions = {
  token?: string
  port?: number
  /** Everyone the instance knows; the first is the token's user unless `selfId` says otherwise. */
  users?: MockGitLabUser[]
  selfId?: number
  /** Project members (user ids); default every user. */
  memberIds?: number[]
  projectId?: number
  projectPath?: string
  /** The token user's access level in the project (default 30, Developer). */
  accessLevel?: number
  version?: string
  enterprise?: boolean
  /** GitLab Premium/Ultimate: several assignees per issue. */
  multipleAssignees?: boolean
  pageSize?: number
  clockStart?: string
}

export type MockGitLabServer = {
  url: string
  token: string
  projectId: number
  projectPath: string
  issues(): MockGitLabIssue[]
  issue(iid: number): MockGitLabIssue | undefined
  seedIssue(input: MockGitLabSeed): MockGitLabIssue
  /** Edits an issue as a GitLab user would (bumps `updated_at`). */
  editIssue(iid: number, patch: Partial<MockGitLabSeed>): MockGitLabIssue
  deleteIssue(iid: number): void
  addUser(user: MockGitLabUser, member?: boolean): void
  setMultipleAssignees(allowed: boolean): void
  setTokenState(state: MockGitLabTokenState): void
  setTokenScopes(scopes: string[]): void
  /** An administrator turned personal access tokens off for the instance. */
  disablePersonalAccessTokens(disabled: boolean): void
  rateLimitNext(count: number, retryAfterSeconds: number): void
  failNext(count: number, status: number): void
  setPageSize(size: number): void
  requestLog(): MockGitLabRequestLogEntry[]
  clearRequestLog(): void
  close(): Promise<void>
}

class GitLabInputError extends Error {}

export async function startMockGitLabServer(options: MockGitLabServerOptions = {}): Promise<MockGitLabServer> {
  const token = options.token ?? 'mock-token'
  const users = new Map<number, MockGitLabUser>((options.users ?? [{ id: 1, username: 'demo', name: 'Demo User', email: 'demo@example.com' }]).map((user) => [user.id, user]))
  const selfId = options.selfId ?? [...users.keys()][0] ?? 1
  const members = new Set<number>(options.memberIds ?? [...users.keys()])
  const project = { id: options.projectId ?? 42, path: options.projectPath ?? 'mock-group/mock-project' }
  const version = options.version ?? '17.5.1'
  const enterprise = options.enterprise ?? false
  let multipleAssignees = options.multipleAssignees ?? false
  let pageSize = options.pageSize ?? 100
  let clock = Date.parse(options.clockStart ?? '2026-01-01T00:00:00.000Z')
  let tokenState: MockGitLabTokenState = 'active'
  let scopes = ['api']
  let patsDisabled = false
  let rateLimited = 0
  let retryAfterSeconds = 1
  let failures = 0
  let failureStatus = 500
  let nextIid = 1
  let nextId = 9000
  const issues = new Map<number, MockGitLabIssue>()
  const labels = new Set<string>()
  const log: MockGitLabRequestLogEntry[] = []
  let origin = ''

  const tick = () => {
    clock += 1000
    return new Date(clock).toISOString()
  }
  const lower = (value: string) => value.trim().toLowerCase()
  const knownLabel = (name: string) => {
    const existing = [...labels].find((label) => lower(label) === lower(name))
    if (existing) return existing
    labels.add(name)
    return name
  }
  const labelList = (value: unknown): string[] => {
    const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
    return raw.map((label) => String(label).trim()).filter(Boolean)
  }
  const basicUser = (user: MockGitLabUser) => ({ id: user.id, username: user.username, name: user.name, state: 'active', locked: false, avatar_url: null, web_url: `${origin}/${user.username}` })

  const render = (issue: MockGitLabIssue) => {
    const assignees = issue.assigneeIds.map((id) => users.get(id)).filter((user): user is MockGitLabUser => Boolean(user)).map(basicUser)
    return {
      id: issue.id,
      iid: issue.iid,
      project_id: project.id,
      title: issue.title,
      description: issue.description,
      state: issue.state,
      created_at: issue.createdAt,
      updated_at: issue.updatedAt,
      closed_at: issue.closedAt,
      labels: [...issue.labels].sort((a, b) => compareCodePoints(a, b)),
      milestone: issue.milestone ? { id: 1, iid: 1, title: issue.milestone } : null,
      assignees,
      assignee: assignees[0] ?? null,
      author: users.get(selfId) ? basicUser(users.get(selfId) as MockGitLabUser) : null,
      type: 'ISSUE',
      issue_type: 'issue',
      due_date: issue.dueDate,
      confidential: false,
      web_url: `${origin}/${project.path}/-/issues/${issue.iid}`,
      references: { short: `#${issue.iid}`, relative: `#${issue.iid}`, full: `${project.path}#${issue.iid}` },
    }
  }

  const assigneeIdsFrom = (value: unknown): number[] => {
    const raw = Array.isArray(value) ? value : value === null || value === '' || value === undefined ? [] : scalarText(value).split(',')
    const ids = raw.map((entry) => Number(entry)).filter((id) => Number.isInteger(id) && id > 0)
    // GitLab ignores users who cannot see the project; Free keeps only the first.
    const visible = [...new Set(ids)].filter((id) => users.has(id) && members.has(id))
    return multipleAssignees ? visible : visible.slice(0, 1)
  }

  const dueDateFrom = (value: unknown): string | null => {
    if (value === null || value === '') return null
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw new GitLabInputError('due_date is invalid')
    return value
  }

  /** Applies writable fields; true when something changed. */
  const apply = (issue: MockGitLabIssue, body: Record<string, unknown>): boolean => {
    const before = JSON.stringify(issue)
    if ('title' in body) {
      if (typeof body.title !== 'string' || !body.title.trim()) throw new GitLabInputError('title is empty')
      issue.title = body.title
    }
    if ('description' in body) issue.description = typeof body.description === 'string' ? body.description : ''
    if ('due_date' in body) issue.dueDate = dueDateFrom(body.due_date)
    if ('assignee_ids' in body) issue.assigneeIds = assigneeIdsFrom(body.assignee_ids)
    if ('labels' in body) issue.labels = [...new Set(labelList(body.labels).map(knownLabel))]
    if ('add_labels' in body) {
      for (const label of labelList(body.add_labels)) if (!issue.labels.some((candidate) => lower(candidate) === lower(label))) issue.labels.push(knownLabel(label))
    }
    if ('remove_labels' in body) {
      const removed = new Set(labelList(body.remove_labels).map(lower))
      issue.labels = issue.labels.filter((label) => !removed.has(lower(label)))
    }
    if (body.state_event === 'close' && issue.state !== 'closed') {
      issue.state = 'closed'
      issue.closedAt = new Date(clock).toISOString()
    }
    if (body.state_event === 'reopen' && issue.state !== 'opened') {
      issue.state = 'opened'
      issue.closedAt = null
    }
    const changed = JSON.stringify(issue) !== before
    if (changed) issue.updatedAt = tick()
    return changed
  }

  const createIssue = (body: Record<string, unknown>): MockGitLabIssue => {
    if (typeof body.title !== 'string' || !body.title.trim()) throw new GitLabInputError('title is missing')
    const at = tick()
    const issue: MockGitLabIssue = { id: nextId++, iid: nextIid++, title: body.title, description: '', state: 'opened', labels: [], assigneeIds: [], dueDate: null, milestone: null, createdAt: at, updatedAt: at, closedAt: null }
    const { title: _title, ...rest } = body
    apply(issue, rest)
    issue.updatedAt = at
    issues.set(issue.iid, issue)
    return issue
  }

  const seedIssue = (input: MockGitLabSeed): MockGitLabIssue => {
    const issue = createIssue({ title: input.title })
    Object.assign(issue, {
      ...input,
      labels: (input.labels ?? []).map(knownLabel),
      assigneeIds: input.assigneeIds ?? [],
      closedAt: input.state === 'closed' ? issue.createdAt : null,
    })
    return { ...issue, labels: [...issue.labels], assigneeIds: [...issue.assigneeIds] }
  }

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const { url, method, body, send } = await mockExchange(request, response, log)
    const presented = typeof request.headers['private-token'] === 'string'
      ? request.headers['private-token']
      : /^Bearer (.+)$/u.exec(request.headers.authorization ?? '')?.[1]
    if (presented !== token || patsDisabled) return send(401, { message: '401 Unauthorized' })
    if (tokenState !== 'active') {
      const description = tokenState === 'expired' ? 'Token has expired.' : 'Token has been revoked.'
      return send(401, { error: 'invalid_token', error_description: description }, { 'www-authenticate': `Bearer realm="", error="invalid_token", error_description="${description}"` })
    }
    const isWrite = method !== 'GET'
    const allowed = scopes.includes('api') || (!isWrite && scopes.includes('read_api')) || (!isWrite && scopes.includes('read_user') && /^\/api\/v4\/users?(\/|$)/u.test(url.pathname))
    if (!allowed) {
      return send(403, { error: 'insufficient_scope', error_description: 'The request requires higher privileges than provided by the access token.', scope: 'api' })
    }
    if (rateLimited > 0) {
      rateLimited -= 1
      return send(429, { message: 'Retry later' }, { 'retry-after': String(retryAfterSeconds), 'ratelimit-limit': '600', 'ratelimit-remaining': '0' })
    }
    if (failures > 0) {
      failures -= 1
      return send(failureStatus, { message: `${failureStatus} Internal Server Error` })
    }

    const paged = <T>(all: T[]) => {
      const perPage = Math.min(100, Math.max(1, Number(url.searchParams.get('per_page') ?? 20) || 20), pageSize)
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
      const totalPages = Math.max(1, Math.ceil(all.length / perPage))
      const next = page < totalPages ? String(page + 1) : ''
      const linkFor = (target: number) => {
        const params = new URLSearchParams(url.searchParams)
        params.set('page', String(target))
        return `<${origin}${url.pathname}?${params.toString()}>`
      }
      const links = [...(next ? [`${linkFor(page + 1)}; rel="next"`] : []), `${linkFor(1)}; rel="first"`, `${linkFor(totalPages)}; rel="last"`]
      return send(200, all.slice((page - 1) * perPage, page * perPage), {
        'x-page': String(page),
        'x-per-page': String(perPage),
        'x-next-page': next,
        'x-prev-page': page > 1 ? String(page - 1) : '',
        'x-total': String(all.length),
        'x-total-pages': String(totalPages),
        link: links.join(', '),
      })
    }

    try {
      if (url.pathname === '/api/graphql' && method === 'POST') {
        const query = typeof body?.query === 'string' ? body.query : ''
        if (!query.includes('allowsMultipleAssignees')) return send(200, { errors: [{ message: 'The mock answers only the multiple-assignees probe.' }] })
        const nodes = issues.size > 0 ? [{ widgets: [{}, { allowsMultipleAssignees: multipleAssignees }] }] : []
        return send(200, { data: { project: { workItems: { nodes } } } })
      }
      if (!url.pathname.startsWith('/api/v4/')) return send(404, { error: '404 Not Found' })
      const parts = url.pathname.slice('/api/v4/'.length).split('/').filter(Boolean).map(decodeURIComponent)
      if (parts[0] === 'version' && method === 'GET') return send(200, { version, revision: 'mock', kas: { enabled: false }, enterprise })
      if (parts[0] === 'user' && parts.length === 1 && method === 'GET') {
        const me = users.get(selfId) as MockGitLabUser
        return send(200, { ...basicUser(me), email: me.email, public_email: me.publicEmail ?? null, commit_email: me.email, is_admin: false, bot: false })
      }
      if (parts[0] === 'users' && parts.length === 1 && method === 'GET') {
        const search = lower(url.searchParams.get('search') ?? '')
        const hits = [...users.values()].filter((user) => !search || lower(user.publicEmail ?? '') === search || lower(user.username).includes(search) || lower(user.name).includes(search))
        return paged(hits.map(basicUser))
      }
      if (parts[0] === 'users' && parts[1] && parts.length === 2 && method === 'GET') {
        const user = users.get(Number(parts[1]))
        if (!user) return send(404, { message: '404 User Not Found' })
        return send(200, { ...basicUser(user), public_email: user.publicEmail ?? null, bio: '', bot: false })
      }
      if (parts[0] === 'projects' && parts[1]) {
        if (parts[1] !== String(project.id) && parts[1] !== project.path) return send(404, { message: '404 Project Not Found' })
        const rest = parts.slice(2)
        if (rest.length === 0 && method === 'GET') {
          return send(200, {
            id: project.id,
            name: project.path.split('/').pop(),
            path_with_namespace: project.path,
            name_with_namespace: project.path.split('/').join(' / '),
            web_url: `${origin}/${project.path}`,
            issues_enabled: true,
            permissions: { project_access: { access_level: options.accessLevel ?? 30, notification_level: 3 }, group_access: null },
          })
        }
        if (rest[0] === 'members' && rest[1] === 'all' && method === 'GET') {
          return paged([...members].map((id) => users.get(id)).filter((user): user is MockGitLabUser => Boolean(user)).map((user) => ({ ...basicUser(user), access_level: user.id === selfId ? options.accessLevel ?? 30 : 30 })))
        }
        if (rest[0] === 'issues' && rest.length === 1 && method === 'GET') {
          const state = url.searchParams.get('state') ?? 'all'
          const wantedLabels = labelList(url.searchParams.get('labels') ?? '').map(lower)
          const milestone = url.searchParams.get('milestone')
          const search = lower(url.searchParams.get('search') ?? '')
          const updatedAfter = url.searchParams.get('updated_after')
          const createdAfter = url.searchParams.get('created_after')
          const orderBy = url.searchParams.get('order_by') ?? 'created_at'
          const sort = url.searchParams.get('sort') ?? 'desc'
          const matching = [...issues.values()]
            .filter((issue) => state === 'all' || issue.state === state)
            .filter((issue) => wantedLabels.every((label) => issue.labels.some((candidate) => lower(candidate) === label)))
            .filter((issue) => !milestone || issue.milestone === milestone)
            .filter((issue) => !search || lower(issue.title).includes(search) || lower(issue.description).includes(search))
            .filter((issue) => !updatedAfter || issue.updatedAt >= new Date(updatedAfter).toISOString())
            .filter((issue) => !createdAfter || issue.createdAt >= new Date(createdAfter).toISOString())
            .sort((a, b) => {
              const key = orderBy === 'updated_at' ? 'updatedAt' : 'createdAt'
              const order = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : a.id - b.id
              return sort === 'asc' ? order : -order
            })
          return paged(matching.map(render))
        }
        if (rest[0] === 'issues' && rest.length === 1 && method === 'POST') {
          if (scopes.includes('read_api') && !scopes.includes('api')) return send(403, { error: 'insufficient_scope' })
          return send(201, render(createIssue(body ?? {})))
        }
        if (rest[0] === 'issues' && rest[1] && rest.length === 2) {
          const issue = issues.get(Number(rest[1]))
          if (!issue) return send(404, { message: '404 Not found' })
          if (method === 'GET') return send(200, render(issue))
          if (method === 'PUT') {
            const writable = ['title', 'description', 'due_date', 'assignee_ids', 'labels', 'add_labels', 'remove_labels', 'state_event', 'milestone_id', 'confidential']
            if (!body || !writable.some((key) => key in body)) return send(400, { error: `${writable.join(', ')} are missing, at least one parameter must be provided` })
            apply(issue, body)
            return send(200, render(issue))
          }
        }
      }
    } catch (error) {
      if (error instanceof GitLabInputError) return send(400, { error: error.message })
      throw error
    }
    return send(404, { error: '404 Not Found' })
  }

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      response.writeHead(500)
      response.end()
    })
  })
  origin = await listenOnLoopback(server, options.port)
  const copy = (issue: MockGitLabIssue): MockGitLabIssue => ({ ...issue, labels: [...issue.labels], assigneeIds: [...issue.assigneeIds] })

  return {
    url: origin,
    token,
    projectId: project.id,
    projectPath: project.path,
    issues: () => [...issues.values()].map(copy),
    issue: (iid) => {
      const issue = issues.get(iid)
      return issue ? copy(issue) : undefined
    },
    seedIssue,
    editIssue: (iid, patch) => {
      const issue = issues.get(iid)
      if (!issue) throw new Error(`No mock issue #${iid}`)
      Object.assign(issue, patch, patch.labels ? { labels: patch.labels.map(knownLabel) } : {})
      if (patch.state) issue.closedAt = patch.state === 'closed' ? new Date(clock).toISOString() : null
      issue.updatedAt = tick()
      return copy(issue)
    },
    deleteIssue: (iid) => { issues.delete(iid) },
    addUser: (user, member = true) => {
      users.set(user.id, user)
      if (member) members.add(user.id)
    },
    setMultipleAssignees: (allowed) => { multipleAssignees = allowed },
    setTokenState: (state) => { tokenState = state },
    setTokenScopes: (next) => { scopes = [...next] },
    disablePersonalAccessTokens: (disabled) => { patsDisabled = disabled },
    rateLimitNext: (count, seconds) => {
      rateLimited = count
      retryAfterSeconds = seconds
    },
    failNext: (count, status) => {
      failures = count
      failureStatus = status
    },
    setPageSize: (size) => { pageSize = size },
    requestLog: () => [...log],
    clearRequestLog: () => { log.length = 0 },
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}
