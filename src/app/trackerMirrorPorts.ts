import { isTeamId } from '../domain/teams'
import { indexNotReadyMessage } from '../services/readModel/readFailures'
import { vaultPathForObject } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { PersonCandidate } from '../domain/personResolver'
import type { MirrorPersonLookup, MirrorTaskStore, MirrorTeamPort, MirrorTrackerAccountStore } from '../domain/trackerMirror/mirrorPorts'
import type { PersonRecord, TaskRecord } from '../domain/types'
import { normalizeEmail, normalizeEmailList } from '../domain/personEmail'
import { readListRows } from '../services/readModel/client/typedReads'
import { isReadModelUnavailableError, type ReadModelReader } from '../services/readModel/client/types'
import { recordObjectBase } from '../services/vaultObjectBaseRevisions'
import { readExistingVaultText } from '../services/vaultSaveBoundary'
import { unreadableFileError } from '../services/vaultFileRead'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, mutationFailure, throwIfMutationFailed } from './objectMutationCoordinator'
import { chooseByExactTitle, chosenReferenceId } from './referenceChoosing'
import { personNameMatchRows } from './personDirectory'
import { errorMessage } from '../domain/errors.ts'
import { compareCodePoints } from '../domain/compareCodePoints.ts'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { logRuntimeError } from '../services/logger'
import { uniqueSorted } from '../domain/uniqueSorted.ts'
import { nowDate } from '../domain/dateKeys'

/**
 * The app side of the tracker mirror's ports (src/domain/trackerMirror/mirrorPorts.ts):
 * tasks are found through the read model (never a vault scan), read in
 * full from disk, and written through the object mutation coordinator like
 * every other orchestrated save; people come from the person read model.
 */
export type AppMirrorPortDeps = {
  vaultPath: string
  /** The vault's read model (READ-7). */
  readModel: () => ReadModelReader
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  /** Absolute path → text (default: the vault save boundary's reader). */
  readVaultText?: (path: string) => Promise<string | null>
  listPageSize?: number
}

const defaultPageSize = 500
const readConcurrency = 16
const redirectBatchSize = 500

/** A read, or `fallback` when the read model is unavailable (no index loaded); a failed query throws. */
async function unavailableAs<T>(answer: Promise<T>, fallback: T): Promise<T> {
  try {
    return await answer
  } catch (error) {
    if (isReadModelUnavailableError(error)) return fallback
    throw error
  }
}

/** A person question's answer; an unavailable read model defers the run (READ-2: unknown is
 *  never "nobody", which would create a person over one the index can't see). */
async function answered<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer
  } catch (error) {
    if (isReadModelUnavailableError(error)) throw new Error(indexNotReadyMessage, { cause: error })
    throw error
  }
}

async function saveThroughCoordinator(deps: AppMirrorPortDeps, request: SaveObjectRequest) {
  const report = await deps.saveObjectMutation(request)
  throwIfMutationFailed(report)
}

export function createAppMirrorTaskStore(deps: AppMirrorPortDeps): MirrorTaskStore {
  const readText = deps.readVaultText ?? readExistingVaultText
  const readTaskText = async (id: string) => {
    const path = joinVaultPath(deps.vaultPath, vaultPathForObject('task', id))
    // null only when the file is absent; a file that can't be read or parsed throws (READ-2):
    // the engine would read "deleted" as "archive the tracker item and stop mirroring".
    const text = await readText(path)
    if (text === null) return null
    try {
      return { path, text, task: parseWorkspaceObjectForKind(text, 'task') as TaskRecord }
    } catch (error) {
      throw unreadableFileError(path, errorMessage(error))
    }
  }
  const readTask = async (id: string) => (await readTaskText(id))?.task ?? null
  // A listing leaves an unreadable task out; the engine meets it again through readTask, which
  // throws, so its pair is skipped for the run with an item error and nothing is written.
  const readListedTask = (id: string) => readTask(id).catch((error: unknown) => { logRuntimeError('vault.listed_task_read_failed', error); return null })
  return {
    async listProjectTasks(projectId) {
      const reader = deps.readModel()
      const requested = deps.listPageSize ?? defaultPageSize
      const ids: string[] = []
      for (let offset = 0; ;) {
        const result = await unavailableAs(readListRows(reader, { kind: 'task', filters: { projectId, archive: 'withArchived', status: 'all' }, page: { limit: requested, offset } }), null)
        if (!result) throw new Error(indexNotReadyMessage)
        if (result.error) throw new Error(result.error)
        ids.push(...result.rows.map((row) => row.id))
        // The read model caps a page (maxListPageRows) and reports that cap as page.limit.
        // Stop only when this page came back short of the cap, and advance by the rows
        // actually returned — a full capped page is not the end of the project.
        const pageLimit = Number.isFinite(result.page?.limit) ? result.page.limit : requested
        if (result.rows.length < pageLimit) break
        const step = result.rows.length
        if (step <= 0) break
        offset += step
      }
      const tasks: TaskRecord[] = []
      for (let start = 0; start < ids.length; start += readConcurrency) {
        const batch = await Promise.all(ids.slice(start, start + readConcurrency).map(readListedTask))
        tasks.push(...batch.filter((task): task is TaskRecord => task !== null && task.projectId === projectId))
      }
      return tasks
    },
    readTask,
    async createTask(task) {
      await saveThroughCoordinator(deps, saveObjectRequest('task', task, undefined, 'orchestrator'))
    },
    async patchTask(id, patch) {
      // Patch the task as it is on disk now and record that text as the save
      // base, so an edit landing in between is three-way merged, not lost
      // (same contract as vaultObjectPatch.ts).
      const current = await readTaskText(id)
      if (!current) throw new Error(`task ${id} no longer exists in the vault.`)
      recordObjectBase(current.path, current.text)
      await saveThroughCoordinator(deps, saveObjectRequest('task', { ...current.task, ...patch }, current.task, 'orchestrator'))
    },
  }
}

/**
 * Rewrites a person's `[external] trackerAccounts` (J2) from the person file as it is on disk
 * now, through the object mutation coordinator (the file decides the write, READ-3); no write
 * when nothing changes. Used by the mirror run and the Settings people mapping.
 */
export async function patchPersonTrackerAccounts(
  deps: Pick<AppMirrorPortDeps, 'vaultPath' | 'saveObjectMutation' | 'readVaultText'> & { now?: () => Date },
  personId: string,
  update: (keys: readonly string[]) => readonly string[],
): Promise<void> {
  const readText = deps.readVaultText ?? readExistingVaultText
  const path = joinVaultPath(deps.vaultPath, vaultPathForObject('person', personId))
  const text = await readText(path)
  if (text === null) throw new Error(`person ${personId} no longer exists in the vault.`)
  const person = parseWorkspaceObjectForKind(text, 'person') as PersonRecord
  const current = Array.isArray(person.external?.trackerAccounts) ? person.external.trackerAccounts.filter((key): key is string => typeof key === 'string') : []
  const before = [...current].sort(compareCodePoints)
  const next = uniqueSorted(update(current))
  if (next.length === before.length && next.every((key, index) => key === before[index])) return
  const { trackerAccounts: _previous, ...otherExternal } = person.external ?? {}
  const external = next.length > 0 ? { ...otherExternal, trackerAccounts: next } : otherExternal
  const updated: PersonRecord = { ...person, updatedAt: (deps.now ?? (() => nowDate()))().toISOString() }
  if (Object.keys(external).length > 0) updated.external = external
  else delete updated.external
  recordObjectBase(path, text)
  await saveThroughCoordinator(deps as AppMirrorPortDeps, saveObjectRequest('person', updated, person, 'orchestrator'))
}

/** The tracker accounts of one site, plus the people holding them (their merge survivors are prefetched). */
export type AppMirrorTrackerAccountStore = MirrorTrackerAccountStore & {
  /** Every person id an account was read for. */
  personIds: () => string[]
}

/**
 * Tracker accounts on people (`[external] trackerAccounts`, J2) for one
 * tracker site (`prefix` = mirrorTrackerAccountKey(link, '')): read once per
 * run from the person read model; `add` patches the person as it is on disk
 * through the object mutation coordinator, like patchTask.
 */
export async function createAppMirrorTrackerAccounts(deps: Pick<AppMirrorPortDeps, 'vaultPath' | 'readModel' | 'saveObjectMutation' | 'readVaultText'> & { now?: () => Date }, prefix: string): Promise<AppMirrorTrackerAccountStore> {
  const readText = deps.readVaultText ?? readExistingVaultText
  const byKey = new Map<string, string>()
  const byPerson = new Map<string, Set<string>>()
  const remember = (key: string, personId: string) => {
    if (!byKey.has(key)) byKey.set(key, personId)
    const keys = byPerson.get(personId) ?? new Set<string>()
    keys.add(key)
    byPerson.set(personId, keys)
  }
  for (const row of await answered(deps.readModel().query('personTrackerAccounts', { prefix }))) remember(row.account, row.personId)
  return {
    personIds: () => [...byPerson.keys()],
    personFor: (key) => byKey.get(key) ?? null,
    accountsOf: (personId) => [...(byPerson.get(personId) ?? [])].sort(compareCodePoints),
    async add(personId, key) {
      if (byPerson.get(personId)?.has(key)) return
      await patchPersonTrackerAccounts({ ...deps, readVaultText: readText }, personId, (keys) => [...keys, key])
      remember(key, personId)
    },
  }
}

/**
 * Creates the person the mirror minted (an email-born or tracker-account id), never over a
 * file: an absent file is created create-only, and a file already at that id (an email-born
 * person whose primary address changed, another device's create) is read and updated — its
 * emails and tracker accounts unioned with the mirror's, every other field kept (STORE-4,
 * READ-3). A create that loses a race to a new file is merged into that file once.
 */
export async function createAppMirrorPerson(deps: Pick<AppMirrorPortDeps, 'vaultPath' | 'saveObjectMutation' | 'readVaultText'>, person: PersonRecord) {
  const readText = deps.readVaultText ?? readExistingVaultText
  const path = joinVaultPath(deps.vaultPath, vaultPathForObject('person', person.id))
  for (let attempt = 0; ; attempt += 1) {
    const text = await readText(path)
    if (text === null) {
      const report = await deps.saveObjectMutation({ ...saveObjectRequest('person', person, undefined, 'orchestrator'), createOnly: true })
      const failed = mutationFailure(report)
      if (!failed) return
      if (attempt === 0 && await readText(path) !== null) continue
      throw new Error(failed.message)
    }
    const existing = parseWorkspaceObjectForKind(text, 'person') as PersonRecord
    const merged = mirrorPersonMergedInto(existing, person)
    if (!merged) return
    recordObjectBase(path, text)
    await saveThroughCoordinator(deps as AppMirrorPortDeps, saveObjectRequest('person', merged, existing, 'orchestrator'))
    return
  }
}

/** `existing` with the mirror's addresses and tracker accounts added; null when it holds them all. */
function mirrorPersonMergedInto(existing: PersonRecord, incoming: PersonRecord): PersonRecord | null {
  const emails = normalizeEmailList([...(existing.emails ?? []), ...(incoming.emails ?? [])])
  const accountsOf = (person: PersonRecord) => (Array.isArray(person.external?.trackerAccounts) ? person.external.trackerAccounts.filter((key): key is string => typeof key === 'string') : [])
  const accounts = uniqueSorted([...accountsOf(existing), ...accountsOf(incoming)])
  const sameEmails = emails.length === (existing.emails ?? []).length
  const sameAccounts = accounts.length === accountsOf(existing).length
  if (sameEmails && sameAccounts) return null
  const merged: PersonRecord = { ...existing, updatedAt: incoming.updatedAt }
  if (emails.length > 0) {
    merged.emails = emails
    merged.primaryEmail = existing.primaryEmail && emails.includes(existing.primaryEmail) ? existing.primaryEmail : emails[0]
  }
  if (!sameAccounts) merged.external = { ...(existing.external ?? {}), trackerAccounts: accounts }
  return merged
}

export type MirrorTeamPortDeps = {
  /** The vault's read model: a tracker team's name is looked up by exact title (bounded). */
  readModel: ReadModelReader
  /** External ↔ Poutine team refs a previous run matched (device-local
   *  cache; see createFileMirrorTeamMapStore in trackerMirrorFiles.ts). */
  knownExternalTeams?: () => Readonly<Record<string, { externalId: string; name?: string }>>
  /** Called when an external team is newly matched to a Poutine team, so the
   *  runtime can persist the mapping for the push direction of a later run. */
  onTeamMatched?: (teamId: string, external: { externalId: string; name?: string }) => void
}

/**
 * MirrorTeamPort over the team read model (T1; docs/tracker-mirror.md
 * "People and teams"). A tracker team is the one Poutine team whose title is exactly its
 * name (folded: case and accents ignored; an active team first, else an archived one),
 * through the choosing module's bounded exact-title lookup (`chooseByExactTitle`, KIND-3 /
 * READ-1) — there is no other identifier both sides share (people have email; teams
 * don't). A name no team or several teams hold is left unmapped: the mirror never creates a
 * Poutine team from a tracker group and never picks among same-name teams. A lookup the read
 * model can't answer rejects (READ-2), so the item waits instead of losing its team.
 *
 * The reverse direction (a Poutine team assignee -> a tracker ref to push)
 * only has an answer for a team a tracker actually listed — this run, or an
 * earlier one via `knownExternalTeams` — because no connector can look a
 * team up by name; a team never seen inbound is simply not pushed and stays
 * a Poutine-only assignee, exactly like a person with no email.
 */
export function createReadModelMirrorTeamPort(deps: MirrorTeamPortDeps): MirrorTeamPort {
  const learnedThisRun = new Map<string, { externalId: string; name?: string }>()
  // One answer per name for the run.
  const byName = new Map<string, Promise<string | null>>()
  const teamNamed = (name: string) => {
    const key = name.trim().toLowerCase()
    let answer = byName.get(key)
    if (!answer) {
      answer = (async () => {
        const choice = await chooseByExactTitle(deps.readModel, 'team', name)
        if (!choice) throw new Error(indexNotReadyMessage)
        return chosenReferenceId(choice) || null
      })()
      // A failed lookup is asked again on the next item.
      answer.catch(() => byName.delete(key))
      byName.set(key, answer)
    }
    return answer
  }
  return {
    isTeamId,
    async teamForExternal(_link, ref) {
      const name = (ref.name ?? '').trim()
      if (!name) return null
      const teamId = await teamNamed(name)
      if (!teamId) return null
      const external = { externalId: ref.externalId, ...(ref.name ? { name: ref.name } : {}) }
      learnedThisRun.set(teamId, external)
      deps.onTeamMatched?.(teamId, external)
      return teamId
    },
    externalForTeam(_link, teamId) {
      return learnedThisRun.get(teamId) ?? deps.knownExternalTeams?.()[teamId] ?? null
    },
  }
}

/** The mirror's person lookup over the read model, with the merge survivors of the ids it was asked to look up. */
export type ReadModelMirrorPersonLookup = MirrorPersonLookup & {
  /**
   * Looks up the merge survivors of these person ids (the read model's
   * `personRedirects`). `redirect` answers from them: the mirror's account
   * lookups are synchronous, so every id it may redirect — the run's task
   * assignees and the tracker accounts' people — is looked up before the run uses it.
   */
  prefetchRedirects: (ids: readonly string[]) => Promise<void>
}

/**
 * The mirror's person lookup over the person read model, one bounded query per question
 * (READ-1: never the whole person table): a person by id (`personCandidatesByIds`), an
 * address's holders (`personIdsForEmail`, by id like the email index), the name steps'
 * candidates (`personNameMatches`), and the redirects of the ids prefetched with
 * `prefetchRedirects`. Answers are kept for the run (one consistent answer per question;
 * the port itself knows the people the run creates). Without an index every question
 * throws, so the run is deferred (READ-2): an unknown answer never reads as "nobody", which
 * would create a person the index can't see.
 */
export function readModelMirrorPersonLookup(reader: ReadModelReader): ReadModelMirrorPersonLookup {
  const people = new Map<string, Promise<PersonCandidate | null>>()
  const holders = new Map<string, Promise<readonly PersonCandidate[]>>()
  const names = new Map<string, Promise<readonly PersonCandidate[]>>()
  const redirects = new Map<string, string | null>()
  const once = <T,>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>) => {
    const cached = cache.get(key)
    if (cached) return cached
    const loaded = load()
    cache.set(key, loaded)
    return loaded
  }
  const byIds = (ids: readonly string[]) => answered<PersonCandidate[]>(reader.query('personCandidatesByIds', { ids }))
  return {
    byId: (id) => once(people, id, async () => (await byIds([id])).find((person) => person.id === id) ?? null),
    byEmail: (email) => once(holders, normalizeEmail(email), async () => {
      const normalized = normalizeEmail(email)
      if (!normalized) return []
      const ids = await answered<string[]>(reader.query('personIdsForEmail', { email: normalized }))
      return ids.length > 0 ? byIds(ids) : []
    }),
    nameCandidates: (text) => once(names, text, async () => {
      return personNameMatchRows(await answered(reader.query('personNameMatches', { query: text })))
    }),
    redirect: (id) => redirects.get(id) ?? null,
    async prefetchRedirects(ids) {
      const missing = [...new Set(ids)].filter((id) => id && !redirects.has(id))
      for (let start = 0; start < missing.length; start += redirectBatchSize) {
        const batch = missing.slice(start, start + redirectBatchSize)
        const answer = await answered(reader.query('personRedirects', { ids: batch }))
        for (const id of batch) redirects.set(id, answer[id] ?? null)
      }
    },
  }
}

/**
 * The run's task store: every task it reads has its assignees' merge
 * survivors looked up first (`ReadModelMirrorPersonLookup.prefetchRedirects`),
 * so the people port's synchronous redirect knows a merged-away assignee.
 */
export function prefetchingMirrorTaskStore(store: MirrorTaskStore, directory: ReadModelMirrorPersonLookup): MirrorTaskStore {
  const prefetch = (tasks: readonly TaskRecord[]) => directory.prefetchRedirects(tasks.flatMap((task) => task.assignees ?? []).filter((id) => !isTeamId(id)))
  return {
    ...store,
    async listProjectTasks(projectId) {
      const tasks = await store.listProjectTasks(projectId)
      await prefetch(tasks)
      return tasks
    },
    async readTask(id) {
      const task = await store.readTask(id)
      if (task) await prefetch([task])
      return task
    },
  }
}

/**
 * Who made a task's latest change (the engine's `localChangeOwner`, docs/shared-vaults-design.md
 * "Tracker mirror in a shared vault"): the task file's latest commit, whose subject names the
 * device that saved it (`save: <os> [name] <deviceId> <time>`, shared/commit-message-format.json).
 * A file with no history, or a history this device can't read, counts as this device's own (the
 * one-device case pushes as before).
 */
export function createGitMirrorChangeOwner(options: {
  vaultPath: string
  localDeviceId: () => string
  history: ((root: string, path: string, request: { limit: number }) => Promise<{ ok: true; entries: Array<{ subject: string; committedAt: string }> } | { ok: false; reason: string }>) | undefined
}): (taskId: string) => Promise<{ own: boolean; changedAt?: Date }> {
  return async (taskId) => {
    const history = options.history
    const deviceId = options.localDeviceId()
    if (!history || !deviceId) return { own: true }
    const answer = await history(options.vaultPath, joinVaultPath(options.vaultPath, vaultPathForObject('task', taskId)), { limit: 1 }).catch((error: unknown) => { logRuntimeError('sync.task_history_read_failed', error); return null })
    const latest = answer?.ok ? answer.entries[0] : undefined
    if (!latest) return { own: true }
    const own = latest.subject.split(/\s+/u).includes(deviceId)
    const changedAt = new Date(latest.committedAt)
    return Number.isNaN(changedAt.getTime()) ? { own } : { own, changedAt }
  }
}
