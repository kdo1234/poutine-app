// Person merge primitives. People are never merged automatically (FR69):
// the only merge is the user's (src/domain/mergePeople.ts, run by
// personOrchestrators.personMergePeople after the user confirms it, from a
// selection or a "Possible duplicate" suggestion). The check-concern-owners
// 'person-merge' concern keeps every mergePersonGroup / mergePeople call in
// those two owners. Here:
//
//  - mergePersonGroup: the merged survivor — unions and deterministic
//    timestamps (no `now`), and the synced `mergedIds` redirect.
// Reference rewrite is rewriteReferences (src/domain/mergeHelpers.ts).
import { normalizeEmailList } from './personEmail'
import { comparePersonSurvivor } from './personIds'
import { personEmails } from './personRecord'
import type { PersonExternalProvenance, PersonRecord } from './types'
import { compareCodePoints } from './compareCodePoints'
import { uniqueSorted } from './uniqueSorted'

/** The merged survivor of `group` (any order). Deterministic: every value is
 *  a function of the group's records. */
export function mergePersonGroup(group: readonly PersonRecord[], survivorId: string): PersonRecord {
  const ordered = [...group].sort((a, b) => (a.id === survivorId ? -1 : b.id === survivorId ? 1 : comparePersonSurvivor(a, b)))
  const survivor = ordered[0]
  if (!survivor) throw new Error('mergePersonGroup needs a non-empty group')
  // Stryker disable next-line MethodExpression: equivalent — the survivor's own id is filtered out of mergedIds below
  const others = ordered.slice(1)
  const firstNonEmpty = (pick: (person: PersonRecord) => string | undefined) => ordered.map(pick).find((value) => Boolean(value?.trim())) ?? ''
  const withExternal = ordered
    .filter((person) => person.external && Object.keys(person.external).length > 0)
    .sort((a, b) => {
      const left = String(a.external?.fetchedAt ?? '')
      const right = String(b.external?.fetchedAt ?? '')
      return left === right ? 0 : left > right ? -1 : 1
    })[0]
  let external: PersonExternalProvenance | undefined = withExternal?.external ? { ...withExternal.external } : undefined
  // Tracker mirror accounts (J2) belong to whoever holds them: keep them all.
  const trackerAccounts = uniqueSorted(ordered.flatMap((person) => {
    const accounts = person.external?.trackerAccounts
    return Array.isArray(accounts) ? accounts.filter((account): account is string => typeof account === 'string' && account !== '') : []
  }))
  if (trackerAccounts.length > 0) external = { ...(external ?? {}), trackerAccounts }
  // Stryker disable next-line ArrayDeclaration: equivalent — a placeholder is never a managed field name
  const managed = new Set(external?.managedFields ?? [])
  const managedOr = <K extends 'firstName' | 'lastName' | 'organization' | 'jobTitle'>(key: K, fallback: string) => {
    // Stryker disable next-line OptionalChaining: equivalent — managed fields come from withExternal, so it is defined here
    const value = managed.has(key) ? withExternal?.[key] : undefined
    return typeof value === 'string' && value.trim() ? value : fallback
  }
  const emails = normalizeEmailList(ordered.flatMap((person) => personEmails(person)))
  const phones = [...new Set(ordered.flatMap((person) => person.phones ?? []))]
  const mergedIds = [...new Set([
    ...ordered.flatMap((person) => person.mergedIds ?? []),
    ...others.map((person) => person.id),
  ])].filter((id) => id !== survivor.id).sort(compareCodePoints)
  const createdAt = ordered.map((person) => person.createdAt).filter(Boolean).sort(compareCodePoints)[0] ?? survivor.createdAt
  const updatedAt = ordered.map((person) => person.updatedAt).filter(Boolean).sort(compareCodePoints).at(-1) ?? survivor.updatedAt
  const merged: PersonRecord = {
    ...survivor,
    firstName: managedOr('firstName', firstNonEmpty((person) => person.firstName)),
    lastName: managedOr('lastName', firstNonEmpty((person) => person.lastName)),
    favorite: ordered.some((person) => person.favorite === true),
    pinned: ordered.some((person) => person.pinned === true),
    archived: ordered.every((person) => person.archived === true),
    createdAt,
    updatedAt,
  }
  setOptional(merged, 'emails', emails.length > 0 ? emails : undefined)
  setOptional(merged, 'primaryEmail', personEmails(survivor)[0] ?? emails[0])
  setOptional(merged, 'phones', phones.length > 0 ? phones : undefined)
  setOptional(merged, 'organization', managedOr('organization', firstNonEmpty((person) => person.organization)) || undefined)
  setOptional(merged, 'jobTitle', managedOr('jobTitle', firstNonEmpty((person) => person.jobTitle)) || undefined)
  setOptional(merged, 'mergedIds', mergedIds.length > 0 ? mergedIds : undefined)
  setOptional(merged, 'external', external)
  fillEmptyUnknownPersonKeys(merged, ordered)
  return merged
}

const knownPersonMergeKeys = new Set([
  'id', 'createdAt', 'updatedAt', 'pinned', 'archived', 'invalidFields',
  'firstName', 'lastName', 'favorite', 'emails', 'primaryEmail', 'phones',
  'organization', 'jobTitle', 'mergedIds', 'external',
])

/** An empty unknown key on the survivor is filled from the first later person that has one. */
function fillEmptyUnknownPersonKeys(merged: PersonRecord, ordered: readonly PersonRecord[]) {
  const record = merged as unknown as Record<string, unknown>
  for (const person of ordered) {
    for (const [key, value] of Object.entries(person as unknown as Record<string, unknown>)) {
      if (knownPersonMergeKeys.has(key)) continue
      const current = record[key]
      if (current !== undefined && current !== null && current !== '') continue
      if (value === undefined || value === null || value === '') continue
      record[key] = value
    }
  }
}

function setOptional<T extends object, K extends keyof T>(record: T, key: K, value: T[K] | undefined) {
  if (value === undefined) delete record[key]
  else record[key] = value
}
