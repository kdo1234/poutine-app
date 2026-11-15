import { HttpError } from '../../domain/httpClient'
import { trimTrailingUrlSlash } from '../../domain/baseUrl'
import { normalizeEmail } from '../../domain/personEmail'
import type { TaskStatus } from '../../domain/types'
import type {
  ListItemsPage,
  ListItemsRequest,
  MirrorAssignee,
  MirrorLink,
  RemoteFieldValues,
  RemoteItem,
  TrackerConnector,
} from '../../domain/trackerMirror/mirrorTypes'
import { isTrackerSkippedLabel, labelsForTrackerStatus, trackerReadStatus, trackerSkippedLabel, trackerWriteStatus } from '../../domain/trackerMirror/mirrorTypes'
import { adfToMarkdown, markdownToAdf, type AdfNode } from './jiraAdf'
import { markdownToWiki, wikiToMarkdown } from './jiraWiki'
import { createTrackerHttpClient, type TrackerHttpClient, type TrackerHttpClientOptions, type TrackerTransport } from './trackerHttp'
import { pad2 } from '../../domain/dateKeys'

/**
 * Jira connector (PHASES-1-9-PLAN.md J2; docs/tracker-mirror.md "Jira"):
 * Jira Cloud over REST v3 (email + API token, ADF descriptions, users by
 * accountId whose email may be hidden) and Jira Data Center / Server over
 * REST v2 (personal access token, wiki-markup descriptions, users by their
 * stable key, pushed by their current name).
 * The flavour comes from serverInfo (`describeProject`) and is stored on the
 * link.
 *
 * Fields: summary ↔ title, description ↔ markdown, status through workflow
 * transitions (link `statusMap` by status name, else the status category),
 * assignee ↔ one person (by accountId / name, found by email when unknown),
 * duedate ↔ due date, priority ↔ urgent, labels ↔ labels, and one team:
 * the Atlassian Teams field on Cloud, or a group-picker field with a
 * configured team ↔ group mapping (`options.teamGroups`). The Poutine task id
 * is stored in the `poutine` entity property; archiving adds the
 * `poutine-archived` label and closes the issue — never a delete.
 */
export const jiraArchivedLabel = 'poutine-archived'
export const jiraMarkerProperty = 'poutine'

type JiraFlavor = NonNullable<MirrorLink['flavor']>

type JiraStatus = { id?: string; name?: string; statusCategory?: { key?: string } }
/** Cloud identifies a user by `accountId`; Data Center by `key` (stable across a rename; `name`
 *  is the login, which can change — older Jira Server users may have no separate key). */
type JiraUser = { accountId?: string; key?: string; name?: string; displayName?: string; emailAddress?: string }
type JiraIssue = {
  id: string
  key: string
  fields?: Record<string, unknown> & {
    summary?: string
    description?: unknown
    status?: JiraStatus
    assignee?: JiraUser | null
    duedate?: string | null
    priority?: { name?: string } | null
    labels?: string[]
    updated?: string
  }
  properties?: Record<string, unknown>
}
type JiraTransition = { id: string; name?: string; to?: JiraStatus }
type JiraField = { id: string; schema?: { custom?: string } }

/** Where an item's one team lives: an Atlassian Teams field (Cloud) or a
 *  group-picker field mapped to Poutine team names. */
type TeamField = { id: string; kind: 'atlassian-team' | 'group' }

const atlassianTeamType = 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team'
const groupPickerType = 'com.atlassian.jira.plugin.system.customfieldtypes:grouppicker'
const defaultUrgentPriorities = ['Highest', 'High', 'Blocker', 'Critical']
const pageSize = 100
/** JQL dates are minutes in the user's time zone: list from a day earlier so
 *  no zone can hide an update (re-listed items reconcile without writes). */
const incrementalMarginMs = 24 * 3_600_000
const maxTransitionSteps = 4

const categoryStatus: Record<string, TaskStatus> = { new: 'new', indeterminate: 'open', done: 'done' }
// Ranks statuses for transition steps; skipped is written as done plus the skipped label.
const statusRank: Record<TaskStatus, number> = { new: 0, open: 1, done: 2, skipped: 2 }

function stringOption(link: MirrorLink, key: string): string | undefined {
  const value = link.options?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function listOption(link: MirrorLink, key: string): string[] | undefined {
  const value = link.options?.[key]
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())) : undefined
}

function urgentPriorities(link: MirrorLink) {
  return new Set(listOption(link, 'urgentPriorities') ?? defaultUrgentPriorities)
}

/** `options.teamGroups`: "Poutine team name=jira-group" pairs. */
function teamGroups(link: MirrorLink): Array<{ team: string; group: string }> {
  return (listOption(link, 'teamGroups') ?? []).flatMap((entry) => {
    const index = entry.indexOf('=')
    if (index <= 0) return []
    const team = entry.slice(0, index).trim()
    const group = entry.slice(index + 1).trim()
    return team && group ? [{ team, group }] : []
  })
}

export function jiraStatusToPoutine(link: Pick<MirrorLink, 'statusMap'>, status: JiraStatus | undefined): TaskStatus {
  const mapped = status?.name ? link.statusMap?.[status.name] : undefined
  return mapped ?? categoryStatus[status?.statusCategory?.key ?? ''] ?? 'open'
}

/** Jira's `2026-01-01T10:00:00.000+0000` → ISO UTC, so stamps compare as strings. */
export function normalizeJiraTime(value: string | undefined): string {
  if (!value) return new Date(0).toISOString()
  const at = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/u, '$1:$2'))
  return Number.isNaN(at) ? value : new Date(at).toISOString()
}

function jqlString(value: string) {
  return `"${value.replace(/["\\]/gu, (char) => `\\${char}`)}"`
}

function jqlStamp(iso: string) {
  const at = new Date(Date.parse(iso) - incrementalMarginMs)
  const pad = (value: number) => pad2(value)
  return `${at.getUTCFullYear()}/${pad(at.getUTCMonth() + 1)}/${pad(at.getUTCDate())} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`
}

export function jiraScopeJql(link: MirrorLink, since?: string): string {
  const clauses = [`project = ${jqlString(link.external.projectKey)}`]
  if (link.external.jql?.trim()) clauses.push(`(${link.external.jql.trim()})`)
  if (since && !Number.isNaN(Date.parse(since))) clauses.push(`updated >= "${jqlStamp(since)}"`)
  return `${clauses.join(' AND ')} ORDER BY key ASC`
}

export function createJiraConnector(transport: TrackerTransport, httpOptions?: TrackerHttpClientOptions): TrackerConnector {
  const http: TrackerHttpClient = createTrackerHttpClient(transport, httpOptions)
  const flavors = new Map<string, JiraFlavor>()
  const teamFields = new Map<string, TeamField | null>()
  const accounts = new Map<string, string | null>()
  const userNames = new Map<string, string>()

  const detectFlavor = async (): Promise<JiraFlavor> => {
    const info = await http.json<{ deploymentType?: string }>({ method: 'GET', path: '/rest/api/2/serverInfo' })
    return info?.deploymentType?.toLowerCase() === 'cloud' ? 'cloud' : 'datacenter'
  }
  const flavorFor = async (link: MirrorLink): Promise<JiraFlavor> => {
    if (link.flavor) return link.flavor
    const known = flavors.get(link.siteUrl)
    if (known) return known
    const detected = await detectFlavor()
    flavors.set(link.siteUrl, detected)
    return detected
  }
  const api = (flavor: JiraFlavor) => (flavor === 'cloud' ? '/rest/api/3' : '/rest/api/2')

  const teamFieldFor = async (link: MirrorLink, flavor: JiraFlavor): Promise<TeamField | null> => {
    const cacheKey = `${link.id}|${flavor}`
    if (teamFields.has(cacheKey)) return teamFields.get(cacheKey) ?? null
    const configured = stringOption(link, 'teamField')
    const wantsGroups = teamGroups(link).length > 0
    let found: TeamField | null = null
    if (configured || flavor === 'cloud' || wantsGroups) {
      const fields = await http.json<JiraField[]>({ method: 'GET', path: `${api(flavor)}/field` }).catch((error: unknown) => {
        if (error instanceof HttpError && (error.code === 'http' || error.code === 'not-found')) return []
        throw error
      })
      const kindOf = (field: JiraField): TeamField['kind'] | null => (field.schema?.custom === atlassianTeamType ? 'atlassian-team' : field.schema?.custom === groupPickerType ? 'group' : null)
      const pick = configured
        ? fields.find((field) => field.id === configured)
        : fields.find((field) => kindOf(field) === 'atlassian-team' && flavor === 'cloud') ?? (wantsGroups ? fields.find((field) => kindOf(field) === 'group') : undefined)
      const kind = pick ? kindOf(pick) ?? (wantsGroups ? 'group' : null) : null
      if (pick && kind && (kind === 'atlassian-team' || wantsGroups)) found = { id: pick.id, kind }
    }
    teamFields.set(cacheKey, found)
    return found
  }

  const fieldList = (team: TeamField | null) => ['summary', 'description', 'status', 'assignee', 'duedate', 'priority', 'labels', 'updated', ...(team ? [team.id] : [])]

  const teamFromIssue = (link: MirrorLink, team: TeamField | null, issue: JiraIssue): MirrorAssignee | null => {
    if (!team) return null
    const value = issue.fields?.[team.id] as { id?: unknown; name?: unknown; title?: unknown } | null | undefined
    if (!value || typeof value !== 'object') return null
    if (team.kind === 'atlassian-team') {
      if (typeof value.id !== 'string') return null
      const name = typeof value.name === 'string' ? value.name : typeof value.title === 'string' ? value.title : undefined
      return { kind: 'team', externalId: value.id, ...(name ? { name } : {}) }
    }
    if (typeof value.name !== 'string') return null
    const group = value.name
    const mapped = teamGroups(link).find((entry) => entry.group === group)
    return { kind: 'team', externalId: `group:${group}`, name: mapped?.team ?? group }
  }

  /** `pushedEmails`: accountId → the address this call assigned by. */
  const toRemoteItem = (link: MirrorLink, flavor: JiraFlavor, team: TeamField | null, issue: JiraIssue, pushedEmails: ReadonlyMap<string, string> = new Map()): RemoteItem => {
    const fields = issue.fields ?? {}
    const labels = Array.isArray(fields.labels) ? fields.labels.filter((label): label is string => typeof label === 'string') : []
    const assignees: MirrorAssignee[] = []
    const user = fields.assignee
    const userId = flavor === 'cloud' ? user?.accountId : user?.key || user?.name
    if (user && userId) {
      const email = user.emailAddress || pushedEmails.get(userId)
      assignees.push({ kind: 'person', externalId: userId, ...(user.displayName ? { displayName: user.displayName } : {}), ...(email ? { email } : {}) })
    }
    const teamAssignee = teamFromIssue(link, team, issue)
    if (teamAssignee) assignees.push(teamAssignee)
    const marker = (issue.properties?.[jiraMarkerProperty] as { taskId?: unknown } | undefined)?.taskId
    const description = flavor === 'cloud' ? adfToMarkdown(fields.description as AdfNode | null) : wikiToMarkdown(typeof fields.description === 'string' ? fields.description : '')
    const archived = labels.includes(jiraArchivedLabel)
    return {
      externalId: issue.id,
      key: issue.key,
      url: `${trimTrailingUrlSlash(link.siteUrl)}/browse/${issue.key}`,
      updated: normalizeJiraTime(fields.updated),
      ...(typeof marker === 'string' && marker ? { poutineTaskId: marker } : {}),
      archived,
      fields: {
        title: fields.summary ?? '',
        description,
        // Archiving closes the issue: an archived issue's status is not read, so it never reads
        // back as done (and stamps no completion date), like Asana and GitLab. A done issue with
        // the skipped label is a skipped occurrence.
        ...(archived ? {} : { status: trackerReadStatus(jiraStatusToPoutine(link, fields.status), labels) }),
        assignees,
        dueDate: fields.duedate || null,
        urgent: urgentPriorities(link).has(fields.priority?.name ?? ''),
        labels: labels.filter((label) => label !== jiraArchivedLabel && !isTrackerSkippedLabel(label)),
      },
    }
  }

  const getIssue = (flavor: JiraFlavor, team: TeamField | null, id: string) => http.json<JiraIssue>({
    method: 'GET',
    path: `${api(flavor)}/issue/${encodeURIComponent(id)}`,
    query: { fields: fieldList(team).join(','), properties: jiraMarkerProperty },
  })

  /** One page of a JQL search (both flavours: Cloud's token paging, Data Center's offsets). */
  const search = async (link: MirrorLink, flavor: JiraFlavor, team: TeamField | null, jql: string, cursor: string | undefined): Promise<ListItemsPage> => {
    const base = { jql, fields: fieldList(team), properties: [jiraMarkerProperty], maxResults: pageSize }
    if (flavor === 'cloud') {
      const page = await http.json<{ issues?: JiraIssue[]; nextPageToken?: string; isLast?: boolean }>({
        method: 'POST',
        path: '/rest/api/3/search/jql',
        idempotent: true,
        json: { ...base, ...(cursor ? { nextPageToken: cursor } : {}) },
      })
      const issues = page?.issues ?? []
      const next = page?.isLast === false || (page?.isLast === undefined && page?.nextPageToken) ? page?.nextPageToken : undefined
      return { items: issues.map((issue) => toRemoteItem(link, flavor, team, issue)), ...(next && issues.length > 0 ? { nextCursor: next } : {}) }
    }
    const startAt = Math.max(0, Number(cursor ?? 0) || 0)
    const page = await http.json<{ issues?: JiraIssue[]; startAt?: number; total?: number }>({
      method: 'POST',
      path: '/rest/api/2/search',
      idempotent: true,
      json: { ...base, startAt },
    })
    const issues = page?.issues ?? []
    const nextStart = startAt + issues.length
    return { items: issues.map((issue) => toRemoteItem(link, flavor, team, issue)), ...(issues.length > 0 && nextStart < (page?.total ?? 0) ? { nextCursor: String(nextStart) } : {}) }
  }

  /** Account id (Cloud) or user name (Data Center) for an email, or null. */
  const accountForEmail = async (link: MirrorLink, flavor: JiraFlavor, email: string): Promise<string | null> => {
    const cacheKey = `${link.siteUrl}|${email}`
    if (accounts.has(cacheKey)) return accounts.get(cacheKey) ?? null
    const users = await http.json<JiraUser[]>({
      method: 'GET',
      path: `${api(flavor)}/user/search`,
      query: flavor === 'cloud' ? { query: email } : { username: email },
    }) ?? []
    const exact = users.find((user) => normalizeEmail(user.emailAddress) === email)
    // Cloud matches an exact address even when the user hides it.
    const hidden = flavor === 'cloud' && users.length === 1 && !users[0]?.emailAddress ? users[0] : undefined
    const match = exact ?? hidden
    const id = (flavor === 'cloud' ? match?.accountId : match?.key || match?.name) ?? null
    if (flavor !== 'cloud' && match?.key && match.name) userNames.set(match.key, match.name)
    accounts.set(cacheKey, id)
    return id
  }

  /** Data Center: the current user name for a user key (Jira sets an assignee by name). A key
   *  Jira does not know is taken as a user name (an account stored before keys were used). */
  const userNameFor = async (key: string): Promise<string> => {
    const known = userNames.get(key)
    if (known) return known
    const user = await http.json<JiraUser>({ method: 'GET', path: '/rest/api/2/user', query: { key } }).catch((error: unknown) => {
      if (error instanceof HttpError && (error.code === 'not-found' || error.code === 'http')) return null
      throw error
    })
    const name = user?.name || key
    userNames.set(key, name)
    return name
  }

  type EditPlan = { fields: Record<string, unknown>; pushedEmails: Map<string, string>; unknown: string[] }

  const editPlan = async (link: MirrorLink, flavor: JiraFlavor, team: TeamField | null, values: RemoteFieldValues): Promise<EditPlan> => {
    const plan: EditPlan = { fields: {}, pushedEmails: new Map(), unknown: [] }
    if (values.title !== undefined) plan.fields.summary = values.title
    if (values.description !== undefined) {
      const text = values.description.trim()
      plan.fields.description = text ? (flavor === 'cloud' ? markdownToAdf(values.description) : markdownToWiki(values.description)) : null
    }
    if (values.dueDate !== undefined) plan.fields.duedate = values.dueDate || null
    if (values.urgent !== undefined) {
      plan.fields.priority = { name: values.urgent ? stringOption(link, 'urgentPriority') ?? 'High' : stringOption(link, 'normalPriority') ?? 'Medium' }
    }
    if (values.labels !== undefined) plan.fields.labels = values.labels.map((label) => label.trim().replace(/\s+/gu, '-')).filter(Boolean)
    if (values.assignees !== undefined) {
      const person = values.assignees.find((assignee): assignee is Extract<MirrorAssignee, { kind: 'person' }> => assignee.kind === 'person')
      if (!person) plan.fields.assignee = null
      else {
        const email = normalizeEmail(person.email)
        const id = person.externalId || (email ? await accountForEmail(link, flavor, email) : null)
        if (id) {
          plan.fields.assignee = flavor === 'cloud' ? { accountId: id } : { name: await userNameFor(id) }
          if (email) plan.pushedEmails.set(id, email)
        } else plan.unknown.push(email || person.displayName || 'a person')
      }
      if (team) {
        const teamRef = values.assignees.find((assignee): assignee is Extract<MirrorAssignee, { kind: 'team' }> => assignee.kind === 'team')
        if (!teamRef) plan.fields[team.id] = null
        else if (team.kind === 'atlassian-team') plan.fields[team.id] = teamRef.externalId
        else {
          const group = teamRef.externalId.startsWith('group:')
            ? teamRef.externalId.slice('group:'.length)
            : teamGroups(link).find((entry) => entry.team.toLowerCase() === (teamRef.name ?? '').toLowerCase())?.group
          if (group) plan.fields[team.id] = { name: group }
        }
      }
    }
    return plan
  }

  const unknownAssigneeError = (unknown: readonly string[]) => new HttpError('invalid', `Jira has no user for ${unknown.join(', ')}; the other fields were saved.`)

  const transitionTo = async (link: MirrorLink, flavor: JiraFlavor, issueId: string, target: TaskStatus, current: JiraStatus | undefined) => {
    let status = current
    const visited = new Set<string>([status?.id ?? status?.name ?? ''])
    const preferred = new Set(Object.entries(link.statusMap ?? {}).filter(([, mapped]) => mapped === target).map(([name]) => name))
    for (let step = 0; step < maxTransitionSteps; step += 1) {
      if (jiraStatusToPoutine(link, status) === target) return
      const { transitions = [] } = await http.json<{ transitions?: JiraTransition[] }>({ method: 'GET', path: `${api(flavor)}/issue/${encodeURIComponent(issueId)}/transitions` }) ?? {}
      const direct = transitions.filter((transition) => jiraStatusToPoutine(link, transition.to) === target)
      let next = direct.find((transition) => preferred.has(transition.to?.name ?? '')) ?? direct[0]
      if (!next) {
        // No direct transition: step to the unvisited status closest to the target.
        const distance = (transition: JiraTransition) => Math.abs(statusRank[jiraStatusToPoutine(link, transition.to)] - statusRank[target])
        next = transitions
          .filter((transition) => !visited.has(transition.to?.id ?? transition.to?.name ?? ''))
          .sort((a, b) => distance(a) - distance(b))[0]
      }
      if (!next) break
      await http.json({ method: 'POST', path: `${api(flavor)}/issue/${encodeURIComponent(issueId)}/transitions`, json: { transition: { id: next.id } } })
      status = next.to
      visited.add(status?.id ?? status?.name ?? '')
    }
    if (jiraStatusToPoutine(link, status) !== target) {
      throw new HttpError('invalid', `No Jira workflow transition leads from "${status?.name ?? 'this status'}" to a status for "${target}".`)
    }
  }

  const connector: TrackerConnector = {
    tracker: 'jira',
    capabilities: {
      fields: ['title', 'status', 'assignees', 'dueDate', 'urgent', 'archived', 'description', 'labels'],
      incremental: true,
      teams: true,
      // One assignee field and one team field per issue.
      maxPersonAssignees: 1,
      maxTeamAssignees: 1,
    },

    async accountForEmail(link, email) {
      const normalized = normalizeEmail(email)
      return normalized ? accountForEmail(link, await flavorFor(link), normalized) : null
    },

    async describeProject(link) {
      const flavor = await detectFlavor()
      flavors.set(link.siteUrl, flavor)
      const project = await http.json<{ key: string; name?: string }>({ method: 'GET', path: `${api(flavor)}/project/${encodeURIComponent(link.external.projectKey)}` })
      return { projectName: project?.name ?? link.external.projectKey, flavor }
    },

    async listItems(link, request: ListItemsRequest): Promise<ListItemsPage> {
      const flavor = await flavorFor(link)
      const team = await teamFieldFor(link, flavor)
      return search(link, flavor, team, jiraScopeJql(link, request.since), request.cursor)
    },

    async getItem(link, externalId) {
      const flavor = await flavorFor(link)
      const team = await teamFieldFor(link, flavor)
      try {
        return toRemoteItem(link, flavor, team, await getIssue(flavor, team, externalId))
      } catch (error) {
        if (error instanceof HttpError && error.code === 'not-found') return null
        throw error
      }
    },

    async findCreatedItem(link, poutineTaskId, since) {
      const flavor = await flavorFor(link)
      const team = await teamFieldFor(link, flavor)
      // The whole project (not the link's JQL: a created issue can fall outside it), from a day
      // before the attempt (jqlStamp's margin); the marker property names the task.
      const jql = `project = ${jqlString(link.external.projectKey)} AND created >= "${jqlStamp(since)}" ORDER BY created ASC`
      for (let cursor: string | undefined; ;) {
        const page = await search(link, flavor, team, jql, cursor)
        const found = page.items.find((item) => item.poutineTaskId === poutineTaskId)
        if (found) return found
        if (!page.nextCursor) return null
        cursor = page.nextCursor
      }
    },

    async createItem(link, fields, poutineTaskId) {
      const flavor = await flavorFor(link)
      const team = await teamFieldFor(link, flavor)
      const plan = await editPlan(link, flavor, team, fields)
      if (fields.status === 'skipped') plan.fields.labels = labelsForTrackerStatus((plan.fields.labels as string[] | undefined) ?? [], 'skipped')
      const created = await http.json<{ id: string; key: string }>({
        method: 'POST',
        path: `${api(flavor)}/issue`,
        json: {
          fields: { project: { key: link.external.projectKey }, issuetype: { name: stringOption(link, 'issueType') ?? 'Task' }, ...plan.fields },
          properties: [{ key: jiraMarkerProperty, value: { taskId: poutineTaskId } }],
        },
      })
      let issue = await getIssue(flavor, team, created.id)
      const target = fields.status === undefined ? undefined : trackerWriteStatus(fields.status)
      if (target !== undefined && jiraStatusToPoutine(link, issue.fields?.status) !== target) {
        await transitionTo(link, flavor, created.id, target, issue.fields?.status)
        issue = await getIssue(flavor, team, created.id)
      }
      if (plan.unknown.length > 0) throw unknownAssigneeError(plan.unknown)
      return toRemoteItem(link, flavor, team, issue, plan.pushedEmails)
    },

    async updateItem(link, externalId, patch) {
      const flavor = await flavorFor(link)
      const team = await teamFieldFor(link, flavor)
      const { status, ...rest } = patch
      const plan = await editPlan(link, flavor, team, rest)
      if (Object.keys(plan.fields).length > 0) {
        if (plan.fields.labels) {
          // The connector's own labels stay; the skipped one follows a status in this patch.
          const current = await getIssue(flavor, team, externalId)
          const own = (current.fields?.labels ?? []).filter((label) => label === jiraArchivedLabel || isTrackerSkippedLabel(label))
          const labels = [...plan.fields.labels as string[], ...own]
          plan.fields.labels = status === undefined ? labels : labelsForTrackerStatus(labels, status)
        }
        await http.json({ method: 'PUT', path: `${api(flavor)}/issue/${encodeURIComponent(externalId)}`, json: { fields: plan.fields } })
      }
      let issue = await getIssue(flavor, team, externalId)
      if (status !== undefined && !plan.fields.labels && (issue.fields?.labels ?? []).some(isTrackerSkippedLabel) !== (status === 'skipped')) {
        const change = status === 'skipped' ? { add: trackerSkippedLabel } : { remove: (issue.fields?.labels ?? []).find(isTrackerSkippedLabel) }
        await http.json({ method: 'PUT', path: `${api(flavor)}/issue/${encodeURIComponent(externalId)}`, json: { update: { labels: [change] } } })
        issue = await getIssue(flavor, team, externalId)
      }
      const target = status === undefined ? undefined : trackerWriteStatus(status)
      if (target !== undefined && jiraStatusToPoutine(link, issue.fields?.status) !== target) {
        await transitionTo(link, flavor, externalId, target, issue.fields?.status)
        issue = await getIssue(flavor, team, externalId)
      }
      if (plan.unknown.length > 0) throw unknownAssigneeError(plan.unknown)
      return toRemoteItem(link, flavor, team, issue, plan.pushedEmails)
    },

    async archiveItem(link, externalId) {
      const flavor = await flavorFor(link)
      const team = await teamFieldFor(link, flavor)
      let issue = await getIssue(flavor, team, externalId)
      if (!(issue.fields?.labels ?? []).includes(jiraArchivedLabel)) {
        await http.json({ method: 'PUT', path: `${api(flavor)}/issue/${encodeURIComponent(externalId)}`, json: { update: { labels: [{ add: jiraArchivedLabel }] } } })
      }
      if (issue.fields?.status?.statusCategory?.key !== 'done') {
        // Close it too; a workflow with no way to Done still leaves the label.
        await transitionTo(link, flavor, externalId, 'done', issue.fields?.status).catch((error: unknown) => {
          if (!(error instanceof HttpError && error.code === 'invalid')) throw error
        })
      }
      issue = await getIssue(flavor, team, externalId)
      return toRemoteItem(link, flavor, team, issue)
    },

    async unarchiveItem(link, externalId) {
      const flavor = await flavorFor(link)
      const team = await teamFieldFor(link, flavor)
      await http.json({ method: 'PUT', path: `${api(flavor)}/issue/${encodeURIComponent(externalId)}`, json: { update: { labels: [{ remove: jiraArchivedLabel }] } } })
      return toRemoteItem(link, flavor, team, await getIssue(flavor, team, externalId))
    },
  }
  return connector
}
