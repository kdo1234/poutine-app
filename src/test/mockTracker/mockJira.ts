/**
 * Jira routes of the in-repo mock tracker (PHASES-1-9-PLAN.md J2) — the
 * Jira connector is never pointed at a real Jira in tests. One flavour per
 * server:
 *
 * - `cloud`: REST v3 (plus v2 serverInfo), `Authorization: Basic
 *   base64(email:token)`, ADF descriptions, users known by `accountId` only
 *   (an email is shown only when the user made it visible), POST
 *   /rest/api/3/search/jql with `nextPageToken` paging, an Atlassian Teams
 *   field.
 * - `datacenter`: REST v2 only, `Authorization: Bearer <PAT>`, wiki-markup
 *   descriptions, users by `name` with visible emails, POST
 *   /rest/api/2/search with `startAt` paging, a group-picker field.
 *
 * Both: serverInfo, project, field list, issue create/get/edit, workflow
 * transitions (status can only change through a transition), entity
 * properties (the Poutine create marker), user search, a small JQL subset
 * (project, labels, status, `updated` / `created >= "yyyy/MM/dd HH:mm"` in UTC, AND,
 * parentheses, ORDER BY ignored). Hard deletes happen only through the test
 * control, like a Jira user deleting an issue.
 *
 * Self-contained (node: imports only) like mockTrackerServer.ts.
 */
export type MockJiraFlavor = 'cloud' | 'datacenter'

type MockJiraUser = {
  /** Cloud accountId, or the Data Center user name. */
  id: string
  displayName: string
  email?: string
  /** Cloud: whether the user lets others see their email (default false). */
  emailVisible?: boolean
  /** Data Center: the user's stable key (default `JIRAUSER<n>`), kept across a rename. */
  key?: string
}

type MockJiraTeam = { id: string; name: string }

type MockJiraStatus = { id: string; name: string; category: 'new' | 'indeterminate' | 'done' }

type MockJiraIssue = {
  id: string
  key: string
  project: string
  summary: string
  /** ADF document (cloud) or wiki markup (datacenter), as last written. */
  description: unknown
  statusId: string
  assigneeId: string | null
  duedate: string | null
  priority: string
  labels: string[]
  /** Atlassian team id (cloud) or group name (datacenter). */
  team: string | null
  properties: Record<string, unknown>
  created: number
  updated: number
}

export type MockJiraOptions = {
  flavor?: MockJiraFlavor
  /** Cloud Basic-auth user name (the account email). */
  accountEmail?: string
  projects?: Array<{ key: string; name: string }>
  users?: MockJiraUser[]
  teams?: MockJiraTeam[]
  groups?: string[]
  /** Page size cap for searches (default 50). */
  pageSize?: number
  clockStart?: string
}

type MockJiraSeed = Partial<Omit<MockJiraIssue, 'id' | 'key' | 'created' | 'updated' | 'statusId'>> & { summary: string; status?: string }

export type MockJiraControl = {
  flavor: MockJiraFlavor
  accountEmail: string
  teamFieldId: string
  issues(): MockJiraIssue[]
  issue(idOrKey: string): MockJiraIssue | undefined
  /** Adds an issue as if a Jira user created it. */
  seedIssue(input: MockJiraSeed): MockJiraIssue
  /** Edits an issue as a Jira user (status by name; bumps `updated`). */
  editIssue(idOrKey: string, patch: Partial<Omit<MockJiraSeed, 'summary'>> & { summary?: string }): MockJiraIssue
  /** Hard-deletes an issue as a Jira admin would. */
  deleteIssue(idOrKey: string): void
  addUser(user: MockJiraUser): void
  users(): MockJiraUser[]
  /** Data Center: renames a user (a new user name, the same key; their issues follow). */
  renameUser(name: string, newName: string): void
  setPageSize(size: number): void
  /** Moves the `updated` clock forward (as if time passed). */
  advanceClock(ms: number): void
}

export type MockJiraResponse = { status: number; body?: unknown }

const mockJiraStatuses: readonly MockJiraStatus[] = [
  { id: '1', name: 'To Do', category: 'new' },
  { id: '3', name: 'In Progress', category: 'indeterminate' },
  { id: '4', name: 'In Review', category: 'indeterminate' },
  { id: '5', name: 'Done', category: 'done' },
]

/** status id → transitions available from it (a real, restrictive workflow:
 *  To Do cannot go straight to Done). */
const workflow: Record<string, Array<{ id: string; name: string; to: string }>> = {
  1: [{ id: '11', name: 'Start progress', to: '3' }],
  3: [{ id: '21', name: 'Stop progress', to: '1' }, { id: '31', name: 'Request review', to: '4' }, { id: '41', name: 'Done', to: '5' }],
  4: [{ id: '51', name: 'Back to work', to: '3' }, { id: '61', name: 'Approve', to: '5' }],
  5: [{ id: '71', name: 'Reopen', to: '1' }],
}

const priorities = ['Highest', 'High', 'Medium', 'Low', 'Lowest']
const categoryNames = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' } as const
const categoryIds = { new: 2, indeterminate: 4, done: 3 } as const
const cloudTeamFieldId = 'customfield_10001'
const dataCenterGroupFieldId = 'customfield_10200'

function jiraTime(ms: number) {
  return new Date(ms).toISOString().replace('Z', '+0000')
}

function error(status: number, message: string): MockJiraResponse {
  return { status, body: { errorMessages: [message], errors: {} } }
}

type JqlFilter = (issue: MockJiraIssue) => boolean

function unquote(value: string) {
  const trimmed = value.trim()
  return /^".*"$/u.test(trimmed) || /^'.*'$/u.test(trimmed) ? trimmed.slice(1, -1) : trimmed
}

function parseJql(jql: string): JqlFilter | string {
  const where = jql.replace(/\s+ORDER\s+BY\s+[\s\S]*$/iu, '').replace(/[()]/gu, ' ').trim()
  if (!where) return () => true
  const filters: JqlFilter[] = []
  for (const clause of where.split(/\s+AND\s+/iu)) {
    const match = /^\s*(project|labels|status|updated|created)\s*(=|>=)\s*(.+?)\s*$/iu.exec(clause)
    if (!match) return `Error in the JQL Query: unsupported clause '${clause.trim()}'.`
    const field = (match[1] ?? '').toLowerCase()
    const operator = match[2]
    const value = unquote(match[3] ?? '')
    if (field === 'updated' || field === 'created') {
      if (operator !== '>=') return `Error in the JQL Query: ${field} needs >=.`
      const stamp = /^(\d{4})[/-](\d{2})[/-](\d{2})(?:\s+(\d{2}):(\d{2}))?$/u.exec(value)
      if (!stamp) return `Error in the JQL Query: invalid date '${value}'.`
      const at = Date.UTC(Number(stamp[1]), Number(stamp[2]) - 1, Number(stamp[3]), Number(stamp[4] ?? 0), Number(stamp[5] ?? 0))
      filters.push(field === 'updated' ? (issue) => issue.updated >= at : (issue) => issue.created >= at)
      continue
    }
    if (operator !== '=') return `Error in the JQL Query: ${field} needs =.`
    if (field === 'project') filters.push((issue) => issue.project.toLowerCase() === value.toLowerCase())
    else if (field === 'labels') filters.push((issue) => issue.labels.includes(value))
    else filters.push((issue) => (mockJiraStatuses.find((status) => status.id === issue.statusId)?.name ?? '').toLowerCase() === value.toLowerCase())
  }
  return (issue) => filters.every((filter) => filter(issue))
}

export function createMockJira(options: MockJiraOptions = {}, baseUrl: () => string = () => ''): {
  control: MockJiraControl
  authorized(header: string | undefined, token: string): boolean
  handle(method: string, url: URL, readBody: () => Promise<Record<string, unknown>>): Promise<MockJiraResponse>
} {
  const flavor = options.flavor ?? 'cloud'
  const accountEmail = options.accountEmail ?? 'mock@example.com'
  const api = flavor === 'cloud' ? '3' : '2'
  const projects = new Map((options.projects ?? [{ key: 'MOCK', name: 'Mock project' }]).map((project) => [project.key, project]))
  let nextUserKey = 10000
  const withKey = (user: MockJiraUser): MockJiraUser => ({ ...user, key: user.key ?? `JIRAUSER${nextUserKey++}` })
  const users = new Map((options.users ?? []).map((user) => [user.id, withKey(user)]))
  const teams = new Map((options.teams ?? []).map((team) => [team.id, team]))
  const groups = new Set(options.groups ?? [])
  const issues = new Map<string, MockJiraIssue>()
  let pageSize = options.pageSize ?? 50
  let nextId = 10000
  let clock = Date.parse(options.clockStart ?? '2026-01-01T00:00:00.000Z')
  const keyCounters = new Map<string, number>()
  const teamFieldId = flavor === 'cloud' ? cloudTeamFieldId : dataCenterGroupFieldId

  const tick = () => {
    clock += 60_000
    return clock
  }
  const find = (idOrKey: string) => issues.get(idOrKey) ?? [...issues.values()].find((issue) => issue.key === idOrKey)
  const statusById = (id: string) => mockJiraStatuses.find((status) => status.id === id) ?? mockJiraStatuses[0] as MockJiraStatus
  const statusByName = (name: string) => mockJiraStatuses.find((status) => status.name.toLowerCase() === name.toLowerCase())

  const userJson = (user: MockJiraUser) => (flavor === 'cloud'
    ? {
        self: `${baseUrl()}/rest/api/3/user?accountId=${encodeURIComponent(user.id)}`,
        accountId: user.id,
        accountType: 'atlassian',
        displayName: user.displayName,
        active: true,
        ...(user.email && user.emailVisible ? { emailAddress: user.email } : {}),
      }
    : {
        self: `${baseUrl()}/rest/api/2/user?username=${encodeURIComponent(user.id)}`,
        name: user.id,
        key: user.key ?? '',
        displayName: user.displayName,
        active: true,
        ...(user.email ? { emailAddress: user.email } : {}),
      })

  const statusJson = (id: string) => {
    const status = statusById(id)
    return {
      self: `${baseUrl()}/rest/api/${api}/status/${status.id}`,
      id: status.id,
      name: status.name,
      statusCategory: { id: categoryIds[status.category], key: status.category, name: categoryNames[status.category] },
    }
  }

  const teamJson = (team: string | null) => {
    if (!team) return null
    if (flavor === 'datacenter') return { name: team, self: `${baseUrl()}/rest/api/2/group?groupname=${encodeURIComponent(team)}` }
    const known = teams.get(team)
    return known ? { id: known.id, name: known.name, title: known.name, isVisible: true, isVerified: false, isShared: true } : null
  }

  const issueJson = (issue: MockJiraIssue, properties: readonly string[]) => {
    const assignee = issue.assigneeId ? users.get(issue.assigneeId) : undefined
    const requested = Object.fromEntries(properties.filter((key) => key in issue.properties).map((key) => [key, issue.properties[key]]))
    return {
      expand: 'renderedFields,names,schema,operations,editmeta,changelog,versionedRepresentations',
      id: issue.id,
      self: `${baseUrl()}/rest/api/${api}/issue/${issue.id}`,
      key: issue.key,
      fields: {
        summary: issue.summary,
        description: issue.description ?? null,
        status: statusJson(issue.statusId),
        assignee: assignee ? userJson(assignee) : null,
        duedate: issue.duedate,
        priority: { self: `${baseUrl()}/rest/api/${api}/priority/${priorities.indexOf(issue.priority) + 1}`, id: String(priorities.indexOf(issue.priority) + 1), name: issue.priority },
        labels: [...issue.labels],
        issuetype: { id: '10001', name: 'Task', subtask: false },
        project: { id: '10000', key: issue.project, name: projects.get(issue.project)?.name ?? issue.project },
        created: jiraTime(issue.created),
        updated: jiraTime(issue.updated),
        [teamFieldId]: teamJson(issue.team),
      },
      ...(properties.length > 0 ? { properties: requested } : {}),
    }
  }

  const nextKey = (project: string) => {
    const next = (keyCounters.get(project) ?? 0) + 1
    keyCounters.set(project, next)
    return `${project}-${next}`
  }

  /** Applies edit `fields` (and `update.labels`); returns an error message or null. */
  const applyFields = (issue: MockJiraIssue, fields: Record<string, unknown>, update: Record<string, unknown> = {}): string | null => {
    if ('status' in fields) return "Field 'status' cannot be set. It is not on the appropriate screen, or unknown."
    if ('summary' in fields) {
      if (typeof fields.summary !== 'string' || !fields.summary.trim()) return 'You must specify a summary of the issue.'
      issue.summary = fields.summary
    }
    if ('description' in fields) {
      const value = fields.description
      if (flavor === 'cloud' && value !== null && (typeof value !== 'object' || (value as { type?: unknown }).type !== 'doc')) return 'Operation value must be an Atlassian Document.'
      if (flavor === 'datacenter' && value !== null && typeof value !== 'string') return 'Operation value must be a string.'
      issue.description = value
    }
    if ('assignee' in fields) {
      const value = fields.assignee as { accountId?: unknown; name?: unknown } | null
      if (value === null) issue.assigneeId = null
      else {
        const id = flavor === 'cloud' ? value?.accountId : value?.name
        if (typeof id !== 'string' || !users.has(id)) return `User '${String(id)}' does not exist.`
        issue.assigneeId = id
      }
    }
    if ('duedate' in fields) {
      const value = fields.duedate
      if (value !== null && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value))) return 'Error parsing date string.'
      issue.duedate = value as string | null
    }
    if ('priority' in fields) {
      const value = fields.priority as { name?: unknown; id?: unknown } | null
      const name = typeof value?.name === 'string' ? value.name : typeof value?.id === 'string' ? priorities[Number(value.id) - 1] : undefined
      if (!name || !priorities.includes(name)) return 'The priority selected is invalid.'
      issue.priority = name
    }
    if ('labels' in fields) {
      if (!Array.isArray(fields.labels) || fields.labels.some((label) => typeof label !== 'string' || /\s/u.test(label))) return 'Labels cannot contain spaces.'
      issue.labels = [...fields.labels as string[]]
    }
    if (teamFieldId in fields) {
      const value = fields[teamFieldId]
      if (value === null) issue.team = null
      else if (flavor === 'cloud') {
        const id = typeof value === 'string' ? value : (value as { id?: unknown } | null)?.id
        if (typeof id !== 'string' || !teams.has(id)) return `Team '${String(id)}' does not exist.`
        issue.team = id
      } else {
        const name = (value as { name?: unknown } | null)?.name
        if (typeof name !== 'string' || !groups.has(name)) return `Group '${String(name)}' does not exist.`
        issue.team = name
      }
    }
    const labelOps = update.labels
    if (Array.isArray(labelOps)) {
      for (const op of labelOps as Array<{ add?: unknown; remove?: unknown; set?: unknown }>) {
        if (typeof op.add === 'string' && !issue.labels.includes(op.add)) issue.labels.push(op.add)
        if (typeof op.remove === 'string') issue.labels = issue.labels.filter((label) => label !== op.remove)
      }
    }
    return null
  }

  const createIssue = (project: string, fields: Record<string, unknown>, properties: unknown): MockJiraIssue | string => {
    const at = tick()
    const issue: MockJiraIssue = {
      id: String(nextId++),
      key: nextKey(project),
      project,
      summary: '',
      description: null,
      statusId: '1',
      assigneeId: null,
      duedate: null,
      priority: 'Medium',
      labels: [],
      team: null,
      properties: {},
      created: at,
      updated: at,
    }
    const { project: _project, issuetype: _issuetype, ...rest } = fields
    if (typeof rest.summary !== 'string' || !rest.summary.trim()) return 'You must specify a summary of the issue.'
    const failed = applyFields(issue, rest)
    if (failed) return failed
    if (Array.isArray(properties)) {
      for (const property of properties as Array<{ key?: unknown; value?: unknown }>) {
        if (typeof property.key === 'string') issue.properties[property.key] = property.value
      }
    }
    issues.set(issue.id, issue)
    return issue
  }

  const search = (body: Record<string, unknown>): MockJiraResponse => {
    const jql = typeof body.jql === 'string' ? body.jql : ''
    const filter = parseJql(jql)
    if (typeof filter === 'string') return error(400, filter)
    const properties = Array.isArray(body.properties) ? body.properties.filter((key): key is string => typeof key === 'string') : []
    const limit = Math.max(1, Math.min(Number(body.maxResults ?? pageSize) || pageSize, pageSize))
    const matching = [...issues.values()].filter(filter).sort((a, b) => Number(a.id) - Number(b.id))
    if (flavor === 'cloud') {
      const token = typeof body.nextPageToken === 'string' ? body.nextPageToken : ''
      const offset = token ? Number(Buffer.from(token, 'base64url').toString('utf8').replace(/^offset:/u, '')) || 0 : 0
      const page = matching.slice(offset, offset + limit)
      const next = offset + limit < matching.length ? Buffer.from(`offset:${offset + limit}`).toString('base64url') : undefined
      return { status: 200, body: { issues: page.map((issue) => issueJson(issue, properties)), ...(next ? { nextPageToken: next } : {}), isLast: !next } }
    }
    const startAt = Math.max(0, Number(body.startAt ?? 0) || 0)
    const page = matching.slice(startAt, startAt + limit)
    return { status: 200, body: { expand: 'schema,names', startAt, maxResults: limit, total: matching.length, issues: page.map((issue) => issueJson(issue, properties)) } }
  }

  const transitionsFor = (issue: MockJiraIssue) => (workflow[issue.statusId] ?? []).map((transition) => ({
    id: transition.id,
    name: transition.name,
    to: statusJson(transition.to),
    hasScreen: false,
    isGlobal: false,
    isInitial: false,
    isAvailable: true,
    isConditional: false,
  }))

  const handle = async (method: string, url: URL, readBody: () => Promise<Record<string, unknown>>): Promise<MockJiraResponse> => {
    const parts = url.pathname.split('/').filter(Boolean)
    // /rest/api/<version>/...
    if (parts[0] !== 'rest' || parts[1] !== 'api') return error(404, 'Not found.')
    const version = parts[2]
    const rest = parts.slice(3)
    if (version !== '2' && version !== '3') return error(404, 'Not found.')
    if (version === '3' && flavor === 'datacenter') return error(404, 'Not found.')
    if (rest[0] === 'serverInfo' && method === 'GET') {
      return {
        status: 200,
        body: flavor === 'cloud'
          ? { baseUrl: baseUrl(), version: '1001.0.0-SNAPSHOT', versionNumbers: [1001, 0, 0], deploymentType: 'Cloud', buildNumber: 100289, serverTitle: 'Jira', defaultLocale: { locale: 'en_US' } }
          : { baseUrl: baseUrl(), version: '9.12.4', versionNumbers: [9, 12, 4], deploymentType: 'Server', buildNumber: 9120004, serverTitle: 'Jira' },
      }
    }
    if (flavor === 'cloud' && version === '2' && rest[0] !== 'serverInfo') return error(404, 'The mock Jira Cloud serves REST v3 only (plus v2 serverInfo).')
    if (rest[0] === 'project' && rest[1] && method === 'GET') {
      const project = projects.get(decodeURIComponent(rest[1]))
      return project ? { status: 200, body: { id: '10000', key: project.key, name: project.name, projectTypeKey: 'software', self: `${baseUrl()}/rest/api/${api}/project/10000` } } : error(404, 'No project could be found with key.')
    }
    if (rest[0] === 'field' && method === 'GET') {
      return {
        status: 200,
        body: [
          { id: 'summary', key: 'summary', name: 'Summary', custom: false, schema: { type: 'string', system: 'summary' } },
          { id: 'duedate', key: 'duedate', name: 'Due date', custom: false, schema: { type: 'date', system: 'duedate' } },
          flavor === 'cloud'
            ? { id: cloudTeamFieldId, key: cloudTeamFieldId, name: 'Team', custom: true, schema: { type: 'team', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team', customId: 10001 } }
            : { id: dataCenterGroupFieldId, key: dataCenterGroupFieldId, name: 'Owning group', custom: true, schema: { type: 'group', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:grouppicker', customId: 10200 } },
        ],
      }
    }
    if (flavor === 'cloud' && rest[0] === 'search' && rest[1] === 'jql' && method === 'POST') return search(await readBody())
    if (flavor === 'datacenter' && rest[0] === 'search' && rest.length === 1 && method === 'POST') return search(await readBody())
    if (flavor === 'datacenter' && rest[0] === 'user' && rest.length === 1 && method === 'GET') {
      const key = url.searchParams.get('key')
      const name = url.searchParams.get('username')
      const user = [...users.values()].find((candidate) => (key !== null && candidate.key === key) || (name !== null && candidate.id === name))
      return user ? { status: 200, body: userJson(user) } : error(404, `The user named '${key ?? name ?? ''}' does not exist`)
    }
    if (rest[0] === 'user' && rest[1] === 'search' && method === 'GET') {
      const query = (flavor === 'cloud' ? url.searchParams.get('query') : url.searchParams.get('username'))?.trim().toLowerCase() ?? ''
      if (!query) return error(400, 'A query parameter is required.')
      // Exact email matches work even when the email is hidden (Cloud).
      const found = [...users.values()].filter((user) => user.email?.toLowerCase() === query || user.displayName.toLowerCase().startsWith(query) || (flavor === 'datacenter' && user.id.toLowerCase() === query))
      return { status: 200, body: found.map(userJson) }
    }
    if (rest[0] === 'issue' && rest.length === 1 && method === 'POST') {
      const body = await readBody()
      const fields = (body.fields ?? {}) as Record<string, unknown>
      const project = (fields.project as { key?: unknown } | undefined)?.key
      if (typeof project !== 'string' || !projects.has(project)) return { status: 400, body: { errorMessages: [], errors: { project: 'valid project is required' } } }
      const created = createIssue(project, fields, body.properties)
      if (typeof created === 'string') return { status: 400, body: { errorMessages: [created], errors: {} } }
      return { status: 201, body: { id: created.id, key: created.key, self: `${baseUrl()}/rest/api/${api}/issue/${created.id}` } }
    }
    if (rest[0] === 'issue' && rest[1]) {
      const issue = find(decodeURIComponent(rest[1]))
      if (!issue) return error(404, 'Issue does not exist or you do not have permission to see it.')
      if (rest.length === 2 && method === 'GET') {
        const properties = (url.searchParams.get('properties') ?? '').split(',').map((key) => key.trim()).filter(Boolean)
        return { status: 200, body: issueJson(issue, properties) }
      }
      if (rest.length === 2 && method === 'PUT') {
        const body = await readBody()
        const failed = applyFields(issue, (body.fields ?? {}) as Record<string, unknown>, (body.update ?? {}) as Record<string, unknown>)
        if (failed) return { status: 400, body: { errorMessages: [failed], errors: {} } }
        issue.updated = tick()
        return { status: 204 }
      }
      if (rest[2] === 'transitions' && method === 'GET') return { status: 200, body: { expand: 'transitions', transitions: transitionsFor(issue) } }
      if (rest[2] === 'transitions' && method === 'POST') {
        const body = await readBody()
        const id = (body.transition as { id?: unknown } | undefined)?.id
        const transition = (workflow[issue.statusId] ?? []).find((candidate) => candidate.id === id)
        if (!transition) return error(400, `Transition id '${String(id)}' is not valid for this issue.`)
        issue.statusId = transition.to
        issue.updated = tick()
        return { status: 204 }
      }
      if (rest[2] === 'properties' && rest[3]) {
        const key = decodeURIComponent(rest[3])
        if (method === 'GET') return key in issue.properties ? { status: 200, body: { key, value: issue.properties[key] } } : error(404, 'The property was not found.')
        if (method === 'PUT') {
          issue.properties[key] = await readBody()
          return { status: 200 }
        }
      }
    }
    return error(404, 'Not found.')
  }

  const control: MockJiraControl = {
    flavor,
    accountEmail,
    teamFieldId,
    issues: () => [...issues.values()].map((issue) => structuredClone(issue)),
    issue: (idOrKey) => {
      const issue = find(idOrKey)
      return issue ? structuredClone(issue) : undefined
    },
    seedIssue: (input) => {
      const { status, ...fields } = input
      const project = input.project ?? [...projects.keys()][0] ?? 'MOCK'
      const created = createIssue(project, { summary: input.summary }, [])
      if (typeof created === 'string') throw new Error(created)
      Object.assign(created, fields, { project })
      if (status) created.statusId = statusByName(status)?.id ?? created.statusId
      return structuredClone(created)
    },
    editIssue: (idOrKey, patch) => {
      const issue = find(idOrKey)
      if (!issue) throw new Error(`No mock Jira issue ${idOrKey}`)
      const { status, ...fields } = patch
      Object.assign(issue, fields)
      if (status) issue.statusId = statusByName(status)?.id ?? issue.statusId
      issue.updated = tick()
      return structuredClone(issue)
    },
    deleteIssue: (idOrKey) => {
      const issue = find(idOrKey)
      if (issue) issues.delete(issue.id)
    },
    addUser: (user) => { users.set(user.id, withKey(user)) },
    renameUser: (name, newName) => {
      const user = users.get(name)
      if (!user) throw new Error(`No mock Jira user ${name}`)
      users.delete(name)
      users.set(newName, { ...user, id: newName })
      for (const issue of issues.values()) if (issue.assigneeId === name) issue.assigneeId = newName
    },
    users: () => [...users.values()].map((user) => ({ ...user })),
    setPageSize: (size) => { pageSize = size },
    advanceClock: (ms) => { clock += ms },
  }

  return {
    control,
    authorized(header, token) {
      if (flavor === 'datacenter') return header === `Bearer ${token}`
      return header === `Basic ${Buffer.from(`${accountEmail}:${token}`).toString('base64')}`
    },
    handle,
  }
}
