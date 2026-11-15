import { urlOriginAndPath, trimTrailingUrlSlash } from '../baseUrl'
import { localDateKey } from '../dateKeys'
import { applyObjectSaveTransforms } from '../ruleAdapters'
import { normalizeEmail } from '../personEmail'
import { base32 } from '../base32'
import { sha256Bytes } from '../sha256'
import type { TaskRecord } from '../types'
import type { MirrorPeoplePort, MirrorTeamPort } from './mirrorPorts'
import type { MirrorAssignee, MirrorFieldName, MirrorFieldValues, MirrorLink, RemoteFieldValues, RemoteItem, TrackerConnector } from './mirrorTypes'
import { uniqueSorted } from '../uniqueSorted'

/**
 * Poutine task ↔ canonical mirror fields. Poutine tasks carry title
 * (`name`), status, assignees, due date, urgent and archived; description
 * and labels are tracker-only for now and never merged.
 */
const poutineMirrorFields: readonly MirrorFieldName[] = ['title', 'status', 'assignees', 'dueDate', 'urgent', 'archived']

/** The task TOML key a canonical field lives in (conflict inbox `field`). */
export function poutineFieldKey(field: MirrorFieldName): string {
  return field === 'title' ? 'name' : field
}

/** Fields both Poutine and the connector can hold. */
export function mergeableMirrorFields(connector: Pick<TrackerConnector, 'capabilities'>): MirrorFieldName[] {
  return poutineMirrorFields.filter((field) => connector.capabilities.fields.includes(field))
}

/** Deterministic id of the task imported from a tracker item — keyed by the
 *  tracker site and item, not the link — so a run that died after creating
 *  the task, or a link re-created after an unlink, adopts it instead of
 *  creating another. */
export function mirrorTaskIdForExternal(link: Pick<MirrorLink, 'tracker' | 'siteUrl'>, externalId: string): string {
  let site = trimTrailingUrlSlash(link.siteUrl.trim()).toLowerCase()
  try {
    site = urlOriginAndPath(new URL(link.siteUrl)).toLowerCase()
  } catch {
    // best-effort: a site URL that does not parse keeps the raw text
  }
  return `task_m${base32(sha256Bytes(`poutine.tracker-mirror.task-id.v1\n${link.tracker}\n${site}\n${externalId}`)).slice(0, 20)}`
}

function emailAssigneeToken(email: string): string {
  return `email:${normalizeEmail(email)}`
}

function teamAssigneeToken(teamId: string): string {
  return `team:${teamId}`
}

/** A tracker user known only by the tracker's id (its email is hidden and no
 *  Poutine person with an email holds the account). */
function accountAssigneeToken(externalId: string): string {
  return `account:${externalId}`
}

/** A tracker user no Poutine person holds yet, for trackers whose people are
 *  mapped by hand (`capabilities.unknownAccounts: 'mapping'`, GitLab): a
 *  tracker-only assignee — never a Poutine person, never dropped from the
 *  tracker, and carried on the Poutine side so the merge never reads its
 *  absence from the task as a removal. */
function unmappedAssigneeToken(externalId: string): string {
  return `unmapped:${externalId}`
}

export function isUnmappedAssigneeToken(token: string): boolean {
  return token.startsWith('unmapped:')
}

export type CanonicalLocalTask = {
  values: MirrorFieldValues
  /** Assignee ids the tracker cannot hold (no email, unmapped team); kept on pull. */
  unmirroredAssignees: string[]
}

export async function canonicalLocalTask(task: TaskRecord, deps: {
  people: MirrorPeoplePort
  teams: MirrorTeamPort
  link: MirrorLink
  teamsSupported: boolean
  /** The connector's limits (capabilities.maxPersonAssignees /
   *  maxTeamAssignees): later assignees stay Poutine-only. */
  maxPersonAssignees?: number
  maxTeamAssignees?: number
  /** The record's base assignees: its `unmapped:` tokens (tracker users the
   *  task cannot show) are carried as they are, after the task's own people,
   *  within the person limit. */
  baseAssignees?: readonly string[]
}): Promise<CanonicalLocalTask> {
  const tokens: string[] = []
  const unmirroredAssignees: string[] = []
  let peopleLeft = deps.maxPersonAssignees ?? Number.POSITIVE_INFINITY
  let teamsLeft = deps.maxTeamAssignees ?? Number.POSITIVE_INFINITY
  for (const id of task.assignees ?? []) {
    if (deps.teams.isTeamId(id)) {
      if (teamsLeft > 0 && deps.teamsSupported && deps.teams.externalForTeam(deps.link, id)) {
        tokens.push(teamAssigneeToken(id))
        teamsLeft -= 1
      } else unmirroredAssignees.push(id)
      continue
    }
    const email = await deps.people.emailForPerson(id)
    const account = email ? null : deps.people.accountForPerson?.(deps.link, id) ?? null
    // Past the tracker's person limit, a person stays Poutine-only (in task
    // order: the first mirrorable people are the ones the tracker holds).
    if (peopleLeft > 0 && (email || account)) {
      tokens.push(email ? emailAssigneeToken(email) : accountAssigneeToken(account ?? ''))
      peopleLeft -= 1
    } else unmirroredAssignees.push(id)
  }
  for (const token of deps.baseAssignees ?? []) {
    if (!isUnmappedAssigneeToken(token) || peopleLeft <= 0) continue
    tokens.push(token)
    peopleLeft -= 1
  }
  return {
    values: {
      title: task.name,
      status: task.status,
      assignees: uniqueSorted(tokens),
      dueDate: task.dueDate || null,
      urgent: task.urgent === true,
      archived: task.archived === true,
    },
    unmirroredAssignees,
  }
}

/** The canonical token for a tracker person: by email, else — when the
 *  people port keeps tracker accounts — by the email of the person holding
 *  the account, else by the account itself (or, with `unknownAccounts:
 *  'mapping'`, as an unmapped tracker user). Null when not mirrorable. */
async function remotePersonToken(assignee: Extract<MirrorAssignee, { kind: 'person' }>, deps: { people?: MirrorPeoplePort; link: MirrorLink; unknownAccounts?: 'mapping' }): Promise<string | null> {
  if (normalizeEmail(assignee.email)) return emailAssigneeToken(assignee.email ?? '')
  const people = deps.people
  if (!assignee.externalId) return null
  const personId = people?.personForAccount?.(deps.link, assignee.externalId) ?? null
  if (!personId) {
    if (deps.unknownAccounts === 'mapping') return unmappedAssigneeToken(assignee.externalId)
    if (!people?.personForAccount) return null
  }
  const email = personId ? await people?.emailForPerson(personId) : null
  return email ? emailAssigneeToken(email) : accountAssigneeToken(assignee.externalId)
}

export async function canonicalRemoteItem(item: RemoteItem, deps: { teams: MirrorTeamPort; link: MirrorLink; people?: MirrorPeoplePort; unknownAccounts?: 'mapping' }): Promise<MirrorFieldValues> {
  const tokens: string[] = []
  for (const assignee of item.fields.assignees ?? []) {
    if (assignee.kind === 'team') {
      const teamId = await deps.teams.teamForExternal(deps.link, assignee)
      if (teamId) tokens.push(teamAssigneeToken(teamId))
    } else {
      const token = await remotePersonToken(assignee, deps)
      if (token) tokens.push(token)
    }
  }
  // A field the listing left out stays undefined, so the merge skips it
  // instead of reading it as "cleared on the tracker".
  const values: MirrorFieldValues = { archived: item.archived }
  if (item.fields.assignees !== undefined) values.assignees = uniqueSorted(tokens)
  if (item.fields.title !== undefined) values.title = item.fields.title
  if (item.fields.status !== undefined) values.status = item.fields.status
  if (item.fields.dueDate !== undefined) values.dueDate = item.fields.dueDate || null
  if (item.fields.urgent !== undefined) values.urgent = item.fields.urgent
  return values
}

/** Canonical assignee tokens → tracker refs for a create/update. */
export async function remoteAssigneesFromTokens(tokens: readonly string[], deps: { teams: MirrorTeamPort; link: MirrorLink; people?: MirrorPeoplePort }): Promise<MirrorAssignee[]> {
  const assignees: MirrorAssignee[] = []
  for (const token of tokens) {
    if (token.startsWith('email:')) {
      const email = token.slice('email:'.length)
      const personId = deps.people?.accountForPerson ? await deps.people.findPersonByEmail(email) : null
      const account = personId ? deps.people?.accountForPerson?.(deps.link, personId) : null
      assignees.push({ kind: 'person', email, ...(account ? { externalId: account } : {}) })
    } else if (token.startsWith('account:')) assignees.push({ kind: 'person', externalId: token.slice('account:'.length) })
    else if (isUnmappedAssigneeToken(token)) assignees.push({ kind: 'person', externalId: token.slice('unmapped:'.length) })
    else if (token.startsWith('team:')) {
      const external = deps.teams.externalForTeam(deps.link, token.slice('team:'.length))
      if (external) assignees.push({ kind: 'team', ...external })
    }
  }
  return assignees
}

/** Canonical values → the connector's field shape (assignees as refs). */
export async function remoteFieldsFromCanonical(values: MirrorFieldValues, deps: { teams: MirrorTeamPort; link: MirrorLink; people?: MirrorPeoplePort }): Promise<RemoteFieldValues> {
  const { assignees, archived: _archived, ...rest } = values
  const fields: RemoteFieldValues = { ...rest }
  if (assignees !== undefined) fields.assignees = await remoteAssigneesFromTokens(assignees, deps)
  return fields
}

/** Canonical assignee tokens → Poutine ids (creating email-keyed people for
 *  unknown tracker users), plus the ids the tracker cannot hold (`keep`).
 *  With `mirroredFirst` (a tracker with assignee limits) the mirrored ones go
 *  first, so a one-assignee tracker keeps mirroring the same person. */
export async function poutineAssigneesFromTokens(
  tokens: readonly string[],
  deps: { people: MirrorPeoplePort; remoteAssignees?: readonly MirrorAssignee[]; keep?: readonly string[]; link?: MirrorLink; mirroredFirst?: boolean },
): Promise<string[]> {
  const ids: string[] = []
  const people = (deps.remoteAssignees ?? []).filter((assignee): assignee is Extract<MirrorAssignee, { kind: 'person' }> => assignee.kind === 'person')
  for (const token of tokens) {
    if (token.startsWith('team:')) {
      ids.push(token.slice('team:'.length))
      continue
    }
    // A tracker user no person holds: not a Poutine assignee (yet).
    if (isUnmappedAssigneeToken(token)) continue
    if (token.startsWith('account:')) {
      const externalId = token.slice('account:'.length)
      const known = people.find((assignee) => assignee.externalId === externalId)
      const id = await deps.people.personForAssignee(known ?? { kind: 'person', externalId }, deps.link)
      if (id) ids.push(id)
      continue
    }
    if (!token.startsWith('email:')) continue
    const email = token.slice('email:'.length)
    const known = people.find((assignee) => normalizeEmail(assignee.email) === email)
    const id = await deps.people.personForAssignee(known ?? { kind: 'person', email }, deps.link)
    if (id) ids.push(id)
  }
  // With a person limit the tracker's people go first, so they stay the
  // mirrored ones on the next run (canonicalLocalTask reads in task order).
  const keep = deps.keep ?? []
  return [...new Set(deps.mirroredFirst ? [...ids, ...keep] : [...keep, ...ids])]
}

/** The same, lookup only (no people created) — for conflict display values. */
export async function poutineAssigneesForDisplay(tokens: readonly string[], people: MirrorPeoplePort, link?: MirrorLink): Promise<string[]> {
  return Promise.all(tokens.map(async (token) => {
    if (token.startsWith('team:')) return token.slice('team:'.length)
    if (isUnmappedAssigneeToken(token)) return token.slice('unmapped:'.length)
    if (token.startsWith('account:')) {
      const externalId = token.slice('account:'.length)
      return (link ? people.personForAccount?.(link, externalId) : null) ?? externalId
    }
    const email = token.slice('email:'.length)
    return await people.findPersonByEmail(email) ?? email
  }))
}

/**
 * A canonical patch → a TaskRecord patch (updatedAt maintained; completedAt from the task save
 * transforms in kinds/task.kind.toml). The transforms run with no current user: a mirrored pull is
 * not a local edit, so `assignCurrentUserWhenInProgress` never assigns the runner's person to a
 * task the tracker left unassigned (it would then be pushed back to the tracker).
 */
export async function poutineTaskPatch(
  patch: MirrorFieldValues,
  task: TaskRecord,
  deps: { people: MirrorPeoplePort; remoteAssignees?: readonly MirrorAssignee[]; unmirroredAssignees: readonly string[]; now: Date; link?: MirrorLink; mirroredFirst?: boolean },
): Promise<Partial<TaskRecord>> {
  const next: Partial<TaskRecord> = { updatedAt: deps.now.toISOString() }
  if (patch.title !== undefined) next.name = patch.title
  if (patch.status !== undefined) {
    next.status = patch.status
    const transformed = applyObjectSaveTransforms('task', { ...task, status: patch.status }, { today: localDateKey(deps.now), currentUserId: '' })
    next.completedAt = transformed.completedAt || undefined
  }
  if (patch.dueDate !== undefined) next.dueDate = patch.dueDate ?? undefined
  if (patch.urgent !== undefined) next.urgent = patch.urgent
  if (patch.archived !== undefined) next.archived = patch.archived ? true : undefined
  if (patch.assignees !== undefined) {
    next.assignees = await poutineAssigneesFromTokens(patch.assignees, {
      people: deps.people,
      keep: deps.unmirroredAssignees,
      ...(deps.mirroredFirst ? { mirroredFirst: true } : {}),
      ...(deps.remoteAssignees ? { remoteAssignees: deps.remoteAssignees } : {}),
      ...(deps.link ? { link: deps.link } : {}),
    })
  }
  return next
}
