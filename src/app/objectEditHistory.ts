import { deepEqual } from '../domain/deepEqual'

export type ObjectDraftSnapshot = Record<string, unknown> | undefined

export type ObjectFieldUndoEntry = {
  id: string
  objectKey: string
  previousDraft: ObjectDraftSnapshot
  nextDraft: Record<string, unknown>
  changedFields: string[]
  createdAt: string
}

export function cloneDraftSnapshot(draft: ObjectDraftSnapshot): ObjectDraftSnapshot {
  return draft ? { ...draft } : undefined
}

export function changedDraftFields(previous: ObjectDraftSnapshot, next: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(previous ?? {}), ...Object.keys(next)])
  return [...keys].filter((key) => !draftFieldValuesEqual(previous?.[key], next[key]))
}

export function shouldRecordDraftChange(previous: ObjectDraftSnapshot, next: Record<string, unknown>) {
  return changedDraftFields(previous, next).length > 0
}

export function draftSnapshotsEqual(left: ObjectDraftSnapshot, right: ObjectDraftSnapshot) {
  const leftRecord = left ?? {}
  const rightRecord = right ?? {}
  const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)])
  for (const key of keys) {
    if (!draftFieldValuesEqual(leftRecord[key], rightRecord[key])) return false
  }
  return true
}

export function trimObjectEditHistory<T>(entries: readonly T[], limit = 80): T[] {
  return entries.slice(0, limit)
}

export function applyDraftSnapshot(
  current: Record<string, Record<string, unknown>>,
  objectKey: string,
  snapshot: ObjectDraftSnapshot,
): Record<string, Record<string, unknown>> {
  if (!snapshot || Object.keys(snapshot).length === 0) {
    const next = { ...current }
    delete next[objectKey]
    return next
  }
  return { ...current, [objectKey]: { ...snapshot } }
}

export function removeFirstMatchingEntry<T>(
  entries: readonly T[],
  predicate: (entry: T) => boolean,
): { entry: T | undefined; rest: T[] } {
  const index = entries.findIndex(predicate)
  if (index < 0) return { entry: undefined, rest: [...entries] }
  return { entry: entries[index], rest: [...entries.slice(0, index), ...entries.slice(index + 1)] }
}

/** Whether a draft field holds the same value as before: a list compares by content (a missing list is empty), anything else by identity. */
export function draftFieldValuesEqual(left: unknown, right: unknown) {
  if (Array.isArray(left) || Array.isArray(right)) {
    return deepEqual(Array.isArray(left) ? left : [], Array.isArray(right) ? right : [])
  }
  return left === right
}
