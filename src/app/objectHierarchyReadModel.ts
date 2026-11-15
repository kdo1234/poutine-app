import type { ParentAssignmentCheck } from '../domain/referenceResolution'
import type { ObjectKind } from '../domain/types'
import type { AncestorIdsOf, SubtreeHeightOf } from '../domain/selfParentWrite'
import { isReadModelUnavailableError, type ReadModelReader, type ReadModelView } from '../services/readModel/client/types'

/**
 * Parent-picker cycle checks over the whole vault, from the read model's
 * recursive hierarchy queries (src/services/readModel/objectHierarchy.ts),
 * never from loaded records. Without a read model the answer is unknown and
 * callers block the change (fail closed); so is an answer not arrived yet.
 */
export type ObjectHierarchySource = ReadModelView | null | undefined

/** Whether `parentId` may become the parent of `childId`: a cycle when it is the
 *  child itself or one of its descendants (the child is among its ancestors). */
export function parentAssignmentCheck(index: ObjectHierarchySource, kind: ObjectKind, childId: string, parentId: string): ParentAssignmentCheck {
  const parent = parentId.trim()
  const child = childId.trim()
  if (!parent || !child) return 'ok'
  if (parent === child) return 'cycle'
  const ancestors = index?.read('objectAncestorIds', { kind, id: parent })
  if (!ancestors) return 'unknown'
  return ancestors.includes(child) ? 'cycle' : 'ok'
}

/** `id` and every object below it: the ids a parent picker must not offer. Null when unknown. */
export function blockedParentIdsFromReadModel(index: ObjectHierarchySource, kind: ObjectKind, id: string): Set<string> | null {
  const trimmed = id.trim()
  if (!trimmed) return new Set()
  const descendants = index?.read('objectDescendantIds', { kind, id: trimmed })
  return descendants ? new Set([trimmed, ...descendants]) : null
}

/** The write path's ancestry source (SJ4): the read model's ancestor walk, null when it cannot
 *  answer (no read model, or it is unavailable), so the coordinator refuses the new parent. */
export function readModelAncestorIdsOf(readModel: ReadModelReader | null | undefined): AncestorIdsOf {
  return async (kind, id) => {
    if (!readModel) return null
    try {
      return await readModel.query('objectAncestorIds', { kind, id })
    } catch (error) {
      if (isReadModelUnavailableError(error)) return null
      throw error
    }
  }
}

/** The write path's sub-tree height source: the read model's descendant walk, null when it cannot answer. */
export function readModelSubtreeHeightOf(readModel: ReadModelReader | null | undefined): SubtreeHeightOf {
  return async (kind, id) => {
    if (!readModel) return null
    try {
      return await readModel.query('objectSubtreeHeight', { kind, id })
    } catch (error) {
      if (isReadModelUnavailableError(error)) return null
      throw error
    }
  }
}
