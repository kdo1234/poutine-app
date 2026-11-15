// People directory lookup coordinator (lazy; see peopleDirectoryLookups.ts).
// Debounces email typing per person, asks the client (cache + one in-flight
// request per email), and applies the answer to the person as saved NOW —
// only if the person still has that email, only the managed fields, and only
// when something changed. A failed lookup never touches the person.
import { normalizeEmail } from '../domain/personEmail'
import { personEmails } from '../domain/personRecord'
import { peopleDirectoryReady, type PeopleDirectoryConfig } from '../domain/peopleDirectoryConfig'
import { applyPeopleDirectoryFields, markPeopleDirectoryNotFound } from '../domain/peopleDirectoryMapping'
import { loadPeopleDirectoryConfig, platformPeopleDirectoryClient, type PeopleDirectoryLookupInput, type PeopleDirectoryOutcome } from '../services/peopleDirectory'
import { peopleDirectoryStatusKey, setPeopleDirectoryStatus } from './peopleDirectoryLookupStatus'
import type { PeopleDirectoryStatus } from './peopleDirectoryLookupTypes'
import type {
  PeopleDirectoryLookupDeps,
  PeopleDirectoryLookupRequest,
} from './peopleDirectoryLookupTypes'

export type { PeopleDirectoryLookupDeps } from './peopleDirectoryLookupTypes'
import { nowDate } from '../domain/dateKeys'

export const peopleDirectoryTypingWaitMs = 700

export function createPeopleDirectoryLookupCoordinator(options: {
  client: { lookup: (input: PeopleDirectoryLookupInput) => Promise<PeopleDirectoryOutcome> }
  loadConfig: (vaultRoot: string) => Promise<PeopleDirectoryConfig>
  now?: () => string
  debounceMs?: number
  setStatus?: (key: string, status: PeopleDirectoryStatus | null) => void
}) {
  const now = options.now ?? (() => nowDate().toISOString())
  const debounceMs = options.debounceMs ?? peopleDirectoryTypingWaitMs
  const setStatus = options.setStatus ?? setPeopleDirectoryStatus
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const generations = new Map<string, number>()
  const running = new Set<Promise<void>>()

  async function run(key: string, generation: number, personId: string, email: string, deps: PeopleDirectoryLookupDeps) {
    const current = () => generations.get(key) === generation
    const config = await options.loadConfig(deps.vaultRoot)
    if (!current()) return
    if (!peopleDirectoryReady(config)) {
      setStatus(key, null)
      return
    }
    setStatus(key, { state: 'looking-up', email })
    const outcome = await options.client.lookup({ vaultKey: deps.vaultKey, vaultRoot: deps.vaultRoot, email, config })
    if (!current()) return
    if (outcome.kind === 'failed') {
      setStatus(key, { state: 'failed', email, reason: outcome.reason, ...(outcome.origin ? { origin: outcome.origin } : {}), message: outcome.message })
      return
    }
    const person = await deps.loadPerson(personId)
    // The email changed (or the person went away) while we waited: drop it.
    if (!current() || !person || !personEmails(person).includes(email)) {
      if (current()) setStatus(key, null)
      return
    }
    const patch = outcome.kind === 'found' ? applyPeopleDirectoryFields(person, outcome.fields, now(), outcome.origin) : markPeopleDirectoryNotFound(person, now())
    if (patch.changed && !(await deps.savePerson(patch.person, person))) {
      setStatus(key, { state: 'failed', email, reason: 'save-failed', message: 'The directory answered, but the person could not be saved.' })
      return
    }
    if (outcome.kind === 'not-found') setStatus(key, { state: 'not-found', email, ...(outcome.origin ? { origin: outcome.origin } : {}) })
    else setStatus(key, { state: patch.changed ? 'updated' : 'unchanged', email, origin: outcome.origin })
  }

  return {
    request(request: PeopleDirectoryLookupRequest, deps: PeopleDirectoryLookupDeps) {
      const key = peopleDirectoryStatusKey(deps.vaultKey, request.personId)
      const email = normalizeEmail(request.email)
      const generation = (generations.get(key) ?? 0) + 1
      generations.set(key, generation)
      const pending = timers.get(key)
      if (pending) clearTimeout(pending)
      timers.delete(key)
      if (!email) return
      timers.set(key, setTimeout(() => {
        timers.delete(key)
        const task = run(key, generation, request.personId, email, deps)
          .catch(() => {
            if (generations.get(key) === generation) setStatus(key, { state: 'failed', email, reason: 'network', message: 'The directory lookup failed.' })
          })
          .finally(() => running.delete(task))
        running.add(task)
      }, request.immediate ? 0 : debounceMs))
    },
    /** Resolves once every started lookup has settled (tests). */
    async idle() {
      while (running.size > 0) await Promise.all([...running])
    },
  }
}

let appCoordinator: ReturnType<typeof createPeopleDirectoryLookupCoordinator> | null = null

export function appPeopleDirectoryLookupCoordinator() {
  appCoordinator ??= createPeopleDirectoryLookupCoordinator({
    client: platformPeopleDirectoryClient(),
    loadConfig: async (vaultRoot) => (await loadPeopleDirectoryConfig(vaultRoot)).config,
  })
  return appCoordinator
}
