import { kindFieldPolicy } from './kindData'
import type { ObjectKind, WorkspaceObject } from './types'

/** The one archive mutation for every object kind and for chat. Archived means shelved, for all of them. */
export function archiveMutation<T extends object>(record: T, archived: boolean): T & { archived: boolean } {
  return { ...record, archived }
}

/** Archive or unarchive one object. A field that says so resets when it's unarchived: a skipped occurrence comes back open, so the default list shows it. */
export function objectArchiveMutation<T extends WorkspaceObject>(kind: ObjectKind, record: T, archived: boolean): T {
  const next = archiveMutation(record, archived)
  if (archived) return next
  const resets = Object.entries(kindFieldPolicy(kind)).flatMap(([key, policy]) => {
    const reset = policy.whenUnarchived
    return reset && Object.entries(next).some(([name, value]) => name === key && value === reset.from) ? [[key, reset.to] as const] : []
  })
  return { ...next, ...Object.fromEntries(resets) }
}
