// Entry point for People directory lookups (PHASES-1-9-PLAN.md H2). The owner
// decision is strict: a lookup runs ONLY when an email is entered — a person
// added or linked by email, or typing into a person's email field. Nothing
// else calls requestPeopleDirectoryLookup (no refresh on open, no search as
// you type in pickers, no timer).
//
// This module is small and eager; the coordinator (debounce, client, cache,
// person patch) is imported on the first request so it stays out of the
// startup chunk.
import { lazyModule } from '../domain/lazyModule'
import type { PersonRecord, WorkspaceObject } from '../domain/types'
import { saveManySaveMutation, type ObjectMutationReport, type SaveManyRequest, mutationSucceeded } from './objectMutationCoordinator'
import type { PeopleDirectoryLookupDeps, PeopleDirectoryLookupRequest } from './peopleDirectoryLookupTypes'

const loadCoordinator = lazyModule(() => import('./peopleDirectoryLookupCoordinator').then((module) => module.appPeopleDirectoryLookupCoordinator()))

/** Queues a lookup for an email that was just entered. Never throws and never
 *  blocks the caller (saving the person does not wait for the directory). */
export function requestPeopleDirectoryLookup(request: PeopleDirectoryLookupRequest, deps: PeopleDirectoryLookupDeps): void {
  if (!request.personId || !request.email.trim() || !deps.vaultRoot) return
  void (async () => {
    try {
      const instance = await loadCoordinator()
      return instance.request(request, deps)
    } catch {
      // best-effort: the person save does not wait on the directory lookup
    }
  })()
}

/** Lookup deps from the app's object repository + mutation path. */
export function peopleDirectoryLookupDeps(input: {
  vaultPath: string
  vaultKey: string
  getObject: (kind: 'person', id: string) => Promise<WorkspaceObject | null>
  savePerson: (next: PersonRecord, previous: PersonRecord) => Promise<boolean>
}): PeopleDirectoryLookupDeps {
  return {
    vaultKey: input.vaultKey,
    vaultRoot: input.vaultPath,
    loadPerson: async (personId) => {
      const object = await input.getObject('person', personId)
      return object && object.id === personId ? object as PersonRecord : null
    },
    savePerson: input.savePerson,
  }
}

/** Saves a person through the batch mutation path; true when it persisted. */
export function savePersonWith(saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>) {
  return async (next: PersonRecord, previous: PersonRecord) => {
    const report = await saveManyObjectMutations({ source: 'orchestrator', mutations: [saveManySaveMutation('person', next, previous)] })
    return mutationSucceeded(report)
  }
}
