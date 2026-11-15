import type { TaskStatus } from '../types'

/**
 * Tracker mirror (PHASES-1-9-PLAN.md J1; design in docs/tracker-mirror.md):
 * bi-directional mirroring between the tasks of one Poutine project and the
 * issues/tasks of one external tracker project (Jira Cloud / Data Center,
 * Asana, GitLab). This module holds the tracker-agnostic vocabulary shared by
 * the engine, the connectors and the UI. Nothing here knows about a specific
 * tracker.
 */

/** Trackers with a connector. `mock` is the in-repo mock tracker server
 *  (src/test/mockTracker) used by tests and the development build. */
export type TrackerKind = 'jira' | 'asana' | 'gitlab' | 'mock'
export const trackerKinds: readonly TrackerKind[] = ['jira', 'asana', 'gitlab', 'mock']

/** Canonical, tracker-agnostic task fields the engine merges. Poutine keys
 *  map onto these (name → title) and each connector maps its own fields.
 *  `description` and `labels` exist for connectors; Poutine tasks do not have
 *  them yet, so they are only merged once both sides support them. */
export type MirrorFieldName = 'title' | 'status' | 'assignees' | 'dueDate' | 'urgent' | 'archived' | 'description' | 'labels'
export const mirrorFieldNames: readonly MirrorFieldName[] = ['title', 'status', 'assignees', 'dueDate', 'urgent', 'archived', 'description', 'labels']

/** Canonical values. `assignees` are sorted canonical tokens
 *  (`email:<normalized>`, `team:<poutine team id>`, `account:<tracker id>`
 *  for a tracker account on a person with no email, or `unmapped:<tracker id>`
 *  for a tracker user no Poutine person holds yet, for trackers whose people
 *  are mapped by hand — see `capabilities.unknownAccounts`); `dueDate` is a
 *  `YYYY-MM-DD` date or null. */
export type MirrorFieldValues = {
  title?: string
  status?: TaskStatus
  assignees?: string[]
  dueDate?: string | null
  urgent?: boolean
  archived?: boolean
  description?: string
  labels?: string[]
}

/** A person or team as a tracker reports it. People are matched by email
 *; `externalId` is the tracker's own id (Jira accountId,
 *  Asana gid) for trackers that hide emails.
 *  @notObjectKind `kind` is the tracker's assignee type (person or team), not a Poutine object kind */
export type MirrorAssignee =
  | { kind: 'person'; email?: string; externalId?: string; displayName?: string; handle?: string }
  | { kind: 'team'; externalId: string; name?: string }

/** Remote field values as a connector reads or writes them: canonical
 *  scalars, but assignees as tracker refs (the engine maps them to tokens). */
export type RemoteFieldValues = Omit<MirrorFieldValues, 'assignees' | 'archived'> & {
  assignees?: MirrorAssignee[]
}

/** One external issue/task, normalized by its connector. */
export type RemoteItem = {
  externalId: string
  /** Human key (Jira `ABC-12`), shown in the UI. */
  key?: string
  url?: string
  /** The tracker's own last-modified stamp (ISO instant). */
  updated: string
  /** The Poutine task id this item was created from, when the connector
   *  stored the marker on create (Jira entity property / Asana `external`).
   *  Lets a restarted run adopt an item instead of creating a duplicate. */
  poutineTaskId?: string
  archived: boolean
  fields: RemoteFieldValues
}

/** A link: one Poutine project ↔ one external project. Stored in the synced
 *  vault (`settings/tracker-mirror.json`); every device with a token for its site
 *  mirrors it, each with that person's own token (docs/shared-vaults-design.md). */
export type MirrorLink = {
  id: string
  tracker: TrackerKind
  /** Site origin, e.g. https://acme.atlassian.net or https://app.asana.com. */
  siteUrl: string
  /** Jira flavour, detected by the connector (serverInfo) and stored. */
  flavor?: 'cloud' | 'datacenter'
  external: {
    /** Jira project key, Asana project gid, mock project key. */
    projectKey: string
    projectName?: string
    /** Jira only: an optional JQL filter ANDed with the project. */
    jql?: string
  }
  poutineProjectId: string
  enabled: boolean
  /** Tracker status name → Poutine status (connector default when absent). */
  statusMap?: Record<string, TaskStatus>
  /** Connector-specific options (e.g. Jira priority names). */
  options?: Record<string, string | number | boolean | string[]>
  createdAt: string
}

export type ListItemsRequest = {
  /** Only items updated at or after this stamp (connectors that support
   *  incremental listing). Omitted = full listing, used to detect deletes. */
  since?: string
  cursor?: string
}

export type ListItemsPage = { items: RemoteItem[]; nextCursor?: string }

export type TrackerConnectorCapabilities = {
  /** Canonical fields this tracker can store. */
  fields: readonly MirrorFieldName[]
  /** Supports `ListItemsRequest.since`. */
  incremental: boolean
  /** Can assign items to teams. */
  teams: boolean
  /** Most people one item can hold (Asana and Jira: one assignee). Omitted =
   *  no limit. The engine mirrors the first mirrorable people of a task up to
   *  the limit and keeps the rest Poutine-only, so polling never churns and a
   *  tracker reassignment never drops the other Poutine assignees (J3,
   *  additive). */
  maxPersonAssignees?: number
  /** Most teams one item can hold (Jira: one team field). Same rule as
   *  `maxPersonAssignees`, for team assignees (J2, additive). */
  maxTeamAssignees?: number
  /** A tracker user listed without an email that no Poutine person holds
   *  (by tracker account): absent = the people port keeps a person keyed by
   *  the account (Jira); `'mapping'` = never create one — the user is mapped
   *  to a Poutine person by hand (Settings → Tracker mirror → People), and
   *  until then stays a tracker-only assignee (kept on the tracker, reported
   *  per item). The people port keeps tracker accounts for such trackers even
   *  without `accountForEmail` (GitLab, additive). */
  unknownAccounts?: 'mapping'
}

/** A person of the tracker project, for the people mapping UI. `externalId`
 *  is the tracker's own user id (the identifier stored on the Poutine
 *  person); `name` and `handle` are display only. */
export type TrackerProjectPerson = {
  externalId: string
  name: string
  handle?: string
  /** The token's own user. */
  isSelf?: boolean
}

/** What `describeProject` found: display details, plus what the link stores
 *  (a canonical project key, e.g. GitLab's numeric project id for a typed
 *  path, and connector options such as the server version). */
type TrackerProjectDescription = {
  projectName: string
  flavor?: MirrorLink['flavor']
  projectKey?: string
  options?: NonNullable<MirrorLink['options']>
}

/**
 * What a tracker connector implements (J2 Jira Cloud v3 + Data Center v2,
 * J3 Asana, and the mock connector). Connectors are stateless over a
 * transport (src/services/trackerMirror/trackerHttp.ts) that adds the site
 * origin and credentials in the Electron main process, so connectors never
 * see a token. Required behaviour:
 *
 * - `listItems` pages through every item of the link's scope INCLUDING
 *   archived/closed ones. An item a full listing leaves out is only a
 *   candidate for "deleted": the engine asks `getItem` (paging can shift and an
 *   item can leave the scope for a while).
 * - `getItem` reads one item by id wherever it is (in the link's filter or
 *   not); null only when the tracker answers "not found".
 * - `createItem` stores `poutineTaskId` as a marker on the item and returns
 *   it on later listings. It is sent once (never retried after a failure in
 *   transit: it may have landed).
 * - `findCreatedItem` finds the item a create for `poutineTaskId` made, by its
 *   marker, among the project's items created since `since` — ignoring the
 *   link's filter (a create whose answer was lost, or a run that died before
 *   saving its record). Null when there is none.
 * - `archiveItem` never hard-deletes (Jira: close or archive; Asana:
 *   complete and tag).
 * - Errors are HttpError (auth / rate-limited / not-found / http /
 *   network) so the engine can back off correctly.
 */
export interface TrackerConnector {
  readonly tracker: TrackerKind
  readonly capabilities: TrackerConnectorCapabilities
  /** Capabilities that depend on the link (GitLab: one assignee unless the
   *  link says the server allows several). Defaults to `capabilities`. */
  capabilitiesFor?(link: MirrorLink): TrackerConnectorCapabilities
  /** Checks access to the linked project and returns display details. */
  describeProject(link: MirrorLink): Promise<TrackerProjectDescription>
  listItems(link: MirrorLink, request: ListItemsRequest): Promise<ListItemsPage>
  createItem(link: MirrorLink, fields: RemoteFieldValues, poutineTaskId: string): Promise<RemoteItem>
  getItem(link: MirrorLink, externalId: string): Promise<RemoteItem | null>
  findCreatedItem(link: MirrorLink, poutineTaskId: string, since: string): Promise<RemoteItem | null>
  updateItem(link: MirrorLink, externalId: string, patch: RemoteFieldValues): Promise<RemoteItem>
  archiveItem(link: MirrorLink, externalId: string): Promise<RemoteItem | null>
  unarchiveItem(link: MirrorLink, externalId: string): Promise<RemoteItem | null>
  /** Trackers that may hide emails (Jira Cloud): the tracker's own id for the
   *  user with this exact email, or null. Lets the engine recognise a person
   *  the tracker lists by id only (docs/tracker-mirror.md "People"). */
  accountForEmail?(link: MirrorLink, email: string): Promise<string | null>
  /** The people of the linked project (GitLab: its members), for mapping
   *  tracker users to Poutine people by hand. */
  listPeople?(link: MirrorLink): Promise<TrackerProjectPerson[]>
}

/** The capabilities a run uses for `link`. */
export function connectorCapabilities(connector: Pick<TrackerConnector, 'capabilities' | 'capabilitiesFor'>, link: MirrorLink): TrackerConnectorCapabilities {
  return connector.capabilitiesFor?.(link) ?? connector.capabilities
}

/** Per-task mirror record (device-local, `.poutine/tracker-mirror/records/<linkId>.json`). */
export type MirrorRecord = {
  taskId: string
  externalId: string
  externalKey?: string
  /** The tracker's `updated` stamp when last synced. */
  remoteUpdated?: string
  /** Last-synced value per field (the three-way merge base). */
  base: MirrorFieldValues
  /** Same-field clashes waiting in the conflict inbox. */
  pending?: Partial<Record<MirrorFieldName, MirrorPendingClash>>
  /** The Poutine task was deleted or left the project: the remote item was
   *  archived and the pair is no longer mirrored. */
  localGone?: boolean
  /** The tracker answered "not found" for the item: the task was archived. A
   *  listing that shows the item again restores the pair (and the task). */
  remoteGone?: boolean
}

export type MirrorPendingClash = {
  conflictId: string
  local: MirrorFieldValues[MirrorFieldName]
  remote: MirrorFieldValues[MirrorFieldName]
}

export type MirrorRunCounts = {
  createdLocal: number
  createdRemote: number
  updatedLocal: number
  updatedRemote: number
  archivedLocal: number
  archivedRemote: number
  conflicts: number
}

export type MirrorRunSummary = {
  linkId: string
  startedAt: string
  finishedAt: string
  full: boolean
  counts: MirrorRunCounts
  /** Open same-field clashes after this run. */
  openConflicts: number
  /** Per-item problems that did not stop the run. */
  itemErrors: string[]
  /** Set when the run stopped early (auth, rate limit, network…). */
  error?: string
  errorCode?: string
  /** How long the tracker asked to wait (rate limits). */
  retryAfterMs?: number
  /** The next incremental `since`: the latest remote `updated` stamp seen,
   *  minus the run's duration and a margin, so an edit made on the tracker
   *  while the run was listing or writing is listed again next time. */
  remoteCursor?: string
}

export function emptyMirrorRunCounts(): MirrorRunCounts {
  return { createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 }
}

export function mirrorRunChangedSomething(summary: Pick<MirrorRunSummary, 'counts'>): boolean {
  return Object.values(summary.counts).some((value) => value > 0)
}

/**
 * Skipped occurrences on a tracker (S28; docs/tracker-mirror.md "Merge"): no
 * tracker has a skipped state, so a connector closes the item as done AND marks it with this
 * label (Asana: a tag of this name), and reads a finished item carrying it back as `skipped`.
 * The tracker then tells a skipped occurrence from a done one, and the status round-trips.
 */
export const trackerSkippedLabel = 'poutine-skipped'

export function isTrackerSkippedLabel(label: string | null | undefined): boolean {
  return (label ?? '').trim().toLowerCase() === trackerSkippedLabel
}

/** The tracker status a connector writes for `status`: a skipped occurrence is closed as done. */
export function trackerWriteStatus(status: TaskStatus): Exclude<TaskStatus, 'skipped'> {
  return status === 'skipped' ? 'done' : status
}

/** The Poutine status of a tracker item whose own status reads as `status`: a done item that
 *  carries the skipped label is skipped; on an unfinished item (reopened on the tracker) the
 *  label means nothing. */
export function trackerReadStatus(status: TaskStatus, labels: readonly string[]): TaskStatus {
  return status === 'done' && labels.some(isTrackerSkippedLabel) ? 'skipped' : status
}

/** `labels` without the skipped label, plus it when `status` is skipped. */
export function labelsForTrackerStatus(labels: readonly string[], status: TaskStatus): string[] {
  const kept = labels.filter((label) => !isTrackerSkippedLabel(label))
  return status === 'skipped' ? [...kept, trackerSkippedLabel] : kept
}
