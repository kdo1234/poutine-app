// The people-directory lookup contract (CH15): the request, its deps and the
// status shape, shared by the eager entry point (peopleDirectoryLookups.ts) and
// the lazy coordinator (peopleDirectoryLookupCoordinator.ts) so neither imports
// the other.
import type { PeopleDirectoryLookupFailure } from '../domain/peopleDirectoryWire'
import type { PersonRecord } from '../domain/types'

export type PeopleDirectoryStatus =
  | { state: 'looking-up'; email: string; origin?: string }
  | { state: 'updated'; email: string; origin: string }
  | { state: 'unchanged'; email: string; origin: string }
  | { state: 'not-found'; email: string; origin?: string }
  | { state: 'failed'; email: string; reason: PeopleDirectoryLookupFailure | 'save-failed'; origin?: string; message: string }

export type PeopleDirectoryLookupDeps = {
  vaultKey: string
  vaultRoot: string
  /** The person as saved now (freshest copy). */
  loadPerson: (personId: string) => Promise<PersonRecord | null>
  /** Persists a patched person through the mutation path; false on failure. */
  savePerson: (next: PersonRecord, previous: PersonRecord) => Promise<boolean>
}

export type PeopleDirectoryLookupRequest = {
  personId: string
  email: string
  /** Skip the typing debounce (a person just added by email). */
  immediate?: boolean
}
