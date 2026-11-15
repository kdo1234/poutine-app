import { deepEqual } from './deepEqual'
import { objectSchemas } from './objectSchemas'
import { scalarText } from './scalarText'
import type { ObjectKind, WorkspaceObject } from './types'

const baseFieldKeys = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])
const isEmpty = (value: unknown) => value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && value.length === 0)
const unchanged = (left: unknown, right: unknown) => (isEmpty(left) && isEmpty(right)) || deepEqual(left, right)

/**
 * The draft field a mechanical rewrite (a renamed link's text, a re-projected checkbox) sets together with its
 * change. A save that finds it keeps the record's updatedAt; any later user patch of the draft clears it, so a
 * user edit wins. The intent only, never the content (STORE-1).
 */
export const mechanicalWriteDraftField = 'mechanicalWrite'

/** The draft field a panel sets when a related child or an attached file is added under an unsaved parent: those edits live outside the schema fields. */
export const draftChildrenField = 'draftHasChildren'

/**
 * Has the user changed anything on a draft panel since it opened? S2's one rule: any real
 * field differs from what it opened with, a reference picker holds unpicked text, or a child object or file was added under it.
 */
export function draftTouched(
  kind: ObjectKind,
  opened: WorkspaceObject,
  draftField: (key: string, field: string, fallback: unknown) => unknown,
): boolean {
  const values: Record<string, unknown> = { ...opened }
  if (draftField(opened.id, draftChildrenField, false) === true) return true
  return objectSchemas[kind].fields.some((field) => {
    if (baseFieldKeys.has(field.key)) return false
    if (!unchanged(draftField(opened.id, field.key, values[field.key]), values[field.key])) return true
    return Boolean(field.references && scalarText(draftField(opened.id, `${field.key}Input`, '')).trim())
  })
}
