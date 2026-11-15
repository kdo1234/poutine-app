import { deepEqual } from '../domain/deepEqual'
import { objectKindForId } from '../domain/objectKindConfig'
import type { WorkspaceObject, ObjectKind } from '../domain/types'
import { hasPendingLocalEdit } from './pendingLocalEdits'

export type DirtyBaseChange = {
  objectId: string
  kind: ObjectKind | null
}

export type DirtyBaseTrackingOptions = {
  currentObjects: readonly WorkspaceObject[]
  incomingObjects: readonly WorkspaceObject[]
  draftFieldsByKey: Record<string, Record<string, unknown> | undefined>
  /** The vault the objects belong to (its pending local edits). */
  vaultPath: string
}

export function dirtyBaseChangesForIncomingObjects({
  currentObjects,
  incomingObjects,
  draftFieldsByKey,
  vaultPath,
}: DirtyBaseTrackingOptions): DirtyBaseChange[] {
  if (incomingObjects.length === 0) return []
  const currentById = new Map(currentObjects.map((object) => [object.id, object]))
  const changes: DirtyBaseChange[] = []
  for (const incoming of incomingObjects) {
    const current = currentById.get(incoming.id)
    if (!current || deepEqual(current, incoming)) continue
    if (!objectHasDirtyDraft(current, draftFieldsByKey, vaultPath)) continue
    changes.push({ objectId: incoming.id, kind: objectKindForId(incoming.id) })
  }
  return changes
}

/** Predicate for incoming (reloaded) objects: does the in-app copy have a dirty draft? */
export function incomingObjectHasDirtyDraft(
  currentObjects: readonly WorkspaceObject[],
  draftFieldsByKey: Record<string, Record<string, unknown> | undefined>,
  vaultPath: string,
) {
  const currentById = new Map(currentObjects.map((object) => [object.id, object]))
  return (object: WorkspaceObject) => objectHasDirtyDraft(currentById.get(object.id) ?? object, draftFieldsByKey, vaultPath)
}

export function objectHasDirtyDraft(
  object: WorkspaceObject,
  draftFieldsByKey: Record<string, Record<string, unknown> | undefined>,
  vaultPath: string,
) {
  // Keystrokes not yet committed by the editor's debounce count as dirty too.
  if (hasPendingLocalEdit(vaultPath, object.id)) return true
  const draft = draftFieldsByKey[object.id]
  return Boolean(draft && Object.keys(draft).length > 0)
}

