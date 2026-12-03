import { HttpError, isHttpError } from '../../domain/httpClient'
import { normalizeEmail } from '../../domain/personEmail'
import type { TaskStatus } from '../../domain/types'
import { trackerReadStatus, trackerSkippedLabel, trackerWriteStatus } from '../../domain/trackerMirror/mirrorTypes'
import type {
  ListItemsPage,
  ListItemsRequest,
  MirrorAssignee,
  MirrorLink,
  RemoteFieldValues,
  RemoteItem,
  TrackerConnector,
  TrackerConnectorCapabilities,
  TrackerProjectPerson,
} from '../../domain/trackerMirror/mirrorTypes'
import { createTrackerHttpClient, type TrackerHttpClientOptions, type TrackerJsonRequest, type TrackerTransport } from './trackerHttp'
import { compareCodePoints } from '../../domain/compareCodePoints'
import { compareText } from '../../domain/appLocale'

/**
 * GitLab connector (docs/tracker-mirror.md "GitLab"): GitLab REST API v4
 * (`/api/v4`) of a self-managed GitLab (CE or EE, 15.0 or later) or
 * gitlab.com, over the tracker relay with a personal access token (`api`
 * scope; sent as a bearer token by the Electron main process). The token's
 * user needs no admin rights — at least the Reporter role in the project.
 *
 * - title ↔ title, description ↔ description (Markdown; carried, not merged
 *   yet), due_date ↔ due date, labels ↔ labels (minus the labels the mirror
 *   manages: status labels, the urgent label, `poutine-archived`, `poutine-skipped`).
 * - status: GitLab issues are only opened/closed. closed ↔ done; an open
 *   issue's status comes from labels through the link's `statusMap` (label →
 *   new/open/done; the key `opened` names the status of an open issue with no
 *   status label, default new). With no status map, `status::in-progress` =
 *   open. Writing a status adds that status's first label and removes the
 *   other status labels, and closes/reopens. Paid-tier "work item status" is
 *   not used.
 * - urgent ↔ the label `options.urgentLabel` (default `priority::high`).
 * - assignees ↔ `assignee_ids`. People are GitLab user ids, never names:
 *   the token's own user carries its email (`GET /user` shows it to itself),
 *   others their public email when they set one (`GET /users/:id`); everyone
 *   else is mapped to a Poutine person by hand (`capabilities.unknownAccounts:
 *   'mapping'`, Settings → Tracker mirror → People, from `listPeople`). A
 *   Poutine person is pushed by their stored GitLab id, else by email (the
 *   token user's, or an exact public email); nobody → the other fields are
 *   saved and the item reports it. One assignee unless the link says the
 *   server allows several (`options.multipleAssignees`, Premium/Ultimate).
 * - archived ↔ label `poutine-archived` + closed; unarchive removes the label
 *   and reopens. Never a delete.
 * - create marker: a hidden HTML comment `<!-- poutine:<task id> -->` at the
 *   end of the description (GitLab has no hidden per-issue properties), so a
 *   restarted run adopts the issue instead of creating it twice.
 * - teams: not mirrored (GitLab groups are not issue assignees).
 *
 * Listing: `GET /projects/:id/issues?scope=all&state=all` (closed included),
 * offset pages of 100 (`x-next-page` is the cursor), full listings in creation
 * order, incremental ones by `updated_after` in update order; the link's
 * optional filter (`options.filterLabels`, `filterMilestone`, `filterSearch`)
 * narrows the scope. An item's id is `<project id>:<iid>` (iids are per
 * project, and every API call needs the project and the iid).
 */
const api = '/api/v4'
export const gitlabArchivedLabel = 'poutine-archived'
export const gitlabDefaultUrgentLabel = 'priority::high'
export const gitlabDefaultStatusMap: Readonly<Record<string, TaskStatus>> = { 'status::in-progress': 'open' }
/** The status-map key naming the status of an open issue without a status label. */
export const gitlabOpenedStatusKey = 'opened'
export const gitlabMinimumVersion = '15.0'
const defaultPageSize = 100
/** A create's lookup starts this long before the attempt (the device's and GitLab's clocks differ). */
const createLookupMarginMs = 24 * 3_600_000
const markerPattern = /(?<!\n)\n*<!--\s*poutine:(task_[A-Za-z0-9_-]+)\s*-->\s*$/u
// Ranks status labels; no label maps to skipped (a skipped issue is closed and labelled).
const statusRank: Record<TaskStatus, number> = { new: 0, open: 1, done: 2, skipped: 2 }

type GitLabUser = { id: number; username?: string; name?: string; email?: string | null; public_email?: string | null; state?: string }
type GitLabIssue = {
  id: number
  iid: number
  project_id: number
  title?: string
  description?: string | null
  state?: 'opened' | 'closed'
  updated_at: string
  labels?: string[]
  assignees?: GitLabUser[] | null
  due_date?: string | null
  web_url?: string
}
type GitLabProject = {
  id: number
  name?: string
  path_with_namespace?: string
  permissions?: { project_access?: { access_level?: number } | null; group_access?: { access_level?: number } | null } | null
}

const lower = (value: string | null | undefined) => (value ?? '').trim().toLowerCase()

function stringOption(link: MirrorLink, key: string): string | undefined {
  const value = link.options?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function gitlabUrgentLabel(link: Pick<MirrorLink, 'options'>): string {
  const value = link.options?.urgentLabel
  return typeof value === 'string' && value.trim() ? value.trim() : gitlabDefaultUrgentLabel
}

export function gitlabMultipleAssignees(link: Pick<MirrorLink, 'options'>): boolean {
  return link.options?.multipleAssignees === true
}

/** The link's status map, or the default one when it has none. */
function statusMapOf(link: Pick<MirrorLink, 'statusMap'>): Record<string, TaskStatus> {
  return link.statusMap && Object.keys(link.statusMap).length > 0 ? link.statusMap : { ...gitlabDefaultStatusMap }
}

/** Status labels in map order (the `opened` / `closed` keys are not labels). */
export function gitlabStatusLabels(link: Pick<MirrorLink, 'statusMap'>): Array<{ label: string; status: TaskStatus }> {
  return Object.entries(statusMapOf(link))
    .filter(([name]) => lower(name) !== gitlabOpenedStatusKey && lower(name) !== 'closed')
    .map(([label, status]) => ({ label, status }))
}

function openedDefault(link: Pick<MirrorLink, 'statusMap'>): TaskStatus {
  return Object.entries(statusMapOf(link)).find(([name]) => lower(name) === gitlabOpenedStatusKey)?.[1] ?? 'new'
}

/** Labels the connector manages (never mirrored as plain labels). */
function managedLabels(link: Pick<MirrorLink, 'statusMap' | 'options'>): Set<string> {
  return new Set([gitlabArchivedLabel, trackerSkippedLabel, lower(gitlabUrgentLabel(link)), ...gitlabStatusLabels(link).map(({ label }) => lower(label))])
}

/** An issue's Poutine status: closed → done (skipped with the skipped label); else its most advanced status label, else the `opened` default. */
export function gitlabIssueStatus(link: Pick<MirrorLink, 'statusMap'>, issue: Pick<GitLabIssue, 'state' | 'labels'>): TaskStatus {
  if (issue.state === 'closed') return trackerReadStatus('done', issue.labels ?? [])
  const labels = new Set((issue.labels ?? []).map(lower))
  let best: TaskStatus | null = null
  for (const { label, status } of gitlabStatusLabels(link)) {
    if (labels.has(lower(label)) && (best === null || statusRank[status] > statusRank[best])) best = status
  }
  return best ?? openedDefault(link)
}

/** Description without the Poutine marker, and the marker's task id. */
export function splitGitLabMarker(description: string | null | undefined): { text: string; taskId?: string } {
  const text = description ?? ''
  const match = markerPattern.exec(text)
  if (!match) return { text }
  return { text: text.slice(0, match.index).trimEnd(), taskId: match[1] }
}

export function withGitLabMarker(text: string, taskId: string | undefined): string {
  const body = text.trimEnd()
  if (!taskId) return body
  return body ? `${body}\n\n<!-- poutine:${taskId} -->` : `<!-- poutine:${taskId} -->`
}

export function gitlabExternalId(issue: Pick<GitLabIssue, 'project_id' | 'iid'>): string {
  return `${issue.project_id}:${issue.iid}`
}

function parseExternalId(externalId: string): { project: string; iid: string } {
  const index = externalId.lastIndexOf(':')
  const project = externalId.slice(0, index)
  const iid = externalId.slice(index + 1)
  if (index <= 0 || !/^\d+$/u.test(iid)) throw new HttpError('invalid', `Not a GitLab issue id: ${externalId}`)
  return { project, iid }
}

/** `15.11.2-ee` → [15, 11]; null when unreadable. */
export function gitlabVersionParts(version: string | undefined): [number, number] | null {
  const match = /^(\d+)\.(\d+)/u.exec(version ?? '')
  return match ? [Number(match[1]), Number(match[2])] : null
}

/** GitLab's answers to a refused token, in words a person can act on. */
export function gitlabAuthError(error: HttpError): HttpError {
  const text = error.message
  let message: string
  if (error.status === 403 && /insufficient_scope|higher privileges/iu.test(text)) {
    message = 'The GitLab token does not have the api scope. Create a personal access token with the api scope and save it under Settings → Tracker mirror.'
  } else if (error.status === 403) {
    message = `GitLab refused the request (403): your role in the project may not allow it (the mirror needs at least the Reporter role). ${text}`
  } else if (/expired/iu.test(text)) {
    message = 'The GitLab personal access token has expired. Create a new one (api scope) and save it under Settings → Tracker mirror.'
  } else if (/revoked/iu.test(text)) {
    message = 'The GitLab personal access token was revoked. Create a new one (api scope) and save it under Settings → Tracker mirror.'
  } else {
    message = 'GitLab refused the token (401). It may be mistyped, expired or revoked — or personal access tokens may be disabled on this GitLab (ask its administrator).'
  }
  return new HttpError('auth', message, { ...(error.status !== undefined ? { status: error.status } : {}) })
}

function translated(error: unknown): unknown {
  if (!isHttpError(error)) return error
  if (error.code === 'auth') return gitlabAuthError(error)
  if (error.code === 'rate-limited') {
    return new HttpError('rate-limited', `GitLab is rate limiting requests; retry in ${Math.ceil((error.retryAfterMs ?? 0) / 1000)} s.`, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
    })
  }
  return error
}

type IssueWrite = {
  body: Record<string, unknown>
  add: Set<string>
  remove: Set<string>
  /** People GitLab has no user for (emails / names), reported after saving. */
  unknown: string[]
  /** GitLab user id → the address this write assigned by. */
  pushedEmails: Map<number, string>
  assigneeIds?: number[]
  /** A status no label maps to (reported after saving). */
  unrepresentable?: TaskStatus
}

export function createGitLabConnector(transport: TrackerTransport, httpOptions?: TrackerHttpClientOptions, options: { pageSize?: number } = {}): TrackerConnector {
  const http = createTrackerHttpClient(transport, httpOptions)
  const pageSize = options.pageSize ?? defaultPageSize
  const call = async <T,>(request: TrackerJsonRequest): Promise<T> => {
    try {
      return await http.json<T>(request)
    } catch (error) {
      throw translated(error)
    }
  }
  const callWithHeaders = async <T,>(request: TrackerJsonRequest) => {
    try {
      return await http.jsonWithHeaders<T>(request)
    } catch (error) {
      throw translated(error)
    }
  }

  let self: Promise<GitLabUser> | null = null
  const publicEmails = new Map<number, Promise<string | null>>()
  const emailAccounts = new Map<string, Promise<number | null>>()

  const selfUser = () => (self ??= call<GitLabUser>({ method: 'GET', path: `${api}/user` }))
  const projectRef = (link: MirrorLink) => encodeURIComponent(link.external.projectKey.trim())
  const issuesPath = (link: MirrorLink) => `${api}/projects/${projectRef(link)}/issues`
  const issuePath = (externalId: string) => {
    const { project, iid } = parseExternalId(externalId)
    return `${api}/projects/${encodeURIComponent(project)}/issues/${iid}`
  }

  /** A user's public email (only what GitLab shows a non-admin), cached for the run. */
  const publicEmailOf = (id: number): Promise<string | null> => {
    const cached = publicEmails.get(id)
    if (cached) return cached
    const loaded = (async () => {
      let user
      try {
        user = await call<GitLabUser>({ method: 'GET', path: `${api}/users/${id}` })
      } catch (error: unknown) {
        if (isHttpError(error) && (error.code === 'not-found' || error.code === 'http')) return null
        throw error
      }
      return normalizeEmail(user?.public_email) || null
    })()
    publicEmails.set(id, loaded)
    return loaded
  }

  /** The email GitLab lets this token see for a user: the token user's own, or a public one. */
  const visibleEmail = async (user: GitLabUser): Promise<string | null> => {
    const me = await selfUser()
    if (me.id === user.id) return normalizeEmail(me.email) || normalizeEmail(me.public_email) || null
    return normalizeEmail(user.public_email) || publicEmailOf(user.id)
  }

  /** The GitLab user with this exact email: the token user, or an exact public-email match. */
  const accountForEmail = (email: string): Promise<number | null> => {
    const cached = emailAccounts.get(email)
    if (cached) return cached
    const found = (async () => {
      const me = await selfUser()
      if ([me.email, me.public_email].some((candidate) => normalizeEmail(candidate) === email)) return me.id
      // For non-admins, `search` matches an email only as an exact public email; check each hit.
      const hits = await call<GitLabUser[]>({ method: 'GET', path: `${api}/users`, query: { search: email, per_page: 20 } }) ?? []
      for (const hit of hits) {
        if (normalizeEmail(hit.public_email) === email || (await publicEmailOf(hit.id)) === email) return hit.id
      }
      return null
    })()
    emailAccounts.set(email, found)
    return found
  }

  const toRemoteItem = async (link: MirrorLink, issue: GitLabIssue, pushedEmails: ReadonlyMap<number, string> = new Map()): Promise<RemoteItem> => {
    const labels = issue.labels ?? []
    const archived = labels.some((label) => lower(label) === gitlabArchivedLabel)
    const urgentLabel = gitlabUrgentLabel(link)
    const managed = managedLabels(link)
    const users = issue.assignees ?? []
    // One-assignee links mirror the first assignee; any others (Premium) stay on GitLab untouched.
    const mirrored = gitlabMultipleAssignees(link) ? users : users.slice(0, 1)
    const assignees: MirrorAssignee[] = []
    for (const user of mirrored) {
      const email = pushedEmails.get(user.id) ?? await visibleEmail(user)
      assignees.push({
        kind: 'person',
        externalId: String(user.id),
        ...(user.name ? { displayName: user.name } : {}),
        ...(user.username ? { handle: user.username } : {}),
        ...(email ? { email } : {}),
      })
    }
    const { text, taskId } = splitGitLabMarker(issue.description)
    const fields: RemoteFieldValues = {
      title: issue.title ?? '',
      description: text,
      dueDate: issue.due_date || null,
      urgent: labels.some((label) => lower(label) === lower(urgentLabel)),
      labels: labels.filter((label) => !managed.has(lower(label))),
      assignees,
    }
    // Archiving closes the issue: an archived issue's status is not read, so it never reads back as done.
    if (!archived) fields.status = gitlabIssueStatus(link, issue)
    return {
      externalId: gitlabExternalId(issue),
      key: `#${issue.iid}`,
      ...(issue.web_url ? { url: issue.web_url } : {}),
      updated: new Date(Date.parse(issue.updated_at)).toISOString(),
      ...(taskId ? { poutineTaskId: taskId } : {}),
      archived,
      fields,
    }
  }

  /** The body and label changes that make `current` (absent on create) hold `values`. */
  const planWrite = async (link: MirrorLink, values: RemoteFieldValues, current: GitLabIssue | null, marker: string | undefined): Promise<IssueWrite> => {
    const plan: IssueWrite = { body: {}, add: new Set(), remove: new Set(), unknown: [], pushedEmails: new Map() }
    const has = (label: string) => (current?.labels ?? []).some((candidate) => lower(candidate) === lower(label))
    const addLabel = (label: string) => {
      if (!has(label)) plan.add.add(label)
      plan.remove.delete(label)
    }
    const removeLabel = (label: string) => {
      const present = (current?.labels ?? []).find((candidate) => lower(candidate) === lower(label))
      if (present) plan.remove.add(present)
    }
    if (values.title !== undefined && values.title !== current?.title) plan.body.title = values.title
    if (values.description !== undefined || !current) {
      const existing = splitGitLabMarker(current?.description)
      const description = withGitLabMarker(values.description ?? existing.text, existing.taskId ?? marker)
      if (description !== (current?.description ?? '')) plan.body.description = description
    }
    if (values.dueDate !== undefined && (values.dueDate || null) !== (current?.due_date || null)) plan.body.due_date = values.dueDate || null
    if (values.urgent !== undefined) {
      if (values.urgent) addLabel(gitlabUrgentLabel(link))
      else removeLabel(gitlabUrgentLabel(link))
    }
    if (values.labels !== undefined) {
      const managed = managedLabels(link)
      const wanted = new Set(values.labels.map((label) => label.trim()).filter((label) => label && !managed.has(lower(label))))
      for (const label of current?.labels ?? []) {
        if (!managed.has(lower(label)) && ![...wanted].some((candidate) => lower(candidate) === lower(label))) plan.remove.add(label)
      }
      for (const label of wanted) addLabel(label)
    }
    if (values.status !== undefined) {
      const target = values.status
      // A skipped occurrence closes the issue with the skipped label; any other status drops it.
      if (target === 'skipped') addLabel(trackerSkippedLabel)
      else removeLabel(trackerSkippedLabel)
      if (trackerWriteStatus(target) === 'done') {
        if (current?.state !== 'closed') plan.body.state_event = 'close'
      } else {
        if (current?.state === 'closed') plan.body.state_event = 'reopen'
        const labels = gitlabStatusLabels(link)
        const own = labels.find(({ status }) => status === target)
        for (const { label, status } of labels) if (status !== target) removeLabel(label)
        if (own) addLabel(own.label)
        else if (openedDefault(link) !== target) plan.unrepresentable = target
      }
    }
    if (values.assignees !== undefined) {
      const ids: number[] = []
      for (const assignee of values.assignees) {
        if (assignee.kind !== 'person') continue
        const known = assignee.externalId && /^\d+$/u.test(assignee.externalId) ? Number(assignee.externalId) : null
        const email = normalizeEmail(assignee.email)
        const id = known ?? (email ? await accountForEmail(email) : null)
        if (id === null) {
          plan.unknown.push(email || assignee.displayName || 'a person')
          continue
        }
        if (!ids.includes(id)) ids.push(id)
        if (email) plan.pushedEmails.set(id, email)
      }
      // A person GitLab cannot match leaves the issue's assignees as they are (reported after
      // saving): writing only the matched ones would unassign someone, and the engine keeps the
      // merge base, so the next run pushes the whole assignment again. A create has none to keep.
      const keepCurrent = current !== null && plan.unknown.length > 0
      if (keepCurrent) plan.pushedEmails.clear()
      const currentIds = (current?.assignees ?? []).map((user) => user.id)
      // One-assignee links write the first; GitLab's other assignees (Premium) stay.
      const next = gitlabMultipleAssignees(link) ? ids : [...ids.slice(0, 1), ...currentIds.slice(1).filter((id) => !ids.includes(id))]
      const same = next.length === currentIds.length && next.every((id, index) => id === currentIds[index])
      if (!keepCurrent && !same && (current || next.length > 0)) {
        plan.body.assignee_ids = next
        plan.assigneeIds = next
      }
    }
    return plan
  }

  const reportAfterSave = (plan: IssueWrite, saved: GitLabIssue) => {
    const problems: string[] = []
    if (plan.unknown.length > 0) {
      problems.push(`GitLab has no user for ${plan.unknown.join(', ')} that this token can see (map them under Settings → Tracker mirror → People)`)
    }
    if (plan.assigneeIds && (saved.assignees ?? []).length < plan.assigneeIds.length) {
      problems.push('GitLab kept only the first assignee: this GitLab allows one assignee per issue (several need Premium or Ultimate) — turn off "Multiple assignees" under Mapping')
    }
    if (plan.unrepresentable) {
      problems.push(`no GitLab label stands for "${plan.unrepresentable}" — add one to the status map under Mapping (e.g. status::doing=${plan.unrepresentable})`)
    }
    if (problems.length > 0) throw new HttpError('invalid', `${problems.join('; ')}. The other fields were saved.`)
  }

  const getIssue = (externalId: string) => call<GitLabIssue>({ method: 'GET', path: issuePath(externalId) })

  const putIssue = (externalId: string, plan: Pick<IssueWrite, 'body' | 'add' | 'remove'>) => {
    const body: Record<string, unknown> = { ...plan.body }
    if (plan.add.size > 0) body.add_labels = [...plan.add].join(',')
    if (plan.remove.size > 0) body.remove_labels = [...plan.remove].join(',')
    return Object.keys(body).length > 0 ? call<GitLabIssue>({ method: 'PUT', path: issuePath(externalId), json: body }) : null
  }

  const capabilities: TrackerConnectorCapabilities = {
    fields: ['title', 'description', 'status', 'assignees', 'dueDate', 'urgent', 'labels', 'archived'],
    incremental: true,
    teams: false,
    maxPersonAssignees: 1,
    unknownAccounts: 'mapping',
  }

  /** Best effort (GraphQL work items): whether this GitLab holds several assignees per issue. */
  const probeMultipleAssignees = async (path: string): Promise<boolean | undefined> => {
    try {
      const answer = await http.json<{ data?: { project?: { workItems?: { nodes?: Array<{ widgets?: Array<{ allowsMultipleAssignees?: boolean }> }> } } } }>({
        method: 'POST',
        path: '/api/graphql',
        idempotent: true,
        json: {
          query: 'query($path: ID!) { project(fullPath: $path) { workItems(first: 1) { nodes { widgets { ... on WorkItemWidgetAssignees { allowsMultipleAssignees } } } } } }',
          variables: { path },
        },
      })
      const widgets = answer?.data?.project?.workItems?.nodes?.[0]?.widgets ?? []
      const flag = widgets.find((widget) => typeof widget.allowsMultipleAssignees === 'boolean')?.allowsMultipleAssignees
      return typeof flag === 'boolean' ? flag : undefined
    } catch (error) {
      if (isHttpError(error) && (error.code === 'network' || error.code === 'tls')) throw translated(error)
      return undefined
    }
  }

  return {
    tracker: 'gitlab',
    capabilities,
    capabilitiesFor(link) {
      if (!gitlabMultipleAssignees(link)) return capabilities
      const { maxPersonAssignees: _one, ...rest } = capabilities
      return rest
    },

    async describeProject(link) {
      const version = await call<{ version?: string; enterprise?: boolean }>({ method: 'GET', path: `${api}/version` })
      const parts = gitlabVersionParts(version?.version)
      const minimum = gitlabVersionParts(gitlabMinimumVersion) as [number, number]
      if (parts && (parts[0] < minimum[0] || (parts[0] === minimum[0] && parts[1] < minimum[1]))) {
        throw new HttpError('invalid', `This GitLab is version ${version?.version}; the mirror needs GitLab ${gitlabMinimumVersion} or later.`)
      }
      const project = await call<GitLabProject>({ method: 'GET', path: `${api}/projects/${projectRef(link)}` }).catch((error: unknown) => {
        if (isHttpError(error) && error.code === 'not-found') {
          throw new HttpError('not-found', `GitLab has no project "${link.external.projectKey}" that this token can see.`, { status: 404 })
        }
        throw error
      })
      const access = Math.max(project.permissions?.project_access?.access_level ?? 0, project.permissions?.group_access?.access_level ?? 0)
      if (project.permissions && access < 20) {
        throw new HttpError('auth', 'Your GitLab role in this project cannot edit issues: the mirror needs at least the Reporter role.')
      }
      await selfUser()
      const path = project.path_with_namespace ?? link.external.projectKey
      const multiple = await probeMultipleAssignees(path)
      return {
        projectName: path,
        projectKey: String(project.id),
        options: {
          projectPath: path,
          ...(version?.version ? { serverVersion: version.version } : {}),
          ...(typeof version?.enterprise === 'boolean' ? { edition: version.enterprise ? 'ee' : 'ce' } : {}),
          ...(multiple ? { multipleAssignees: true } : {}),
        },
      }
    },

    async listItems(link, request: ListItemsRequest): Promise<ListItemsPage> {
      const since = request.since && !Number.isNaN(Date.parse(request.since)) ? new Date(Date.parse(request.since)).toISOString() : undefined
      const page = Math.max(1, Number(request.cursor ?? 1) || 1)
      const { data, headers } = await callWithHeaders<GitLabIssue[]>({
        method: 'GET',
        path: issuesPath(link),
        query: {
          scope: 'all',
          state: 'all',
          per_page: pageSize,
          page,
          // Creation order is stable while issues change; an incremental listing reads only what changed.
          order_by: since ? 'updated_at' : 'created_at',
          sort: 'asc',
          updated_after: since,
          labels: stringOption(link, 'filterLabels'),
          milestone: stringOption(link, 'filterMilestone'),
          search: stringOption(link, 'filterSearch'),
        },
      })
      const issues = Array.isArray(data) ? data : []
      const items: RemoteItem[] = []
      for (const issue of issues) items.push(await toRemoteItem(link, issue))
      const next = Number(headers['x-next-page'] ?? '')
      return { items, ...(issues.length > 0 && Number.isInteger(next) && next > page ? { nextCursor: String(next) } : {}) }
    },

    async getItem(link, externalId) {
      try {
        return await toRemoteItem(link, await getIssue(externalId))
      } catch (error) {
        if (isHttpError(error) && error.code === 'not-found') return null
        throw error
      }
    },

    async findCreatedItem(link, poutineTaskId, since) {
      // Every issue of the project created from a day before the attempt (clock skew), without
      // the link's filter (a milestone or search filter can leave a new issue out); the
      // description's marker names the task.
      const from = new Date(Date.parse(since) - createLookupMarginMs).toISOString()
      for (let page = 1; ;) {
        const { data, headers } = await callWithHeaders<GitLabIssue[]>({
          method: 'GET',
          path: issuesPath(link),
          query: { scope: 'all', state: 'all', per_page: pageSize, page, order_by: 'created_at', sort: 'asc', created_after: from },
        })
        const issues = Array.isArray(data) ? data : []
        const found = issues.find((issue) => splitGitLabMarker(issue.description).taskId === poutineTaskId)
        if (found) return toRemoteItem(link, found)
        const next = Number(headers['x-next-page'] ?? '')
        if (issues.length === 0 || !Number.isInteger(next) || next <= page) return null
        page = next
      }
    },

    async createItem(link, fields, poutineTaskId) {
      const plan = await planWrite(link, fields, null, poutineTaskId)
      const filterLabels = (stringOption(link, 'filterLabels') ?? '').split(',').map((label) => label.trim()).filter(Boolean)
      for (const label of filterLabels) plan.add.add(label)
      const { state_event: stateEvent, ...body } = plan.body
      const created = await call<GitLabIssue>({
        method: 'POST',
        path: issuesPath(link),
        json: { ...body, title: fields.title || 'Untitled', ...(plan.add.size > 0 ? { labels: [...plan.add].join(',') } : {}) },
      })
      let issue = created
      if (stateEvent === 'close') issue = await call<GitLabIssue>({ method: 'PUT', path: issuePath(gitlabExternalId(created)), json: { state_event: 'close' } })
      reportAfterSave(plan, issue)
      return toRemoteItem(link, issue, plan.pushedEmails)
    },

    async updateItem(link, externalId, patch) {
      const current = await getIssue(externalId)
      const plan = await planWrite(link, patch, current, undefined)
      const saved = await putIssue(externalId, plan) ?? current
      reportAfterSave(plan, saved)
      return toRemoteItem(link, saved, plan.pushedEmails)
    },

    async archiveItem(link, externalId) {
      const current = await getIssue(externalId)
      const archived = (current.labels ?? []).some((label) => lower(label) === gitlabArchivedLabel)
      // One request: the label and the close land together (never a delete).
      const saved = await putIssue(externalId, {
        body: current.state === 'closed' ? {} : { state_event: 'close' },
        add: archived ? new Set() : new Set([gitlabArchivedLabel]),
        remove: new Set(),
      })
      return toRemoteItem(link, saved ?? current)
    },

    async unarchiveItem(link, externalId) {
      const current = await getIssue(externalId)
      const label = (current.labels ?? []).find((candidate) => lower(candidate) === gitlabArchivedLabel)
      if (!label) return toRemoteItem(link, current)
      const saved = await putIssue(externalId, { body: current.state === 'closed' ? { state_event: 'reopen' } : {}, add: new Set(), remove: new Set([label]) })
      return toRemoteItem(link, saved ?? current)
    },

    async listPeople(link): Promise<TrackerProjectPerson[]> {
      const me = await selfUser()
      const people: TrackerProjectPerson[] = []
      for (let page = 1; ; ) {
        const { data, headers } = await callWithHeaders<GitLabUser[]>({ method: 'GET', path: `${api}/projects/${projectRef(link)}/members/all`, query: { per_page: pageSize, page } })
        for (const member of Array.isArray(data) ? data : []) {
          if (member.state && member.state !== 'active') continue
          if (people.some((person) => person.externalId === String(member.id))) continue
          people.push({
            externalId: String(member.id),
            name: member.name || member.username || String(member.id),
            ...(member.username ? { handle: member.username } : {}),
            ...(member.id === me.id ? { isSelf: true } : {}),
          })
        }
        const next = Number(headers['x-next-page'] ?? '')
        if (!Array.isArray(data) || data.length === 0 || !Number.isInteger(next) || next <= page) break
        page = next
      }
      return people.sort((a, b) => compareText(a.name, b.name) || compareCodePoints(a.externalId, b.externalId))
    },
  }
}
