import { isHttpError } from '../../domain/httpClient'
import { trimTrailingUrlSlash } from '../../domain/baseUrl'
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
import { isTrackerSkippedLabel, labelsForTrackerStatus, trackerReadStatus, trackerWriteStatus } from '../../domain/trackerMirror/mirrorTypes'
import { createTrackerHttpClient, type TrackerHttpClientOptions, type TrackerTransport } from './trackerHttp'

/** A create's lookup starts this long before the attempt (the device's and tracker's clocks differ). */
const createLookupMarginMs = 24 * 3_600_000

/**
 * Connector for the in-repo mock tracker (src/test/mockTracker). It is the
 * reference implementation of TrackerConnector that J2 (Jira) and J3 (Asana)
 * follow: site-relative requests over a TrackerTransport, statuses mapped
 * through the link's `statusMap`, priority ↔ urgent, the create marker kept
 * in `externalRef`, archive/unarchive as their own calls.
 */
type MockStatus = 'todo' | 'in_progress' | 'done'
type MockUser = { accountId: string; email?: string; name: string }
/** @notObjectKind the mock tracker's group marker, not a Poutine object kind */
type MockGroup = { kind: 'team'; id: string; name: string }
type MockAssignee = MockUser | MockGroup
type MockItem = {
  id: string
  key: string
  title: string
  status: MockStatus
  dueDate: string | null
  priority: 'high' | 'normal'
  assignees: MockAssignee[]
  labels: string[]
  archived: boolean
  updated: string
  externalRef?: string
}

function isMockGroup(assignee: MockAssignee): assignee is MockGroup {
  return 'kind' in assignee && assignee.kind === 'team'
}

const defaultStatusMap: Record<MockStatus, TaskStatus> = { todo: 'new', in_progress: 'open', done: 'done' }
const mockStatuses: readonly MockStatus[] = ['todo', 'in_progress', 'done']

function isMockStatus(value: string): value is MockStatus {
  return (mockStatuses as readonly string[]).includes(value)
}

export function mockStatusToPoutine(link: Pick<MirrorLink, 'statusMap'>, status: string): TaskStatus {
  return link.statusMap?.[status] ?? (isMockStatus(status) ? defaultStatusMap[status] : 'open')
}

export function poutineStatusToMock(link: Pick<MirrorLink, 'statusMap'>, status: TaskStatus): MockStatus {
  const map = { ...defaultStatusMap, ...(link.statusMap ?? {}) }
  return mockStatuses.find((candidate) => map[candidate] === status) ?? 'in_progress'
}

function toAssignee(assignee: MockAssignee): MirrorAssignee {
  if (isMockGroup(assignee)) return { kind: 'team', externalId: assignee.id, name: assignee.name }
  return { kind: 'person', externalId: assignee.accountId, displayName: assignee.name, ...(assignee.email ? { email: assignee.email } : {}) }
}

function toRemoteItem(link: MirrorLink, item: MockItem): RemoteItem {
  return {
    externalId: item.id,
    key: item.key,
    url: `${trimTrailingUrlSlash(link.siteUrl)}/browse/${item.key}`,
    updated: item.updated,
    archived: item.archived,
    ...(item.externalRef ? { poutineTaskId: item.externalRef } : {}),
    fields: {
      title: item.title,
      status: trackerReadStatus(mockStatusToPoutine(link, item.status), item.labels),
      dueDate: item.dueDate,
      urgent: item.priority === 'high',
      assignees: item.assignees.map(toAssignee),
      labels: item.labels.filter((label) => !isTrackerSkippedLabel(label)),
    },
  }
}

/** `currentLabels`: the item's labels before this write (none on a create); the skipped label
 *  stays unless the write sets a status, which decides it. */
function toMockBody(link: MirrorLink, fields: RemoteFieldValues, currentLabels: readonly string[] = []): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (fields.title !== undefined) body.title = fields.title
  if (fields.status !== undefined) body.status = poutineStatusToMock(link, trackerWriteStatus(fields.status))
  if (fields.dueDate !== undefined) body.dueDate = fields.dueDate
  if (fields.urgent !== undefined) body.priority = fields.urgent ? 'high' : 'normal'
  if (fields.labels !== undefined || fields.status !== undefined) {
    const kept: TaskStatus = currentLabels.some(isTrackerSkippedLabel) ? 'skipped' : 'open'
    body.labels = labelsForTrackerStatus(fields.labels ?? currentLabels, fields.status ?? kept)
  }
  if (fields.assignees !== undefined) {
    body.assignees = fields.assignees.map((assignee) => (assignee.kind === 'team'
      ? { kind: 'team', id: assignee.externalId, ...(assignee.name ? { name: assignee.name } : {}) }
      : (assignee.externalId ? { accountId: assignee.externalId, email: assignee.email } : { email: assignee.email })))
  }
  return body
}

export function createMockTrackerConnector(transport: TrackerTransport, httpOptions?: TrackerHttpClientOptions): TrackerConnector {
  const http = createTrackerHttpClient(transport, httpOptions)
  const projectPath = (link: MirrorLink) => `/api/projects/${encodeURIComponent(link.external.projectKey)}`
  return {
    tracker: 'mock',
    capabilities: { fields: ['title', 'status', 'assignees', 'dueDate', 'urgent', 'archived', 'labels'], incremental: true, teams: true },
    async describeProject(link) {
      const project = await http.json<{ key: string; name: string }>({ method: 'GET', path: projectPath(link) })
      return { projectName: project.name }
    },
    async listItems(link, request: ListItemsRequest): Promise<ListItemsPage> {
      const page = await http.json<{ items: MockItem[]; nextCursor?: string }>({
        method: 'GET',
        path: `${projectPath(link)}/items`,
        query: { updatedSince: request.since, cursor: request.cursor },
      })
      return { items: page.items.map((item) => toRemoteItem(link, item)), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
    },
    async getItem(link, externalId) {
      try {
        return toRemoteItem(link, await http.json<MockItem>({ method: 'GET', path: `/api/items/${encodeURIComponent(externalId)}` }))
      } catch (error) {
        if (isHttpError(error) && error.code === 'not-found') return null
        throw error
      }
    },
    async findCreatedItem(link, poutineTaskId, since) {
      // The project's items changed since the attempt (a create stamps `updated`), whatever the scope.
      const from = new Date(Date.parse(since) - createLookupMarginMs).toISOString()
      for (let cursor: string | undefined; ;) {
        const page = await http.json<{ items: MockItem[]; nextCursor?: string }>({ method: 'GET', path: `${projectPath(link)}/items`, query: { updatedSince: from, cursor, all: true } })
        const found = page.items.find((item) => item.externalRef === poutineTaskId)
        if (found) return toRemoteItem(link, found)
        if (!page.nextCursor) return null
        cursor = page.nextCursor
      }
    },
    async createItem(link, fields, poutineTaskId) {
      const item = await http.json<MockItem>({ method: 'POST', path: `${projectPath(link)}/items`, json: { ...toMockBody(link, fields), externalRef: poutineTaskId } })
      return toRemoteItem(link, item)
    },
    async updateItem(link, externalId, patch) {
      const current = patch.status !== undefined || patch.labels !== undefined ? await http.json<MockItem>({ method: 'GET', path: `/api/items/${encodeURIComponent(externalId)}` }) : null
      const item = await http.json<MockItem>({ method: 'PATCH', path: `/api/items/${encodeURIComponent(externalId)}`, idempotent: true, json: toMockBody(link, patch, current?.labels) })
      return toRemoteItem(link, item)
    },
    async archiveItem(link, externalId) {
      const item = await http.json<MockItem>({ method: 'POST', path: `/api/items/${encodeURIComponent(externalId)}/archive`, idempotent: true })
      return item ? toRemoteItem(link, item) : null
    },
    async unarchiveItem(link, externalId) {
      const item = await http.json<MockItem>({ method: 'POST', path: `/api/items/${encodeURIComponent(externalId)}/unarchive`, idempotent: true })
      return item ? toRemoteItem(link, item) : null
    },
  }
}
