import { emailBornPersonId } from '../personEmailBornId'
import { normalizeEmail } from '../personEmail'
import { personDirectoryFromCandidates, resolvePersonReference, type PersonCandidate, type PersonDirectory } from '../personResolver'
import type { PersonRecord, TaskRecord } from '../types'
import type { MirrorClashConflict } from './mirrorClashConflict'
import { mirrorTrackerAccountFromKey, mirrorTrackerAccountKey } from './mirrorLinks'
import { trackerAccountPersonId } from './mirrorPersonIds'
import type { MirrorAssignee, MirrorLink, MirrorRecord } from './mirrorTypes'
import { recordWithDefaults } from '../newRecord'

/**
 * The engine's view of the app (docs/tracker-mirror.md "Ports"). The engine
 * is pure over these; the app backs them with the read model, the object
 * mutation coordinator and the conflict inbox file (src/app/trackerMirrorRuntime.ts),
 * tests with in-memory maps.
 */
export interface MirrorTaskStore {
  /** Tasks whose `projectId` is the linked project, archived ones included. */
  listProjectTasks(projectId: string): Promise<TaskRecord[]>
  /** One task wherever it lives; null only once its file is absent. Throws when the file
   *  exists but can't be read or parsed (READ-2: never "deleted"). */
  readTask(id: string): Promise<TaskRecord | null>
  createTask(task: TaskRecord): Promise<void>
  /** Field patch applied to the task as it is on disk now. */
  patchTask(id: string, patch: Partial<TaskRecord>): Promise<void>
}

export interface MirrorPeoplePort {
  /** The person's email for the tracker, or null (not mirrorable). */
  emailForPerson(personId: string): Promise<string | null>
  /** An existing person with this email (H1 resolver), without creating one. */
  findPersonByEmail(email: string): Promise<string | null>
  /** The person for a tracker user: resolved by email, or created as an
   *  email-keyed person. Without an email (a tracker that hides it) and
   *  with `link`, a port that keeps tracker accounts resolves the user's
   *  account id, or creates a person keyed by that account. Null otherwise. */
  personForAssignee(assignee: Extract<MirrorAssignee, { kind: 'person' }>, link?: MirrorLink): Promise<string | null>
  // Tracker accounts (J2; optional — ports without them mirror by email only).
  // Stored on the person as `[external] trackerAccounts` keys
  // (mirrorTrackerAccountKey), so a tracker that hides emails (Jira Cloud)
  // still maps its user ids onto email-keyed people.
  /** The person holding this tracker account, without creating one. */
  personForAccount?: (link: MirrorLink, externalId: string) => string | null
  /** This person's tracker account on the link's site. */
  accountForPerson?(link: MirrorLink, personId: string): string | null
  /** Records a tracker account on an existing person (no-op when known). */
  rememberAccount?: (link: MirrorLink, personId: string, externalId: string) => Promise<void>
  /** People whose name could be this tracker display name (candidates the
   *  engine verifies by email before remembering an account). */
  peopleNamed?(displayName: string): Promise<string[]>
}

/**
 * Team mapping (T1 lands in parallel; this is the adapter seam). A Poutine
 * team id ↔ a tracker team (Atlassian team, Jira group, Asana team). Until
 * T1 is wired every call answers "no team" (`noMirrorTeams`), so team
 * assignees are simply not mirrored.
 */
export interface MirrorTeamPort {
  isTeamId(id: string): boolean
  /** The Poutine team a tracker team is (null: none); a port that reads the read model answers
   *  asynchronously and rejects when it can't answer (the item is then deferred). */
  teamForExternal(link: MirrorLink, ref: { externalId: string; name?: string }): string | null | Promise<string | null>
  externalForTeam(link: MirrorLink, teamId: string): { externalId: string; name?: string } | null
}

export const noMirrorTeams: MirrorTeamPort = {
  isTeamId: () => false,
  teamForExternal: () => null,
  externalForTeam: () => null,
}

export interface MirrorConflictInbox {
  /** Ids of mirror clashes still open in the conflict inbox. */
  openConflictIds(): Promise<Set<string>>
  /** Adds (or refreshes) a same-field clash entry. */
  record(conflict: MirrorClashConflict): Promise<void>
}

export interface MirrorRecordStore {
  load(linkId: string): Promise<MirrorRecord[]>
  save(linkId: string, records: MirrorRecord[]): Promise<void>
}

/**
 * Creates this device started on the tracker and has no record for yet (device-local,
 * `.poutine/tracker-mirror/<linkId>-creates.json`): task id → when the create was first
 * attempted (ISO). Written before the create is sent, so a create whose answer was lost — or
 * a run that died before saving its record — is looked up by marker before it is sent again.
 * `load` throws when the file exists but can't be read (READ-2: the run then creates nothing).
 */
export interface MirrorCreateAttemptStore {
  load(linkId: string): Promise<Record<string, string>>
  save(linkId: string, attempts: Record<string, string>): Promise<void>
}

/**
 * Where the mirror's people port reads people, one question at a time: the app answers
 * each from a bounded read-model lookup (src/app/trackerMirrorPorts.ts), tests from a
 * list (`mirrorPersonLookupFromDirectory`).
 */
export interface MirrorPersonLookup {
  byId(id: string): Promise<PersonCandidate | null>
  /** The holders of a normalized address (the email index's order: by id). */
  byEmail(normalizedEmail: string): Promise<readonly PersonCandidate[]>
  /** The people the resolver's name steps could pick for `text`, and every person whose
   *  folded full name or first name is the folded text (`PersonDirectory.nameCandidates`). */
  nameCandidates(text: string): Promise<readonly PersonCandidate[]>
  /** Survivor of a merged-away id. Synchronous: the run looks up the ids it may redirect first. */
  redirect(id: string): string | null
}

/** A lookup over an in-memory directory (tests, list-backed callers). */
export function mirrorPersonLookupFromDirectory(directory: () => PersonDirectory): MirrorPersonLookup {
  return {
    byId: (id) => Promise.resolve(directory().byId(id)),
    byEmail: (email) => Promise.resolve(directory().byEmail(email)),
    nameCandidates: (text) => Promise.resolve(directory().nameCandidates(text)),
    redirect: (id) => directory().redirect(id),
  }
}

export type MirrorPeoplePortOptions = {
  people: MirrorPersonLookup
  /** Writes a person the mirror minted: create-only, and a file already at that id is read and
   *  updated (addresses and tracker accounts unioned), never replaced (STORE-4). */
  createPerson: (person: PersonRecord) => Promise<void>
  /** Salts email-born person ids (people-email-keyed.md §2.3). */
  vaultId: string
  now: () => Date
  /** Called for each person the mirror creates (e.g. the H2 directory lookup). */
  onPersonCreated?: (personId: string, email: string) => void
  /** Tracker accounts on people (`[external] trackerAccounts`); absent = the
   *  port mirrors people by email only. */
  trackerAccounts?: MirrorTrackerAccountStore
}

export interface MirrorTrackerAccountStore {
  /** The person whose `trackerAccounts` holds this key. */
  personFor(accountKey: string): string | null
  accountsOf(personId: string): readonly string[]
  /** Adds the key to the person's `[external] trackerAccounts`. */
  add(personId: string, accountKey: string): Promise<void>
}

function splitDisplayName(displayName: string | undefined, fallback: string) {
  const parts = (displayName ?? '').trim().split(/\s+/u).filter(Boolean)
  if (parts.length === 0) return { firstName: fallback.split('@')[0] ?? fallback, lastName: '' }
  const [firstPart = '', ...rest] = parts
  return { firstName: firstPart, lastName: rest.join(' ') }
}

export function createMirrorPeoplePort(options: MirrorPeoplePortOptions): MirrorPeoplePort {
  // People created during this run, before the read model has indexed them.
  const created = new Map<string, string>()
  const createdIds = new Set<string>()
  const findPersonByEmail = async (raw: string) => {
    const email = normalizeEmail(raw)
    if (!email) return null
    // The one resolver over the address's holders (its email step: the auto-merge survivor).
    const holders = await options.people.byEmail(email)
    const resolution = resolvePersonReference(email, { directory: personDirectoryFromCandidates(holders) })
    return resolution.status === 'resolved' ? resolution.id : created.get(email) ?? null
  }
  const accounts = options.trackerAccounts
  // Accounts recorded or created during this run (key → person id).
  const learned = new Map<string, string>()
  const survivor = (id: string) => options.people.redirect(id) ?? id
  const personForAccount = (link: MirrorLink, externalId: string): string | null => {
    if (!accounts || !externalId) return null
    const key = mirrorTrackerAccountKey(link, externalId)
    const id = learned.get(key) ?? accounts.personFor(key)
    return id ? survivor(id) : null
  }
  const accountForPerson = (link: MirrorLink, personId: string): string | null => {
    if (!accounts) return null
    for (const [key, id] of learned) {
      if (id === personId) {
        const account = mirrorTrackerAccountFromKey(link, key)
        if (account) return account
      }
    }
    for (const key of accounts.accountsOf(personId)) {
      const account = mirrorTrackerAccountFromKey(link, key)
      if (account) return account
    }
    return null
  }
  const rememberAccount = async (link: MirrorLink, personId: string, externalId: string) => {
    if (!accounts || !externalId || personForAccount(link, externalId)) return
    const key = mirrorTrackerAccountKey(link, externalId)
    learned.set(key, personId)
    if (!createdIds.has(personId)) await accounts.add(personId, key)
  }
  const createPerson = async (person: PersonRecord) => {
    await options.createPerson(person)
    createdIds.add(person.id)
  }
  const port: MirrorPeoplePort = {
    async emailForPerson(personId) {
      const people = options.people
      const person = await people.byId(personId) ?? await (async () => {
        const id = people.redirect(personId)
        return id ? people.byId(id) : null
      })()
      const email = person?.emails?.map((candidate) => normalizeEmail(candidate)).find(Boolean)
      if (email) return email
      for (const [address, id] of created) if (id === personId) return address
      return null
    },
    findPersonByEmail,
    async personForAssignee(assignee, link) {
      const email = normalizeEmail(assignee.email)
      const accountKey = link && accounts && assignee.externalId ? mirrorTrackerAccountKey(link, assignee.externalId) : null
      if (email) {
        const existing = await findPersonByEmail(email)
        if (existing) {
          if (link && assignee.externalId) await rememberAccount(link, existing, assignee.externalId)
          return existing
        }
        const id = emailBornPersonId(email, options.vaultId)
        const at = options.now().toISOString()
        await createPerson(recordWithDefaults('person', {
          id,
          ...splitDisplayName(assignee.displayName, email),
          emails: [email],
          primaryEmail: email,
          ...(accountKey && !personForAccount(link as MirrorLink, assignee.externalId ?? '') ? { external: { trackerAccounts: [accountKey] } } : {}),
          createdAt: at,
          updatedAt: at,
        }))
        created.set(email, id)
        if (accountKey) learned.set(accountKey, id)
        options.onPersonCreated?.(id, email)
        return id
      }
      if (!link || !accountKey || !assignee.externalId) return null
      const known = personForAccount(link, assignee.externalId)
      if (known) return known
      // The tracker hides this user's email: a person keyed by the account.
      const id = trackerAccountPersonId(accountKey, options.vaultId)
      const at = options.now().toISOString()
      await createPerson(recordWithDefaults('person', { id, ...splitDisplayName(assignee.displayName, assignee.externalId), external: { trackerAccounts: [accountKey] }, createdAt: at, updatedAt: at }))
      learned.set(accountKey, id)
      return id
    },
  }
  if (!accounts) return port
  return {
    ...port,
    personForAccount,
    accountForPerson,
    rememberAccount,
    async peopleNamed(displayName) {
      const tokens = displayName.trim().toLowerCase().split(/\s+/u).filter(Boolean)
      if (tokens.length === 0) return []
      const full = tokens.join(' ')
      // Name lookups (bounded for the app): the display name's own matches hold every
      // same-full-name person, the first word's every same-first-name person.
      const seen = new Set<string>()
      const candidates = [...await options.people.nameCandidates(displayName), ...await options.people.nameCandidates(tokens[0] ?? '')]
        .filter((person) => !seen.has(person.id) && Boolean(seen.add(person.id)))
      return candidates
        .filter((person) => {
          const first = person.firstName.trim().toLowerCase()
          const whole = `${first} ${(person.lastName ?? '').trim().toLowerCase()}`.trim()
          return whole === full || (first !== '' && first === tokens[0])
        })
        .map((person) => person.id)
    },
  }
}
