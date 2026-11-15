// The people-directory lookup status store: one line per person ("Looking up…",
// "Updated", "Not found", …) that the coordinator writes and the person panel reads.
// Split out of peopleDirectoryLookups.ts so the lazy coordinator can write status
// without importing the entry-point module back (CH15 cycle break).
import { createChangeSignal } from '../domain/externalStore'
import { useSyncExternalStore } from 'react'
import type { PeopleDirectoryStatus } from './peopleDirectoryLookupTypes'

const statuses = new Map<string, PeopleDirectoryStatus>()
const changes = createChangeSignal()

export function peopleDirectoryStatusKey(vaultKey: string, personId: string) {
  return `${vaultKey}\n${personId}`
}

export function setPeopleDirectoryStatus(key: string, status: PeopleDirectoryStatus | null) {
  if (status) statuses.set(key, status)
  else statuses.delete(key)
  changes.notify()
}

function peopleDirectoryStatus(key: string): PeopleDirectoryStatus | null {
  return statuses.get(key) ?? null
}

function subscribe(listener: () => void) {
  return changes.subscribe(listener)
}

/** The lookup status line for one person (per vault). */
export function usePeopleDirectoryStatus(vaultKey: string, personId: string): PeopleDirectoryStatus | null {
  const key = peopleDirectoryStatusKey(vaultKey, personId)
  return useSyncExternalStore(subscribe, () => peopleDirectoryStatus(key), () => null)
}
