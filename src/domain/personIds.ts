// Person ids are opaque and never re-derived (people-email-keyed.md §2.3):
//  - a person born from an email gets a deterministic id, so the same address
//    imported on two devices lands on the same file path and git's add/add
//    field merge collapses them;
//  - every other new person gets a random id. Name-derived ids are no longer
//    minted (legacy `person_john_smith` ids stay valid forever).
// Swift runs these functions through the person identity bundle
// (PoutineSyncCore PersonIdentity.swift). Pinned by
// shared/contracts/person/person-ids.json. The email-born id itself (SHA-256)
// lives in personEmailBornId.ts, loaded after first paint.
import { createShortId } from './ids'

export const emailBornPersonIdPrefix = 'person_e_'
const emailBornIdPattern = /^person_e_[a-z2-7]{16}$/

export function isEmailBornPersonId(id: string) {
  return emailBornIdPattern.test(id)
}

/** A random person id not already taken: `existingIds` is a list or set, or a
 *  predicate (e.g. a whole-vault read-model existence check). */
export function createRandomPersonId(existingIds: ReadonlySet<string> | readonly string[] | ((id: string) => boolean) = []) {
  const taken = typeof existingIds === 'function'
    ? existingIds
    : ((ids: ReadonlySet<string>) => (id: string) => ids.has(id))(existingIds instanceof Set ? existingIds : new Set(existingIds as readonly string[]))
  for (;;) {
    const id = createShortId('person')
    if (!taken(id)) return id
  }
}

export type PersonSurvivorCandidate = { id: string; createdAt?: string }

/** Auto-merge survivor order: email-born ids first, then the oldest
 *  createdAt (missing last), then the lowest id — a pure function of file
 *  contents, so every device picks the same survivor for a group. */
export function comparePersonSurvivor(left: PersonSurvivorCandidate, right: PersonSurvivorCandidate) {
  const leftBorn = isEmailBornPersonId(left.id)
  const rightBorn = isEmailBornPersonId(right.id)
  if (leftBorn !== rightBorn) return leftBorn ? -1 : 1
  const leftCreated = left.createdAt ?? ''
  const rightCreated = right.createdAt ?? ''
  if (leftCreated !== rightCreated) {
    if (!leftCreated) return 1
    if (!rightCreated) return -1
    return leftCreated < rightCreated ? -1 : 1
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

export function personSurvivorId(people: readonly PersonSurvivorCandidate[]): string {
  return [...people].sort(comparePersonSurvivor)[0]?.id ?? ''
}
