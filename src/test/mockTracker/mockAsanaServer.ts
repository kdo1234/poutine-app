import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenOnLoopback } from './mockHttp.ts'
import { at } from '../at';

/**
 * The Asana flavour of the in-repo mock tracker (PHASES-1-9-PLAN.md J3;
 * docs/tracker-mirror.md "Mock tracker"). A small, faithful subset of the
 * Asana REST API 1.0 over an in-memory store, for the Asana connector's tests
 * and real-app checks — the mirror is never pointed at a real Asana.
 *
 *   GET  /api/1.0/projects/:gid                      → { data: project (workspace, team) }
 *   GET  /api/1.0/projects/:gid/sections             → paged sections
 *   GET  /api/1.0/projects/:gid/custom_field_settings→ paged settings (the team enum field)
 *   GET  /api/1.0/tasks?project=&modified_since=&limit=&offset= → paged tasks (completed included)
 *   GET  /api/1.0/tasks/:gid                         → { data: task }
 *   POST /api/1.0/tasks                              → 201 { data: task }
 *   PUT  /api/1.0/tasks/:gid                         → { data: task } (tags/projects not writable)
 *   DELETE /api/1.0/tasks/:gid                       → { data: {} } (an Asana user deleting it)
 *   POST /api/1.0/tasks/:gid/addTag | /removeTag     → { data: {} }
 *   POST /api/1.0/sections/:gid/addTask              → { data: {} }
 *   GET  /api/1.0/workspaces/:gid/tags | /teams      → paged tags / teams
 *   POST /api/1.0/workspaces/:gid/tags               → 201 { data: tag }
 *
 * Bodies are wrapped in `{ data }` both ways; errors are `{ errors: [{ message }] }`.
 * Auth is `Authorization: Bearer <personal access token>` (401 otherwise).
 * Lists page with `limit` (1–100) and an opaque `offset`, answering
 * `next_page: { offset, path, uri } | null`. Test controls simulate rate
 * limits (429 + Retry-After), server errors, an Asana that refuses the
 * `external` field, and edits/deletes by Asana users. `modified_at` stamps
 * are strictly increasing. The mock ignores `opt_fields` and always answers
 * the full shape the connector asks for.
 *
 * Self-contained (node: imports only) so `scripts/mock-tracker-server.mjs`
 * can run it directly with Node's type stripping.
 */
type MockAsanaUser = { gid: string; email: string; name: string }
type MockAsanaTeam = { gid: string; name: string }
type MockAsanaTag = { gid: string; name: string }
type MockAsanaSection = { gid: string; name: string }
type MockAsanaEnumOption = { gid: string; name: string }
type MockAsanaCustomField = { gid: string; name: string; resource_subtype: 'enum' | 'multi_enum'; enum_options: MockAsanaEnumOption[] }

/** Stored task (ids, not expanded objects). */
type MockAsanaTask = {
  gid: string
  name: string
  notes: string
  completed: boolean
  completed_at: string | null
  due_on: string | null
  assignee: string | null
  tags: string[]
  section: string
  created_at: string
  modified_at: string
  external: { gid: string; data: string } | null
  /** Custom field gid → enum option gids. */
  customValues: Record<string, string[]>
}

type MockAsanaRequestLogEntry = { method: string; path: string; status: number; body?: unknown }

export type MockAsanaServerOptions = {
  token?: string
  port?: number
  users?: MockAsanaUser[]
  teams?: MockAsanaTeam[]
  /** Project sections in board order (default To do, Doing, Done). */
  sections?: string[]
  /** An enum / multi-enum custom field on the project whose option names are team names. */
  teamField?: { name: string; subtype: 'enum' | 'multi_enum'; options: string[] }
  pageSize?: number
  clockStart?: string
}

type MockAsanaSeed = Partial<Omit<MockAsanaTask, 'gid' | 'modified_at' | 'created_at' | 'section'>> & {
  name: string
  /** Section name (default: the first section). */
  section?: string
  /** Team option names for the team custom field. */
  teams?: string[]
  /** Tag names (created in the workspace when missing). */
  tagNames?: string[]
}

export type MockAsanaServer = {
  url: string
  token: string
  workspaceGid: string
  projectGid: string
  teamFieldGid: string | null
  sectionGid(name: string): string
  tagGid(name: string): string | undefined
  tasks(): MockAsanaTask[]
  task(gid: string): MockAsanaTask | undefined
  /** The task as the API renders it. */
  renderedTask(gid: string): Record<string, unknown> | undefined
  seedTask(input: MockAsanaSeed): MockAsanaTask
  /** Edits a task as if an Asana user changed it (bumps `modified_at`). */
  editTask(gid: string, patch: Partial<MockAsanaSeed>): MockAsanaTask
  deleteTask(gid: string): void
  addUser(user: MockAsanaUser): void
  addTeam(team: MockAsanaTeam): void
  rateLimitNext(count: number, retryAfterSeconds: number): void
  failNext(count: number, status: number): void
  rejectExternal(reject: boolean): void
  setPageSize(size: number): void
  requestLog(): MockAsanaRequestLogEntry[]
  clearRequestLog(): void
  close(): Promise<void>
}

class AsanaInputError extends Error {}

export async function startMockAsanaServer(options: MockAsanaServerOptions = {}): Promise<MockAsanaServer> {
  const token = options.token ?? 'mock-token'
  let nextGid = 1_200_000_000_000_100
  const gid = () => String(nextGid++)
  const workspace = { gid: '1200000000000001', name: 'Mock workspace' }
  const users = new Map<string, MockAsanaUser>((options.users ?? []).map((user) => [user.gid, user]))
  const teams = new Map<string, MockAsanaTeam>((options.teams ?? []).map((team) => [team.gid, team]))
  const projectTeam = [...teams.values()][0] ?? null
  const project = { gid: '1200000000000010', name: 'Mock Asana project' }
  const sections: MockAsanaSection[] = (options.sections ?? ['To do', 'Doing', 'Done']).map((name) => ({ gid: gid(), name }))
  const tags = new Map<string, MockAsanaTag>()
  const teamField: MockAsanaCustomField | null = options.teamField
    ? { gid: gid(), name: options.teamField.name, resource_subtype: options.teamField.subtype, enum_options: options.teamField.options.map((name) => ({ gid: gid(), name })) }
    : null
  const tasks = new Map<string, MockAsanaTask>()
  const log: MockAsanaRequestLogEntry[] = []
  let pageSize = options.pageSize ?? 100
  let clock = Date.parse(options.clockStart ?? '2026-01-01T00:00:00.000Z')
  let rateLimited = 0
  let retryAfterSeconds = 1
  let failures = 0
  let failureStatus = 500
  let refuseExternal = false

  const tick = () => {
    clock += 1000
    return new Date(clock).toISOString()
  }

  const userFor = (value: unknown): string | null => {
    if (value === null) return null
    if (typeof value !== 'string' || !value) throw new AsanaInputError('assignee: Not a recognized ID')
    if (users.has(value)) return value
    const email = value.trim().toLowerCase()
    const user = [...users.values()].find((candidate) => candidate.email.toLowerCase() === email)
    if (!user) throw new AsanaInputError(`assignee: Not a recognized ID: ${value}`)
    return user.gid
  }

  const sectionByGid = (value: string) => sections.find((section) => section.gid === value)

  const applyCustomFields = (task: MockAsanaTask, value: unknown) => {
    if (!value || typeof value !== 'object') return
    for (const [fieldGid, raw] of Object.entries(value as Record<string, unknown>)) {
      if (!teamField || fieldGid !== teamField.gid) throw new AsanaInputError(`custom_fields: Unknown custom field ${fieldGid}`)
      const values = raw === null ? [] : Array.isArray(raw) ? raw : [raw]
      if (teamField.resource_subtype === 'enum' && values.length > 1) throw new AsanaInputError('custom_fields: an enum field takes one option')
      for (const option of values) {
        if (typeof option !== 'string' || !teamField.enum_options.some((candidate) => candidate.gid === option)) throw new AsanaInputError(`custom_fields: Unknown enum option ${String(option)}`)
      }
      task.customValues[fieldGid] = values as string[]
    }
  }

  const applyWritable = (task: MockAsanaTask, body: Record<string, unknown>) => {
    if (typeof body.name === 'string') task.name = body.name
    if (typeof body.notes === 'string') task.notes = body.notes
    if ('due_on' in body) {
      if (body.due_on !== null && (typeof body.due_on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(body.due_on))) throw new AsanaInputError('due_on: Invalid date')
      task.due_on = body.due_on as string | null
    }
    if (typeof body.completed === 'boolean' && body.completed !== task.completed) {
      task.completed = body.completed
      task.completed_at = body.completed ? new Date(clock).toISOString() : null
    }
    if ('assignee' in body) task.assignee = userFor(body.assignee)
    if ('custom_fields' in body) applyCustomFields(task, body.custom_fields)
  }

  const optionName = (optionGid: string) => teamField?.enum_options.find((option) => option.gid === optionGid)?.name

  const render = (task: MockAsanaTask): Record<string, unknown> => {
    const assignee = task.assignee ? users.get(task.assignee) : undefined
    const section = sectionByGid(task.section)
    const customFields = teamField
      ? [{
          gid: teamField.gid,
          name: teamField.name,
          resource_subtype: teamField.resource_subtype,
          ...(teamField.resource_subtype === 'enum'
            ? { enum_value: task.customValues[teamField.gid]?.[0] ? { gid: at(task.customValues, teamField.gid)[0], name: optionName(at(at(task.customValues, teamField.gid), 0)) } : null }
            : { multi_enum_values: (task.customValues[teamField.gid] ?? []).map((option) => ({ gid: option, name: optionName(option) })) }),
        }]
      : []
    return {
      gid: task.gid,
      resource_type: 'task',
      name: task.name,
      notes: task.notes,
      completed: task.completed,
      completed_at: task.completed_at,
      due_on: task.due_on,
      created_at: task.created_at,
      modified_at: task.modified_at,
      permalink_url: `https://app.asana.com/0/${project.gid}/${task.gid}`,
      assignee: assignee ? { gid: assignee.gid, resource_type: 'user', email: assignee.email, name: assignee.name } : null,
      tags: task.tags.map((tagGid) => ({ gid: tagGid, name: tags.get(tagGid)?.name ?? '' })),
      memberships: [{ project: { gid: project.gid, name: project.name }, section: section ? { gid: section.gid, name: section.name } : null }],
      external: task.external,
      custom_fields: customFields,
    }
  }

  const createTask = (body: Record<string, unknown>): MockAsanaTask => {
    const at = tick()
    const task: MockAsanaTask = {
      gid: gid(),
      name: '',
      notes: '',
      completed: false,
      completed_at: null,
      due_on: null,
      assignee: null,
      tags: [],
      section: sections[0]?.gid ?? '',
      created_at: at,
      modified_at: at,
      external: null,
      customValues: {},
    }
    applyWritable(task, body)
    if (Array.isArray(body.memberships)) {
      for (const membership of body.memberships as Array<{ project?: unknown; section?: unknown }>) {
        if (typeof membership.section === 'string') {
          if (!sectionByGid(membership.section)) throw new AsanaInputError('memberships: Unknown section')
          task.section = membership.section
        }
      }
    }
    if (Array.isArray(body.tags)) {
      for (const tagGid of body.tags) {
        if (typeof tagGid !== 'string' || !tags.has(tagGid)) throw new AsanaInputError('tags: Not a recognized ID')
        if (!task.tags.includes(tagGid)) task.tags.push(tagGid)
      }
    }
    if (body.external !== undefined) {
      if (refuseExternal) throw new AsanaInputError('external: This field is only available to OAuth applications.')
      const external = body.external as { gid?: unknown; data?: unknown }
      if (typeof external?.gid === 'string') {
        if ([...tasks.values()].some((candidate) => candidate.external?.gid === external.gid)) throw new AsanaInputError('external.gid: Duplicate external gid')
        task.external = { gid: external.gid, data: typeof external.data === 'string' ? external.data : '' }
      }
    }
    tasks.set(task.gid, task)
    return task
  }

  const seedTask = (input: MockAsanaSeed): MockAsanaTask => {
    const task = createTask({ name: input.name })
    editFields(task, input)
    task.modified_at = task.created_at
    return { ...task }
  }

  const editFields = (task: MockAsanaTask, patch: Partial<MockAsanaSeed>) => {
    const { section, teams: teamNames, tagNames, ...rest } = patch
    Object.assign(task, rest)
    if (tagNames !== undefined) {
      task.tags = tagNames.map((name) => {
        const existing = [...tags.values()].find((tag) => tag.name.toLowerCase() === name.toLowerCase())
        if (existing) return existing.gid
        const tag = { gid: gid(), name }
        tags.set(tag.gid, tag)
        return tag.gid
      })
    }
    if (rest.completed !== undefined && patch.completed_at === undefined) task.completed_at = rest.completed ? new Date(clock).toISOString() : null
    if (section !== undefined) {
      const found = sections.find((candidate) => candidate.name === section)
      if (!found) throw new Error(`No mock section ${section}`)
      task.section = found.gid
    }
    if (teamNames !== undefined) {
      if (!teamField) throw new Error('The mock project has no team field')
      task.customValues[teamField.gid] = teamNames.map((name) => {
        const option = teamField.enum_options.find((candidate) => candidate.name === name)
        if (!option) throw new Error(`No team option ${name}`)
        return option.gid
      })
    }
  }

  const readBody = (request: IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        const parsed = text ? JSON.parse(text) as { data?: unknown } : {}
        const data = parsed && typeof parsed === 'object' ? parsed.data : undefined
        resolve(data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {})
      } catch {
        resolve({})
      }
    })
  })

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'https://mock.invalid')
    const method = request.method ?? 'GET'
    const body = method === 'POST' || method === 'PUT' ? await readBody(request) : undefined
    const send = (status: number, payload?: unknown, headers: Record<string, string> = {}) => {
      log.push({ method, path: url.pathname + url.search, status, ...(body !== undefined ? { body } : {}) })
      response.writeHead(status, { 'content-type': 'application/json; charset=UTF-8', ...headers })
      response.end(payload === undefined ? '' : JSON.stringify(payload))
    }
    const fail = (status: number, message: string) => send(status, { errors: [{ message }] })
    if (request.headers.authorization !== `Bearer ${token}`) return fail(401, 'Not Authorized')
    if (rateLimited > 0) {
      rateLimited -= 1
      return send(429, { errors: [{ message: 'You have made too many requests recently. Please, be chill.' }] }, { 'retry-after': String(retryAfterSeconds) })
    }
    if (failures > 0) {
      failures -= 1
      return fail(failureStatus, 'Server Error')
    }
    const prefix = '/api/1.0/'
    if (!url.pathname.startsWith(prefix)) return fail(404, 'Unknown object')
    const parts = url.pathname.slice(prefix.length).split('/').filter(Boolean)

    const page = <T>(all: T[]) => {
      const limitText = url.searchParams.get('limit')
      const limit = limitText === null ? pageSize : Number(limitText)
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail(400, 'limit: Must be between 1 and 100')
      const offsetText = url.searchParams.get('offset')
      const start = offsetText ? Number(/^off_(\d+)$/u.exec(offsetText)?.[1] ?? Number.NaN) : 0
      if (!Number.isInteger(start)) return fail(400, 'offset: Your pagination token is invalid.')
      const size = Math.min(limit, pageSize)
      const data = all.slice(start, start + size)
      let nextPage: { offset: string; path: string; uri: string } | null = null
      if (start + size < all.length) {
        const offset = `off_${start + size}`
        const params = new URLSearchParams(url.searchParams)
        params.set('offset', offset)
        const path = `${url.pathname.slice(prefix.length - 1)}?${params.toString()}`
        nextPage = { offset, path, uri: `https://app.asana.com/api/1.0${path}` }
      }
      return send(200, { data, next_page: nextPage })
    }

    try {
      if (parts[0] === 'projects' && parts[1]) {
        if (parts[1] !== project.gid) return fail(404, 'project: Unknown object')
        if (parts.length === 2 && method === 'GET') {
          return send(200, { data: { gid: project.gid, resource_type: 'project', name: project.name, workspace: { gid: workspace.gid, name: workspace.name }, team: projectTeam ? { gid: projectTeam.gid, name: projectTeam.name } : null } })
        }
        if (parts[2] === 'sections' && method === 'GET') return page(sections.map((section) => ({ gid: section.gid, resource_type: 'section', name: section.name })))
        if (parts[2] === 'custom_field_settings' && method === 'GET') {
          return page(teamField ? [{ gid: `${teamField.gid}-setting`, resource_type: 'custom_field_setting', custom_field: { gid: teamField.gid, name: teamField.name, resource_subtype: teamField.resource_subtype, enum_options: teamField.enum_options.map((option) => ({ ...option, enabled: true })) } }] : [])
        }
      }
      if (parts[0] === 'workspaces' && parts[1]) {
        if (parts[1] !== workspace.gid) return fail(404, 'workspace: Unknown object')
        if (parts[2] === 'teams' && method === 'GET') return page([...teams.values()].map((team) => ({ gid: team.gid, name: team.name, resource_type: 'team' })))
        if (parts[2] === 'tags' && method === 'GET') return page([...tags.values()].map((tag) => ({ gid: tag.gid, name: tag.name, resource_type: 'tag' })))
        if (parts[2] === 'tags' && method === 'POST') {
          if (typeof body?.name !== 'string' || !body.name.trim()) return fail(400, 'name: Missing input')
          const tag = { gid: gid(), name: body.name }
          tags.set(tag.gid, tag)
          return send(201, { data: { ...tag, resource_type: 'tag' } })
        }
      }
      if (parts[0] === 'sections' && parts[1] && parts[2] === 'addTask' && method === 'POST') {
        const section = sectionByGid(parts[1])
        if (!section) return fail(404, 'section: Unknown object')
        const task = typeof body?.task === 'string' ? tasks.get(body.task) : undefined
        if (!task) return fail(400, 'task: Not a recognized ID')
        if (task.section !== section.gid) {
          task.section = section.gid
          task.modified_at = tick()
        }
        return send(200, { data: {} })
      }
      if (parts[0] === 'tasks') {
        if (parts.length === 1 && method === 'GET') {
          if (url.searchParams.get('project') !== project.gid) return fail(400, 'project: Not a recognized ID')
          const since = url.searchParams.get('modified_since')
          const matching = [...tasks.values()]
            .filter((task) => !since || task.modified_at >= new Date(since).toISOString())
            .sort((a, b) => (a.gid < b.gid ? -1 : 1))
          return page(matching.map(render))
        }
        if (parts.length === 1 && method === 'POST') {
          if (!Array.isArray(body?.projects) || !body.projects.includes(project.gid)) return fail(400, 'projects: Missing input')
          if (typeof body.name !== 'string') return fail(400, 'name: Missing input')
          return send(201, { data: render(createTask(body)) })
        }
        const task = parts[1] ? tasks.get(parts[1]) : undefined
        if (!task) return fail(404, 'task: Unknown object')
        if (parts.length === 2 && method === 'GET') return send(200, { data: render(task) })
        if (parts.length === 2 && method === 'PUT') {
          for (const readOnly of ['tags', 'projects', 'memberships', 'external']) {
            if (body && readOnly in body) return fail(400, `${readOnly}: Cannot write this property`)
          }
          applyWritable(task, body ?? {})
          task.modified_at = tick()
          return send(200, { data: render(task) })
        }
        if (parts.length === 2 && method === 'DELETE') {
          tasks.delete(task.gid)
          return send(200, { data: {} })
        }
        if ((parts[2] === 'addTag' || parts[2] === 'removeTag') && method === 'POST') {
          const tagGid = typeof body?.tag === 'string' ? body.tag : ''
          if (!tags.has(tagGid)) return fail(400, 'tag: Not a recognized ID')
          const had = task.tags.includes(tagGid)
          if (parts[2] === 'addTag' && !had) task.tags.push(tagGid)
          if (parts[2] === 'removeTag' && had) task.tags = task.tags.filter((candidate) => candidate !== tagGid)
          if ((parts[2] === 'addTag') !== had) task.modified_at = tick()
          return send(200, { data: {} })
        }
      }
    } catch (error) {
      if (error instanceof AsanaInputError) return fail(400, error.message)
      throw error
    }
    return fail(404, 'Unknown object')
  }

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      response.writeHead(500)
      response.end()
    })
  })
  const url = await listenOnLoopback(server, options.port)
  const copy = (task: MockAsanaTask): MockAsanaTask => ({ ...task, tags: [...task.tags], customValues: structuredClone(task.customValues) })

  return {
    url,
    token,
    workspaceGid: workspace.gid,
    projectGid: project.gid,
    teamFieldGid: teamField?.gid ?? null,
    sectionGid: (name) => {
      const section = sections.find((candidate) => candidate.name === name)
      if (!section) throw new Error(`No mock section ${name}`)
      return section.gid
    },
    tagGid: (name) => [...tags.values()].find((tag) => tag.name.toLowerCase() === name.toLowerCase())?.gid,
    tasks: () => [...tasks.values()].map(copy),
    task: (taskGid) => {
      const task = tasks.get(taskGid)
      return task ? copy(task) : undefined
    },
    renderedTask: (taskGid) => {
      const task = tasks.get(taskGid)
      return task ? render(task) : undefined
    },
    seedTask,
    editTask: (taskGid, patch) => {
      const task = tasks.get(taskGid)
      if (!task) throw new Error(`No mock task ${taskGid}`)
      editFields(task, patch)
      task.modified_at = tick()
      return copy(task)
    },
    deleteTask: (taskGid) => { tasks.delete(taskGid) },
    addUser: (user) => { users.set(user.gid, user) },
    addTeam: (team) => { teams.set(team.gid, team) },
    rateLimitNext: (count, seconds) => {
      rateLimited = count
      retryAfterSeconds = seconds
    },
    failNext: (count, status) => {
      failures = count
      failureStatus = status
    },
    rejectExternal: (reject) => { refuseExternal = reject },
    setPageSize: (size) => { pageSize = size },
    requestLog: () => [...log],
    clearRequestLog: () => { log.length = 0 },
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}
