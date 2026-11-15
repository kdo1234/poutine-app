import { isHttpError } from '../httpClient'
import { isRunStoppingTrackerError } from './trackerHttpError'
import { normalizeEmail } from '../personEmail'
import type { TaskRecord } from '../types'
import { buildMirrorClashConflict, trackerLabel, type MirrorPoutineFieldValue } from './mirrorConflicts'
import { mergeMirrorFields, mirrorValuesEqual } from './mirrorMerge'
import type { MirrorConflictInbox, MirrorCreateAttemptStore, MirrorPeoplePort, MirrorRecordStore, MirrorTaskStore, MirrorTeamPort } from './mirrorPorts'
import {
  canonicalLocalTask,
  canonicalRemoteItem,
  isUnmappedAssigneeToken,
  mergeableMirrorFields,
  mirrorTaskIdForExternal,
  poutineAssigneesForDisplay,
  poutineAssigneesFromTokens,
  poutineTaskPatch,
  remoteFieldsFromCanonical,
} from './mirrorPoutineFields'
import {
  connectorCapabilities,
  emptyMirrorRunCounts,
  type MirrorFieldName,
  type MirrorFieldValues,
  type MirrorLink,
  type MirrorRecord,
  type MirrorRunSummary,
  type RemoteItem,
  type TrackerConnector,
} from './mirrorTypes'
import { errorMessage } from '../errors'
import { recordWithDefaults } from '../newRecord'

/**
 * One mirror run for one link (docs/tracker-mirror.md "Run"):
 *
 * 1. list the tracker scope (full, or incremental from `since`);
 * 2. for each listed item: reconcile its record, adopt it (create marker or
 *    deterministic task id — a restarted run never duplicates; a task in
 *    another project is moved here only when no other link mirrors that
 *    project, else skipped — never archived), or import it as a new task;
 * 3. records not listed: on a full listing the item is read by id — the
 *    tracker answering "not found" archives the task, an item outside the
 *    scope keeps mirroring by its record; on an incremental listing the item
 *    is unchanged, so only a pair with a local edit reads the item before
 *    pushing (never a push over a tracker edit the listing missed);
 * 4. project tasks with no record → create them in the tracker (a create
 *    attempted earlier is first looked up by its marker).
 *
 * The next incremental cursor is the latest `updated` stamp listed minus the
 * run's duration and a margin (tracker clock, not this device's).
 *
 * Per field a three-way merge (mirrorMerge.ts); same-field clashes go to the
 * conflict inbox and stay untouched until resolved. Deletes archive on the
 * other side; nothing is ever hard-deleted. Idempotent: a run over unchanged
 * data writes nothing anywhere. Records are saved in batches and at the end;
 * a run that dies before saving is repaired by the next one.
 */
export type MirrorRunContext = {
  link: MirrorLink
  connector: TrackerConnector
  tasks: MirrorTaskStore
  people: MirrorPeoplePort
  teams: MirrorTeamPort
  inbox: MirrorConflictInbox
  records: MirrorRecordStore
  now: () => Date
  /** Incremental listing from this remote stamp; omitted = full listing. */
  since?: string
  /** Save records after this many changed records (default 25). */
  saveEvery?: number
  /** Poutine projects other links of this vault mirror: a task found by marker or
   *  deterministic id in one of them is never taken over (two links, one task). */
  otherLinkedProjectIds?: ReadonlySet<string>
  /** Device-local write-ahead log of creates (absent: creates are not looked up first). */
  createAttempts?: MirrorCreateAttemptStore
  /** Who made a task's latest local change (docs/shared-vaults-design.md "Tracker mirror in a
   *  shared vault"): every member's app mirrors the link with its own token, so each pushes the
   *  changes made on it, and another person's change only after `mirrorOthersChangeGraceMs`
   *  (their app may be offline). Absent: every local change is this device's. */
  localChangeOwner?: (taskId: string) => Promise<{ own: boolean; changedAt?: Date }>
}

/** How long a change another person made waits for their own app to push it. */
export const mirrorOthersChangeGraceMs = 10 * 60_000

/** How far before the run the next incremental listing starts (beyond the run's own length). */
export const mirrorCursorMarginMs = 60_000

type FieldValue = MirrorFieldValues[MirrorFieldName]

function pick(values: MirrorFieldValues, fields: readonly MirrorFieldName[]): MirrorFieldValues {
  const picked: MirrorFieldValues = {}
  for (const field of fields) {
    if (values[field] !== undefined) (picked as Record<string, unknown>)[field] = values[field]
  }
  return picked
}

function isEmpty(values: object) {
  return Object.keys(values).length === 0
}

function sortedRecords(records: readonly MirrorRecord[]) {
  return [...records].sort((a, b) => (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0))
}

/** Tracker accounts only for connectors that may hide emails (they offer
 *  `accountForEmail`, e.g. Jira, or map unknown accounts by hand, e.g.
 *  GitLab); other trackers mirror people by email only and write nothing
 *  extra on people. */
function peoplePortFor(connector: TrackerConnector, people: MirrorPeoplePort, unknownAccounts: 'mapping' | undefined): MirrorPeoplePort {
  if (connector.accountForEmail || unknownAccounts === 'mapping') return people
  return {
    emailForPerson: (id) => people.emailForPerson(id),
    findPersonByEmail: (email) => people.findPersonByEmail(email),
    personForAssignee: (assignee) => people.personForAssignee(assignee),
  }
}

export async function runMirrorLink(ctx: MirrorRunContext): Promise<MirrorRunSummary> {
  const { link, connector } = ctx
  const full = ctx.since === undefined
  const startedAt = ctx.now()
  const summary: MirrorRunSummary = {
    linkId: link.id,
    startedAt: startedAt.toISOString(),
    finishedAt: '',
    full,
    counts: emptyMirrorRunCounts(),
    openConflicts: 0,
    itemErrors: [],
  }
  const capabilities = connectorCapabilities(connector, link)
  const unknownAccounts = capabilities.unknownAccounts
  const peoplePort = peoplePortFor(connector, ctx.people, unknownAccounts)
  const fields = mergeableMirrorFields({ capabilities })
  const teamsSupported = capabilities.teams
  const maxPersonAssignees = capabilities.maxPersonAssignees
  const maxTeamAssignees = capabilities.maxTeamAssignees
  const assigneeLimits = maxPersonAssignees !== undefined || maxTeamAssignees !== undefined
  let records: MirrorRecord[]
  try {
    records = await ctx.records.load(link.id)
  } catch (error) {
    // Unknown records are not "no records": every task would be created on the
    // tracker again. Stop the run before anything is written (READ-2).
    summary.error = `The mirror records could not be read, so the run was stopped: ${errorMessage(error)}`
    summary.errorCode = 'error'
    summary.finishedAt = ctx.now().toISOString()
    return summary
  }
  const byExternal = new Map(records.map((record) => [record.externalId, record]))
  const byTask = new Map(records.map((record) => [record.taskId, record]))
  let dirty = false
  let changedSinceSave = 0
  const saveEvery = ctx.saveEvery ?? 25

  const save = async () => {
    if (!dirty) return
    await ctx.records.save(link.id, sortedRecords(records))
    dirty = false
    changedSinceSave = 0
  }
  const markDirty = async () => {
    dirty = true
    changedSinceSave += 1
    if (changedSinceSave >= saveEvery) await save()
  }
  const addRecord = async (record: MirrorRecord) => {
    records.push(record)
    byExternal.set(record.externalId, record)
    byTask.set(record.taskId, record)
    await markDirty()
  }

  let localTasks = new Map<string, TaskRecord>()
  let openConflictIds = new Set<string>()
  const localFor = (task: TaskRecord, base?: MirrorFieldValues) => canonicalLocalTask(task, {
    people: peoplePort,
    teams: ctx.teams,
    link,
    teamsSupported,
    ...(maxPersonAssignees !== undefined ? { maxPersonAssignees } : {}),
    ...(maxTeamAssignees !== undefined ? { maxTeamAssignees } : {}),
    ...(base?.assignees ? { baseAssignees: base.assignees } : {}),
  })
  const remoteFor = (item: RemoteItem) => canonicalRemoteItem(item, { teams: ctx.teams, link, people: peoplePort, ...(unknownAccounts ? { unknownAccounts } : {}) })

  // Trackers whose people are mapped by hand: a tracker user no Poutine
  // person holds stays a tracker-only assignee; report it once per item when
  // it first shows up (the mapping UI lists them for good).
  const reportUnmapped = (item: RemoteItem, remote: MirrorFieldValues, base: MirrorFieldValues | undefined) => {
    const known = new Set(base?.assignees ?? [])
    for (const token of remote.assignees ?? []) {
      if (!isUnmappedAssigneeToken(token) || known.has(token)) continue
      const externalId = token.slice('unmapped:'.length)
      const assignee = item.fields.assignees?.find((candidate) => candidate.kind === 'person' && candidate.externalId === externalId)
      const name = assignee?.kind === 'person' ? assignee.displayName : undefined
      const handle = assignee?.kind === 'person' && assignee.handle ? `@${assignee.handle}` : undefined
      const who = name && handle ? `${name} (${handle})` : name ?? handle ?? `#${externalId}`
      summary.itemErrors.push(`${item.key ?? item.externalId}: ${trackerLabel(link.tracker)} user ${who} is not mapped to a Poutine person, so the task does not show them (map them under Settings → Tracker mirror → People); the other fields were synced.`)
    }
  }
  const remoteFields = (values: MirrorFieldValues) => remoteFieldsFromCanonical(values, { teams: ctx.teams, link, people: peoplePort })

  // Tracker accounts (trackers that may hide emails, e.g. Jira Cloud): an
  // account seen next to an email is remembered on that email's person, so
  // a later listing that shows only the account still maps to the person.
  const learnAccounts = async (item: RemoteItem | null | undefined) => {
    const remember = peoplePort.rememberAccount
    if (!item || !remember) return
    for (const assignee of item.fields.assignees ?? []) {
      if (assignee.kind !== 'person' || !assignee.externalId) continue
      const personId = await peoplePort.findPersonByEmail(normalizeEmail(assignee.email))
      if (personId) await remember(link, personId, assignee.externalId)
    }
  }

  // An account listed without an email and not yet on any person: ask the
  // tracker for the accounts of likely people (same first name, or assigned
  // in this project) by their email, and remember every exact match —
  // matching stays by email; names only pick whom to ask.
  const resolveHiddenAccounts = async (listed: readonly RemoteItem[]) => {
    const people = peoplePort
    const accountForEmail = connector.accountForEmail?.bind(connector)
    const { personForAccount, rememberAccount } = people
    if (!accountForEmail || !personForAccount || !rememberAccount) return
    const unknown = new Map<string, string>()
    for (const item of listed) {
      for (const assignee of item.fields.assignees ?? []) {
        if (assignee.kind === 'person' && assignee.externalId && !normalizeEmail(assignee.email) && !personForAccount(link, assignee.externalId)) {
          unknown.set(assignee.externalId, assignee.displayName ?? '')
        }
      }
    }
    if (unknown.size === 0) return
    const projectPeople = [...localTasks.values()].flatMap((task) => task.assignees ?? []).filter((id) => !ctx.teams.isTeamId(id))
    const asked = new Set<string>()
    for (const [externalId, displayName] of unknown) {
      if (personForAccount(link, externalId)) continue
      const candidates = [...(displayName && people.peopleNamed ? await people.peopleNamed(displayName) : []), ...projectPeople]
      for (const personId of candidates) {
        if (asked.has(personId)) continue
        asked.add(personId)
        if (people.accountForPerson?.(link, personId)) continue
        const email = await people.emailForPerson(personId)
        if (!email) continue
        const account = await accountForEmail(link, email)
        if (account) await rememberAccount(link, personId, account)
        if (account === externalId) break
      }
    }
  }

  const findTask = async (id: string): Promise<TaskRecord | null> => {
    const listed = localTasks.get(id)
    if (listed) return listed
    const found = await ctx.tasks.readTask(id)
    return found && found.projectId === link.poutineProjectId ? found : null
  }

  const archiveLocal = async (taskId: string) => {
    const task = await findTask(taskId)
    if (!task || task.archived) return
    await ctx.tasks.patchTask(taskId, { archived: true, updatedAt: ctx.now().toISOString() })
    localTasks.set(taskId, { ...task, archived: true })
    summary.counts.archivedLocal += 1
  }

  const markRemoteGone = async (record: MirrorRecord) => {
    await archiveLocal(record.taskId)
    record.remoteGone = true
    record.base = { ...record.base, archived: true }
    delete record.pending
    await markDirty()
  }

  const poutineValue = async (field: MirrorFieldName, value: FieldValue | null | undefined, create: boolean, item?: RemoteItem): Promise<MirrorPoutineFieldValue> => {
    if (field !== 'assignees' || !Array.isArray(value)) return value
    return create
      ? poutineAssigneesFromTokens(value, { people: peoplePort, link, ...(item ? { remoteAssignees: item.fields.assignees ?? [] } : {}) })
      : poutineAssigneesForDisplay(value, peoplePort, link)
  }

  // A local edit, or a clash resolved since the last run: reconciling would push.
  const wouldPush = async (record: MirrorRecord, task: TaskRecord) => {
    const local = (await localFor(task, record.base)).values
    for (const field of fields) {
      const pending = record.pending?.[field]
      if (pending) {
        if (!openConflictIds.has(pending.conflictId)) return true
        continue
      }
      if (record.base[field] !== undefined && local[field] !== undefined && !mirrorValuesEqual(local[field], record.base[field])) return true
    }
    return false
  }

  // Another person's local change waits for their own app (and token) to push it.
  const waitsForItsAuthor = async (taskId: string): Promise<boolean> => {
    if (!ctx.localChangeOwner) return false
    const owner = await ctx.localChangeOwner(taskId)
    if (owner.own) return false
    return !owner.changedAt || ctx.now().getTime() - owner.changedAt.getTime() < mirrorOthersChangeGraceMs
  }

  const reconcile = async (record: MirrorRecord, item: RemoteItem | null): Promise<void> => {
    if (record.localGone) {
      // A delete undone: the task is back, so the pair is mirrored again. The item the delete archived is
      // unarchived first: the merge pulls a tracker archive onto the task, never the other way.
      if (!(await findTask(record.taskId))) return
      delete record.localGone
      let back: RemoteItem | null = item
      try {
        if (!item || item.archived) back = (await connector.unarchiveItem(link, record.externalId)) ?? item
      } catch (error) {
        if (!(isHttpError(error) && error.code === 'not-found')) throw error
        await markRemoteGone(record)
        return
      }
      if (back) record.remoteUpdated = back.updated
      record.base = { ...record.base, archived: false }
      await markDirty()
      return reconcile(record, back)
    }
    if (!item && record.remoteGone) return
    const task = await findTask(record.taskId)
    // The pair waits this run, record unchanged, so the next run decides again.
    if (task && await wouldPush(record, task) && await waitsForItsAuthor(task.id)) return
    if (!item && task && await wouldPush(record, task)) {
      // Unlisted on an incremental run, but the item may still have changed (an edit the
      // cursor missed): read it before pushing anything over it.
      const fetched = await connector.getItem(link, record.externalId)
      if (fetched) await reconcile(record, fetched)
      else await markRemoteGone(record)
      return
    }
    const before = JSON.stringify(record)
    if (item && record.remoteGone) {
      delete record.remoteGone
      // The tracker shows the item again: restore the pair. The task the mirror archived
      // when the item went missing comes back (never an archive pushed to the tracker).
      if (task && !item.archived && task.archived && record.base.archived === true) {
        const patch = { archived: false, updatedAt: ctx.now().toISOString() }
        await ctx.tasks.patchTask(record.taskId, patch)
        task.archived = false
        localTasks.set(record.taskId, { ...task, ...patch })
        summary.counts.updatedLocal += 1
      }
      if (!item.archived) record.base = { ...record.base, archived: false }
    }
    if (!task) {
      // Deleted in Poutine, or moved out of the linked project: archive the
      // tracker item (never delete it) and stop mirroring the pair.
      const remoteArchived = item ? item.archived : record.base.archived === true
      if (!remoteArchived) {
        try {
          const archived = await connector.archiveItem(link, record.externalId)
          if (archived) record.remoteUpdated = archived.updated
          summary.counts.archivedRemote += 1
        } catch (error) {
          if (!(isHttpError(error) && error.code === 'not-found')) throw error
        }
      }
      record.localGone = true
      delete record.pending
      await markDirty()
      return
    }

    // remote before local: a team (or anything else a MirrorTeamPort learns
    // only by seeing it on the tracker) must be known before canonicalLocalTask
    // asks externalForTeam, or this item's own remote data would look like an
    // unmirrored local change and get pushed as a spurious update every run.
    const remote: MirrorFieldValues = item ? await remoteFor(item) : { ...record.base }
    if (item && unknownAccounts) reportUnmapped(item, remote, record.base)
    if (!item) {
      for (const [field, pending] of Object.entries(record.pending ?? {})) {
        if (pending) (remote as Record<string, unknown>)[field] = pending.remote
      }
    }
    const local = await localFor(task, record.base)
    const base: MirrorFieldValues = { ...record.base }
    const mergeFields: MirrorFieldName[] = []
    for (const field of fields) {
      if (remote[field] === undefined) continue
      const pending = record.pending?.[field]
      if (pending) {
        if (openConflictIds.has(pending.conflictId)) {
          if (item && !mirrorValuesEqual(remote[field], pending.remote)) {
            // The tracker changed again: refresh the open clash's remote side.
            await ctx.inbox.record(buildMirrorClashConflict({
              link,
              taskId: record.taskId,
              field,
              base: await poutineValue(field, base[field], false),
              local: field === 'assignees' ? task.assignees : await poutineValue(field, local.values[field], false),
              remote: await poutineValue(field, remote[field], true, item),
              detectedAt: ctx.now(),
            }))
            pending.remote = remote[field] ?? null
          }
          continue
        }
        // Resolved in the inbox: the tracker value at clash time becomes the
        // base, so "keep remote" settles and "keep local" pushes.
        ;(base as Record<string, unknown>)[field] = pending.remote
        delete record.pending?.[field]
      }
      mergeFields.push(field)
    }
    if (record.pending && isEmpty(record.pending)) delete record.pending

    const result = mergeMirrorFields({ fields: mergeFields, base, local: local.values, remote })

    for (const field of result.clashes) {
      const conflict = buildMirrorClashConflict({
        link,
        taskId: record.taskId,
        field,
        base: await poutineValue(field, base[field], false),
        local: field === 'assignees' ? task.assignees : await poutineValue(field, local.values[field], false),
        remote: await poutineValue(field, remote[field], true, item ?? undefined),
        detectedAt: ctx.now(),
      })
      await ctx.inbox.record(conflict)
      openConflictIds.add(conflict.id)
      record.pending = { ...(record.pending ?? {}), [field]: { conflictId: conflict.id, local: local.values[field] ?? null, remote: remote[field] ?? null } }
      summary.counts.conflicts += 1
    }

    if (!isEmpty(result.localPatch)) {
      const patch = await poutineTaskPatch(result.localPatch, task, {
        people: peoplePort,
        unmirroredAssignees: local.unmirroredAssignees,
        now: ctx.now(),
        link,
        ...(assigneeLimits ? { mirroredFirst: true } : {}),
        ...(item ? { remoteAssignees: item.fields.assignees ?? [] } : {}),
      })
      await ctx.tasks.patchTask(record.taskId, patch)
      localTasks.set(record.taskId, { ...task, ...patch })
      const { archived, ...others } = result.localPatch
      if (archived === true) summary.counts.archivedLocal += 1
      if (!isEmpty(others) || archived === false) summary.counts.updatedLocal += 1
    }

    if (item) record.remoteUpdated = item.updated
    if (item?.key) record.externalKey = item.key
    if (!isEmpty(result.remotePatch)) {
      const { archived, ...others } = result.remotePatch
      try {
        if (!isEmpty(others)) {
          const updated = await connector.updateItem(link, record.externalId, await remoteFields(others))
          await learnAccounts(updated)
          record.remoteUpdated = updated.updated
          summary.counts.updatedRemote += 1
        }
        if (archived !== undefined) {
          const changed = archived ? await connector.archiveItem(link, record.externalId) : await connector.unarchiveItem(link, record.externalId)
          if (changed) record.remoteUpdated = changed.updated
          if (archived) summary.counts.archivedRemote += 1
          else summary.counts.updatedRemote += 1
        }
      } catch (error) {
        if (isHttpError(error) && error.code === 'not-found') {
          await markRemoteGone(record)
          return
        }
        throw error
      }
    }
    record.base = pick(result.nextBase, fields)
    if (JSON.stringify(record) !== before) await markDirty()
  }

  /**
   * A task this item may already belong to (its marker, or the deterministic id a run that
   * died before saving gave it): in the linked project → adopt; in another project → moved
   * here when no other link of the vault mirrors that project, else skipped with an item
   * error. Never archived: a task this link has not mirrored yet is not "deleted" here.
   */
  const claim = async (item: RemoteItem, task: TaskRecord): Promise<boolean> => {
    if (task.projectId === link.poutineProjectId) return true
    if (item.archived) return false
    if (task.projectId && ctx.otherLinkedProjectIds?.has(task.projectId)) {
      summary.itemErrors.push(`${item.key ?? item.externalId}: its Poutine task ${task.id} is in a project another tracker link mirrors; skipped (two links share this tracker item — unlink one).`)
      return false
    }
    const patch = { projectId: link.poutineProjectId, updatedAt: ctx.now().toISOString() }
    await ctx.tasks.patchTask(task.id, patch)
    localTasks.set(task.id, { ...task, ...patch })
    summary.counts.updatedLocal += 1
    return true
  }

  const adopt = async (item: RemoteItem, taskId: string) => {
    const remote = await remoteFor(item)
    const record: MirrorRecord = { taskId, externalId: item.externalId, ...(item.key ? { externalKey: item.key } : {}), remoteUpdated: item.updated, base: pick(remote, fields) }
    await addRecord(record)
    await reconcile(record, item)
  }

  const importOrAdopt = async (item: RemoteItem) => {
    const marker = item.poutineTaskId
    if (marker) {
      if (byTask.has(marker)) {
        summary.itemErrors.push(`${item.key ?? item.externalId}: another tracker item is already linked to ${marker}; skipped.`)
        return
      }
      // Created from this task by a run that died before saving its record. A marker that
      // names no task of this vault is another vault's (or of a task deleted since): the item
      // is imported like any other, never read as "deleted here".
      const marked = localTasks.get(marker) ?? await ctx.tasks.readTask(marker)
      if (marked) {
        if (await claim(item, marked)) await adopt(item, marker)
        return
      }
    }
    const taskId = mirrorTaskIdForExternal(link, item.externalId)
    if (byTask.has(taskId)) {
      summary.itemErrors.push(`${item.key ?? item.externalId}: another tracker item is already linked to ${taskId}; skipped.`)
      return
    }
    const existing = localTasks.get(taskId) ?? await ctx.tasks.readTask(taskId)
    if (existing) {
      // Imported by a run that died before saving its record, or by an earlier link.
      if (await claim(item, existing)) await adopt(item, taskId)
      return
    }
    if (item.archived) return
    const remote = await remoteFor(item)
    if (unknownAccounts) reportUnmapped(item, remote, undefined)
    const at = ctx.now()
    const assignees = await poutineAssigneesFromTokens(remote.assignees ?? [], { people: peoplePort, link, remoteAssignees: item.fields.assignees ?? [] })
    const status = remote.status ?? 'new'
    const task: TaskRecord = recordWithDefaults('task', {
      id: taskId,
      name: remote.title ?? item.key ?? item.externalId,
      status,
      assignees,
      urgent: remote.urgent === true,
      projectId: link.poutineProjectId,
      createdAt: at.toISOString(),
      updatedAt: at.toISOString(),
      ...(remote.dueDate ? { dueDate: remote.dueDate } : {}),
    })
    if (status === 'done') {
      const patch = await poutineTaskPatch({ status }, task, { people: peoplePort, unmirroredAssignees: [], now: at })
      task.completedAt = patch.completedAt
    }
    await ctx.tasks.createTask(task)
    localTasks.set(taskId, task)
    summary.counts.createdLocal += 1
    await addRecord({ taskId, externalId: item.externalId, ...(item.key ? { externalKey: item.key } : {}), remoteUpdated: item.updated, base: pick(remote, fields) })
  }

  // Creates attempted on an earlier run (or this one) that have no record yet.
  let attempts: Record<string, string> = {}
  let attemptsLoaded = false
  let attemptsDirty = false

  const createRemote = async (task: TaskRecord) => {
    const attemptedAt = attempts[task.id]
    if (attemptedAt) {
      // A create sent before may have landed (its answer lost, or the run died before
      // saving the record): look for it by marker before sending another.
      const found = await connector.findCreatedItem(link, task.id, attemptedAt)
      if (found) {
        await adopt(found, task.id)
        return
      }
    }
    const local = (await localFor(task)).values
    const values = pick(local, fields.filter((field) => field !== 'archived'))
    const created = await connector.createItem(link, await remoteFields(values), task.id)
    await learnAccounts(created)
    summary.counts.createdRemote += 1
    await addRecord({ taskId: task.id, externalId: created.externalId, ...(created.key ? { externalKey: created.key } : {}), remoteUpdated: created.updated, base: pick({ ...local, archived: false }, fields) })
  }

  const guard = async (label: string, action: () => Promise<void>) => {
    try {
      await action()
    } catch (error) {
      if (isRunStoppingTrackerError(error)) throw error
      summary.itemErrors.push(`${label}: ${errorMessage(error)}`)
    }
  }

  try {
    const items: RemoteItem[] = []
    let cursor: string | undefined
    do {
      const page = await connector.listItems(link, { ...(ctx.since ? { since: ctx.since } : {}), ...(cursor ? { cursor } : {}) })
      items.push(...page.items)
      cursor = page.nextCursor
    } while (cursor)
    const latestListed = items.reduce<string | undefined>((latest, item) => (!latest || item.updated > latest ? item.updated : latest), undefined)

    localTasks = new Map((await ctx.tasks.listProjectTasks(link.poutineProjectId)).map((task) => [task.id, task]))
    openConflictIds = await ctx.inbox.openConflictIds()
    await guard('tracker accounts', () => resolveHiddenAccounts(items))

    const listed = new Set<string>()
    for (const item of items) {
      if (listed.has(item.externalId)) continue
      listed.add(item.externalId)
      await guard(item.key ?? item.externalId, async () => {
        await learnAccounts(item)
        const record = byExternal.get(item.externalId)
        if (record) await reconcile(record, item)
        else await importOrAdopt(item)
      })
    }

    for (const record of [...records]) {
      if (listed.has(record.externalId) || record.localGone) continue
      await guard(record.externalKey ?? record.externalId, async () => {
        if (!full) {
          await reconcile(record, null)
          return
        }
        if (record.remoteGone) return
        // Not listed: deleted, out of the scope for now, or skipped by shifting pages. Only
        // the tracker's "not found" archives the task; an item outside the scope keeps
        // mirroring by its record.
        const item = await connector.getItem(link, record.externalId)
        if (item) await reconcile(record, item)
        else await markRemoteGone(record)
      })
    }

    const toCreate: TaskRecord[] = []
    for (const task of localTasks.values()) {
      if (byTask.has(task.id) || task.archived) continue
      // Another person's new task: their app creates its item; this one only after the grace period.
      if (await waitsForItsAuthor(task.id)) continue
      toCreate.push(task)
    }
    if (toCreate.length > 0 && ctx.createAttempts) {
      try {
        attempts = { ...await ctx.createAttempts.load(link.id) }
        attemptsLoaded = true
      } catch (error) {
        // Unknown earlier creates: creating now could duplicate them (READ-2).
        summary.itemErrors.push(`No task was created in ${trackerLabel(link.tracker)} this run: the creates in flight could not be read (${errorMessage(error)}).`)
      }
      if (attemptsLoaded) {
        // Write-ahead: every create of this run is on file before the first one is sent.
        for (const task of toCreate) {
          if (attempts[task.id]) continue
          attempts[task.id] = startedAt.toISOString()
          attemptsDirty = true
        }
        if (attemptsDirty) await ctx.createAttempts.save(link.id, attempts)
        attemptsDirty = false
      }
    }
    if (!ctx.createAttempts || attemptsLoaded) {
      for (const task of toCreate) {
        if (byTask.has(task.id)) continue
        await guard(task.name || task.id, () => createRemote(task))
      }
    }

    if (latestListed) {
      // Tracker clock: the latest stamp listed, less this run's length (an edit made while the
      // run listed or wrote is listed again next time) and a margin.
      const runMs = Math.max(0, ctx.now().getTime() - startedAt.getTime())
      const cursor = new Date(Date.parse(latestListed) - runMs - mirrorCursorMarginMs).toISOString()
      summary.remoteCursor = ctx.since && cursor < ctx.since ? ctx.since : cursor
    } else if (ctx.since) {
      summary.remoteCursor = ctx.since
    }
  } catch (error) {
    summary.error = errorMessage(error)
    summary.errorCode = isHttpError(error) ? error.code : 'error'
    if (isHttpError(error) && error.retryAfterMs !== undefined) summary.retryAfterMs = error.retryAfterMs
    delete summary.remoteCursor
  } finally {
    let saved = false
    try {
      await save()
      saved = true
    } catch (error) {
      summary.error ??= `Unable to save the mirror records: ${errorMessage(error)}`
      summary.errorCode ??= 'error'
    }
    // A create is settled once its record is on disk.
    if (saved && attemptsLoaded && ctx.createAttempts) {
      for (const taskId of Object.keys(attempts)) {
        if (!byTask.has(taskId)) continue
        delete attempts[taskId]
        attemptsDirty = true
      }
      if (attemptsDirty) {
        try {
          await ctx.createAttempts.save(link.id, attempts)
        } catch (error) {
          summary.error ??= `Unable to save the mirror create attempts: ${errorMessage(error)}`
          summary.errorCode ??= 'error'
        }
      }
    }
  }
  summary.openConflicts = records.reduce((count, record) => count + Object.keys(record.pending ?? {}).length, 0)
  summary.finishedAt = ctx.now().toISOString()
  return summary
}
