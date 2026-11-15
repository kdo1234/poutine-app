import { isHttpError } from '../../domain/httpClient'
import { isRunStoppingTrackerError } from '../../domain/trackerMirror/trackerHttpError'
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
import { isTrackerSkippedLabel, trackerReadStatus, trackerSkippedLabel, trackerWriteStatus } from '../../domain/trackerMirror/mirrorTypes'
import { createTrackerHttpClient, type TrackerHttpClientOptions, type TrackerTransport } from './trackerHttp'

/**
 * Asana connector (PHASES-1-9-PLAN.md J3; docs/tracker-mirror.md "Asana").
 *
 * Asana REST API 1.0 over the tracker relay (personal access token as a
 * bearer token, added in the Electron main process). One link = one Asana
 * project (`external.projectKey` is the project gid). Field mapping:
 *
 * - name ↔ title, notes ↔ description, due_on ↔ due date, tags ↔ labels.
 * - completed / section ↔ status: completed → done; otherwise the task's
 *   section in the linked project, through the link's `statusMap` (section
 *   name → status, case-insensitive) or common section names (To do → new,
 *   Done → done, anything else → open). Writing a status completes or
 *   reopens the task and moves it to the first section that maps to it when
 *   its section does not already. A skipped occurrence completes the task
 *   with the `poutine-skipped` tag (`trackerSkippedLabel`); a completed task
 *   with that tag reads back as skipped.
 * - assignee (one person, by email) ↔ the first mirrorable person
 *   (`maxPersonAssignees: 1`; the engine keeps the others Poutine-only).
 * - Asana teams ↔ Poutine teams: Asana tasks have no team assignee, so a team
 *   assignment lives in an enum or multi-enum custom field of the project
 *   (named by `options.teamField`, default "Team") whose options are named
 *   after Asana teams. Options resolve to the workspace's teams by name; the
 *   engine's team port then maps them to Poutine teams by name.
 * - Archive = complete + tag (`options.archiveTag`, default "Archived"), never
 *   a delete. While archived the status is left out (completing on archive
 *   must not read back as "done"). Unarchive removes the tag.
 * - The create marker goes in `external` (`poutine:<task id>`). An Asana that
 *   refuses `external` for this token (it is documented as OAuth-only) gets
 *   creates without it; the deterministic ids of imported tasks still keep a
 *   restarted run from duplicating those.
 *
 * Pagination is Asana's limit/offset (`next_page.offset` is the cursor);
 * incremental listings use `modified_since`. Rate limits (429 + Retry-After)
 * and typed errors come from the shared HTTP client.
 */
const api = '/api/1.0'
const tasksRoute = `${api}/tasks`
const projectsRoute = `${api}/projects`
const projectRoute = (gid: string) => `${projectsRoute}/${encodeURIComponent(gid)}`
const taskRoute = (gid: string) => `${tasksRoute}/${encodeURIComponent(gid)}`
const pageLimit = 100
const markerPrefix = 'poutine:'
/** A create's lookup starts this long before the attempt (the device's and Asana's clocks differ). */
const createLookupMarginMs = 24 * 3_600_000
export const asanaDefaultArchiveTag = 'Archived'
export const asanaDefaultTeamField = 'Team'

type AsanaRef = { gid: string; name?: string }
type AsanaUser = { gid: string; email?: string | null; name?: string }
type AsanaCustomFieldValue = { gid: string; enum_value?: AsanaRef | null; multi_enum_values?: AsanaRef[] | null }
type AsanaTask = {
  gid: string
  name?: string
  notes?: string
  completed?: boolean
  due_on?: string | null
  modified_at: string
  permalink_url?: string
  assignee?: AsanaUser | null
  tags?: AsanaRef[]
  memberships?: Array<{ project?: AsanaRef | null; section?: AsanaRef | null }>
  external?: { gid?: string | null; data?: string | null } | null
  custom_fields?: AsanaCustomFieldValue[]
}
type AsanaCustomFieldSetting = { custom_field?: { gid: string; name?: string; resource_subtype?: string; enum_options?: Array<AsanaRef & { enabled?: boolean }> } }
type Envelope<T> = { data: T }
type PageEnvelope<T> = { data: T[]; next_page?: { offset?: string | null } | null }

const taskOptFields = [
  'name', 'notes', 'completed', 'due_on', 'modified_at', 'permalink_url',
  'assignee.email', 'assignee.name',
  'tags.name',
  'memberships.project.gid', 'memberships.section.name',
  'external.gid', 'external.data',
  'custom_fields.enum_value.name', 'custom_fields.multi_enum_values.name',
].join(',')

type TeamField = { gid: string; subtype: 'enum' | 'multi_enum'; options: AsanaRef[] }
type ProjectContext = {
  projectGid: string
  workspaceGid: string
  sections: AsanaRef[]
  teamField: TeamField | null
  /** Workspace teams by lower-cased name (only loaded with a team field). */
  teams: Map<string, AsanaRef>
}

const newSectionNames = new Set(['to do', 'todo', 'to-do', 'backlog', 'new', 'inbox', 'untitled section', 'ideas', 'later', 'not started', 'planned'])
const doneSectionNames = new Set(['done', 'complete', 'completed', 'finished', 'closed', 'shipped'])

function lower(value: string | undefined | null) {
  return (value ?? '').trim().toLowerCase()
}

/** A section of the linked project → Poutine status (link map first). */
export function asanaSectionStatus(link: Pick<MirrorLink, 'statusMap'>, sectionName: string): TaskStatus {
  const key = lower(sectionName).replace(/\s+/gu, ' ')
  const mapped = Object.entries(link.statusMap ?? {}).find(([name]) => lower(name).replace(/\s+/gu, ' ') === key)
  if (mapped) return mapped[1]
  if (newSectionNames.has(key)) return 'new'
  if (doneSectionNames.has(key)) return 'done'
  return 'open'
}

function archiveTagName(link: MirrorLink): string {
  const configured = link.options?.archiveTag
  return typeof configured === 'string' && configured.trim() ? configured.trim() : asanaDefaultArchiveTag
}

function teamFieldName(link: MirrorLink): string {
  const configured = link.options?.teamField
  return typeof configured === 'string' && configured.trim() ? configured.trim() : asanaDefaultTeamField
}

function projectGid(link: MirrorLink): string {
  return link.external.projectKey.trim()
}

function sectionOf(task: AsanaTask, project: string): AsanaRef | null {
  return task.memberships?.find((membership) => membership.project?.gid === project)?.section ?? null
}

function hasTag(task: AsanaTask, name: string) {
  return (task.tags ?? []).some((tag) => lower(tag.name) === lower(name))
}


/**
 * Whether Asana refused a create because of the `external` field itself: the one reader of an
 * Asana error body's text (its 400 names the field but carries no code). Only that refusal drops
 * the marker; "already taken" means a task with this marker exists (an earlier create landed), so
 * creating again would duplicate it.
 */
function isExternalFieldRefusal(error: unknown): boolean {
  if (!isHttpError(error) || error.code !== 'http' || error.status !== 400) return false
  return /external/iu.test(error.message) && !/duplicate|already|in use|taken|exists|unique/iu.test(error.message)
}
export function createAsanaConnector(transport: TrackerTransport, httpOptions?: TrackerHttpClientOptions): TrackerConnector {
  const http = createTrackerHttpClient(transport, httpOptions)
  const contexts = new Map<string, ProjectContext>()
  const tagIndexes = new Map<string, Map<string, AsanaRef>>()
  let externalRefused = false

  async function pageAll<T>(path: string, query: Record<string, string>): Promise<T[]> {
    const all: T[] = []
    let offset: string | undefined
    do {
      const page = await http.json<PageEnvelope<T>>({ method: 'GET', path, query: { ...query, limit: pageLimit, offset } })
      all.push(...(page?.data ?? []))
      offset = page?.next_page?.offset ?? undefined
    } while (offset)
    return all
  }

  async function loadTeams(workspaceGid: string): Promise<Map<string, AsanaRef>> {
    try {
      const teams = await pageAll<AsanaRef>(`${api}/workspaces/${encodeURIComponent(workspaceGid)}/teams`, { opt_fields: 'name' })
      return new Map(teams.map((team) => [lower(team.name), team]))
    } catch (error) {
      // A personal workspace has no teams: options then keep their own gids.
      if (isRunStoppingTrackerError(error)) throw error
      return new Map()
    }
  }

  async function projectContext(link: MirrorLink): Promise<ProjectContext> {
    const gid = projectGid(link)
    const cached = contexts.get(gid)
    if (cached) return cached
    const base = projectRoute(gid)
    const project = await http.json<Envelope<{ gid: string; workspace?: AsanaRef | null }>>({ method: 'GET', path: base, query: { opt_fields: 'name,workspace' } })
    const workspaceGid = project.data.workspace?.gid ?? ''
    const sections = await pageAll<AsanaRef>(`${base}/sections`, { opt_fields: 'name' })
    const settings = await pageAll<AsanaCustomFieldSetting>(`${base}/custom_field_settings`, {
      opt_fields: 'custom_field.name,custom_field.resource_subtype,custom_field.enum_options.name,custom_field.enum_options.enabled',
    })
    const wanted = lower(teamFieldName(link))
    const field = settings.map((setting) => setting.custom_field).find((candidate) => (
      candidate && lower(candidate.name) === wanted && (candidate.resource_subtype === 'enum' || candidate.resource_subtype === 'multi_enum')
    ))
    const teamField: TeamField | null = field
      ? { gid: field.gid, subtype: field.resource_subtype as TeamField['subtype'], options: (field.enum_options ?? []).filter((option) => option.enabled !== false) }
      : null
    const context: ProjectContext = { projectGid: gid, workspaceGid, sections, teamField, teams: teamField && workspaceGid ? await loadTeams(workspaceGid) : new Map<string, AsanaRef>() }
    contexts.set(gid, context)
    return context
  }

  async function tagIndex(workspaceGid: string): Promise<Map<string, AsanaRef>> {
    const cached = tagIndexes.get(workspaceGid)
    if (cached) return cached
    const tags = await pageAll<AsanaRef>(`${api}/workspaces/${encodeURIComponent(workspaceGid)}/tags`, { opt_fields: 'name' })
    const index = new Map(tags.map((tag) => [lower(tag.name), tag]))
    tagIndexes.set(workspaceGid, index)
    return index
  }

  async function ensureTag(context: ProjectContext, name: string): Promise<string> {
    const index = await tagIndex(context.workspaceGid)
    const existing = index.get(lower(name))
    if (existing) return existing.gid
    const created = await http.json<Envelope<AsanaRef>>({ method: 'POST', path: `${api}/workspaces/${encodeURIComponent(context.workspaceGid)}/tags`, json: { data: { name } } })
    index.set(lower(name), created.data)
    return created.data.gid
  }

  function teamRefs(task: AsanaTask, context: ProjectContext): MirrorAssignee[] {
    if (!context.teamField) return []
    const value = task.custom_fields?.find((field) => field.gid === context.teamField?.gid)
    const options = value?.enum_value ? [value.enum_value] : value?.multi_enum_values ?? []
    return options.map((option) => {
      const team = context.teams.get(lower(option.name))
      return { kind: 'team' as const, externalId: team?.gid ?? option.gid, ...(option.name ? { name: option.name } : {}) }
    })
  }

  function toRemoteItem(link: MirrorLink, context: ProjectContext, task: AsanaTask): RemoteItem {
    const archiveTag = archiveTagName(link)
    const archived = hasTag(task, archiveTag)
    const section = sectionOf(task, context.projectGid)
    const assignees: MirrorAssignee[] = []
    if (task.assignee) {
      assignees.push({
        kind: 'person',
        externalId: task.assignee.gid,
        ...(task.assignee.name ? { displayName: task.assignee.name } : {}),
        ...(task.assignee.email ? { email: task.assignee.email } : {}),
      })
    }
    assignees.push(...teamRefs(task, context))
    const fields: RemoteFieldValues = {
      title: task.name ?? '',
      description: task.notes ?? '',
      dueDate: task.due_on ?? null,
      labels: (task.tags ?? []).filter((tag) => lower(tag.name) !== lower(archiveTag) && !isTrackerSkippedLabel(tag.name)).map((tag) => tag.name ?? '').filter(Boolean),
      assignees,
    }
    if (!archived) fields.status = task.completed ? trackerReadStatus('done', (task.tags ?? []).map((tag) => tag.name ?? '')) : section?.name ? asanaSectionStatus(link, section.name) : 'open'
    const marker = task.external?.gid?.startsWith(markerPrefix) ? (task.external.data || task.external.gid.slice(markerPrefix.length)) : undefined
    return {
      externalId: task.gid,
      ...(task.permalink_url ? { url: task.permalink_url } : {}),
      updated: task.modified_at,
      archived,
      ...(marker ? { poutineTaskId: marker } : {}),
      fields,
    }
  }

  function teamOptionFor(context: ProjectContext, ref: Extract<MirrorAssignee, { kind: 'team' }>): string | null {
    const options = context.teamField?.options ?? []
    const byName = ref.name ? options.find((option) => lower(option.name) === lower(ref.name)) : undefined
    if (byName) return byName.gid
    const team = [...context.teams.values()].find((candidate) => candidate.gid === ref.externalId)
    const byTeam = team ? options.find((option) => lower(option.name) === lower(team.name)) : undefined
    return byTeam?.gid ?? options.find((option) => option.gid === ref.externalId)?.gid ?? null
  }

  /** Fields Asana writes through POST/PUT /tasks (tags and sections have their own calls). */
  function writableData(context: ProjectContext, fields: RemoteFieldValues): Record<string, unknown> {
    const data: Record<string, unknown> = {}
    if (fields.title !== undefined) data.name = fields.title
    if (fields.description !== undefined) data.notes = fields.description
    if (fields.dueDate !== undefined) data.due_on = fields.dueDate || null
    if (fields.status !== undefined) data.completed = trackerWriteStatus(fields.status) === 'done'
    if (fields.assignees !== undefined) {
      const person = fields.assignees.find((assignee): assignee is Extract<MirrorAssignee, { kind: 'person' }> => assignee.kind === 'person')
      data.assignee = person ? person.email ?? person.externalId ?? null : null
      if (context.teamField) {
        const options = [...new Set(fields.assignees
          .filter((assignee): assignee is Extract<MirrorAssignee, { kind: 'team' }> => assignee.kind === 'team')
          .map((team) => teamOptionFor(context, team))
          .filter((option): option is string => Boolean(option)))]
        data.custom_fields = { [context.teamField.gid]: context.teamField.subtype === 'enum' ? options[0] ?? null : options }
      }
    }
    return data
  }

  /** The section to move a task to for `status`, or null (already fine / none maps). */
  function targetSection(link: MirrorLink, context: ProjectContext, pushed: TaskStatus, current: AsanaRef | null): string | null {
    const status = trackerWriteStatus(pushed)
    if (current?.name && asanaSectionStatus(link, current.name) === status) return null
    return context.sections.find((section) => section.name && asanaSectionStatus(link, section.name) === status)?.gid ?? null
  }


  async function getTask(gid: string): Promise<AsanaTask> {
    return (await http.json<Envelope<AsanaTask>>({ method: 'GET', path: taskRoute(gid), query: { opt_fields: taskOptFields } })).data
  }

  const addTag = async (context: ProjectContext, taskGid: string, name: string) => {
    await http.json({ method: 'POST', path: `${taskRoute(taskGid)}/addTag`, idempotent: true, json: { data: { tag: await ensureTag(context, name) } } })
  }
  const removeTag = async (taskGid: string, tagGid: string) => {
    await http.json({ method: 'POST', path: `${taskRoute(taskGid)}/removeTag`, idempotent: true, json: { data: { tag: tagGid } } })
  }

  async function setTags(context: ProjectContext, task: AsanaTask, names: readonly string[], keep: readonly string[]) {
    const wanted = new Map(names.map((name) => [lower(name), name]))
    const current = new Map((task.tags ?? []).map((tag) => [lower(tag.name), tag]))
    for (const [key, tag] of current) {
      if (keep.some((name) => lower(name) === key) || wanted.has(key)) continue
      await removeTag(task.gid, tag.gid)
    }
    for (const [key, name] of wanted) {
      if (current.has(key)) continue
      await addTag(context, task.gid, name)
    }
  }

  async function createTask(data: Record<string, unknown>): Promise<AsanaTask> {
    const send = (body: Record<string, unknown>) => http.json<Envelope<AsanaTask>>({ method: 'POST', path: tasksRoute, query: { opt_fields: taskOptFields }, json: { data: body } })
    try {
      return (await send(data)).data
    } catch (error) {
      if (!('external' in data) || !isExternalFieldRefusal(error)) throw error
      externalRefused = true
      const { external: _external, ...rest } = data
      return (await send(rest)).data
    }
  }

  return {
    tracker: 'asana',
    capabilities: {
      fields: ['title', 'description', 'status', 'assignees', 'dueDate', 'labels', 'archived'],
      incremental: true,
      teams: true,
      maxPersonAssignees: 1,
    },

    async describeProject(link) {
      const project = await http.json<Envelope<{ gid: string; name?: string }>>({ method: 'GET', path: projectRoute(projectGid(link)), query: { opt_fields: 'name' } })
      return { projectName: project.data.name ?? projectGid(link) }
    },

    async listItems(link, request: ListItemsRequest): Promise<ListItemsPage> {
      const context = await projectContext(link)
      const page = await http.json<PageEnvelope<AsanaTask>>({
        method: 'GET',
        path: tasksRoute,
        query: { project: context.projectGid, opt_fields: taskOptFields, limit: pageLimit, modified_since: request.since, offset: request.cursor },
      })
      const nextCursor = page?.next_page?.offset ?? undefined
      return { items: (page?.data ?? []).map((task) => toRemoteItem(link, context, task)), ...(nextCursor ? { nextCursor } : {}) }
    },

    async getItem(link, externalId) {
      const context = await projectContext(link)
      try {
        return toRemoteItem(link, context, await getTask(externalId))
      } catch (error) {
        if (isHttpError(error) && error.code === 'not-found') return null
        throw error
      }
    },

    async findCreatedItem(link, poutineTaskId, since) {
      // The project's tasks changed from a day before the attempt (a create stamps
      // `modified_at`; the margin covers clock skew); the `external` marker names the task. A
      // token Asana refuses `external` for leaves no marker, so nothing is found (Known gap).
      const context = await projectContext(link)
      const from = new Date(Date.parse(since) - createLookupMarginMs).toISOString()
      const tasks = await pageAll<AsanaTask>(tasksRoute, { project: context.projectGid, opt_fields: taskOptFields, modified_since: from })
      const found = tasks.find((task) => toRemoteItem(link, context, task).poutineTaskId === poutineTaskId)
      return found ? toRemoteItem(link, context, found) : null
    },

    async createItem(link, fields, poutineTaskId) {
      const context = await projectContext(link)
      const data: Record<string, unknown> = { ...writableData(context, fields), projects: [context.projectGid] }
      if (data.name === undefined) data.name = ''
      const section = fields.status !== undefined ? targetSection(link, context, fields.status, null) : null
      if (section) data.memberships = [{ project: context.projectGid, section }]
      const tags = [...fields.labels ?? [], ...(fields.status === 'skipped' ? [trackerSkippedLabel] : [])]
      if (tags.length) data.tags = await Promise.all(tags.map((name) => ensureTag(context, name)))
      if (!externalRefused) data.external = { gid: `${markerPrefix}${poutineTaskId}`, data: poutineTaskId }
      return toRemoteItem(link, context, await createTask(data))
    },

    async updateItem(link, externalId, patch) {
      const context = await projectContext(link)
      const data = writableData(context, patch)
      let task: AsanaTask | null = null
      if (Object.keys(data).length > 0) {
        task = (await http.json<Envelope<AsanaTask>>({ method: 'PUT', path: taskRoute(externalId), query: { opt_fields: taskOptFields }, json: { data } })).data
      }
      let moved = false
      if (patch.status !== undefined || patch.labels !== undefined) {
        task ??= await getTask(externalId)
        const section = patch.status !== undefined ? targetSection(link, context, patch.status, sectionOf(task, context.projectGid)) : null
        if (section) {
          await http.json({ method: 'POST', path: `${api}/sections/${encodeURIComponent(section)}/addTask`, idempotent: true, json: { data: { task: externalId } } })
          moved = true
        }
        if (patch.labels !== undefined) {
          await setTags(context, task, patch.labels, [archiveTagName(link), trackerSkippedLabel])
          moved = true
        }
        if (patch.status !== undefined && hasTag(task, trackerSkippedLabel) !== (patch.status === 'skipped')) {
          const tag = (task.tags ?? []).find((candidate) => isTrackerSkippedLabel(candidate.name))
          if (tag) await removeTag(externalId, tag.gid)
          else await addTag(context, externalId, trackerSkippedLabel)
          moved = true
        }
      }
      return toRemoteItem(link, context, task && !moved ? task : await getTask(externalId))
    },

    async archiveItem(link, externalId) {
      const context = await projectContext(link)
      const task = await getTask(externalId)
      const tag = archiveTagName(link)
      // Tag first: a run that stops in between still reads as archived.
      if (!hasTag(task, tag)) await addTag(context, externalId, tag)
      if (!task.completed) await http.json({ method: 'PUT', path: taskRoute(externalId), json: { data: { completed: true } } })
      return toRemoteItem(link, context, await getTask(externalId))
    },

    async unarchiveItem(link, externalId) {
      const context = await projectContext(link)
      const task = await getTask(externalId)
      const tag = (task.tags ?? []).find((candidate) => lower(candidate.name) === lower(archiveTagName(link)))
      if (!tag) return toRemoteItem(link, context, task)
      await removeTag(externalId, tag.gid)
      return toRemoteItem(link, context, await getTask(externalId))
    },
  }
}
