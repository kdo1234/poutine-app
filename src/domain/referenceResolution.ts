import type { ObjectKind } from './types'

/**
 * Whole-vault reference answers the object editors and panels need, keyed only
 * by the referenced kind (a field's schema `references`). The app implements it
 * over the read model (src/app/objectReferenceResolution.ts), so a typed name
 * of an object that is not loaded resolves and a parent picker sees every
 * descendant, without loaded or capped record lists.
 */

export type ParentAssignmentCheck = 'ok' | 'cycle' | 'unknown'

/**
 * Id → label for one referenced kind (KIND-3: a reference is its id; this is display only).
 * Typed text is never turned into an id here: a picker's pick is the id, and a
 * non-interactive chooser resolves its text at its choosing moment
 * (`src/app/referenceChoosing.ts`).
 */
export type KindReferenceResolver = {
  /** The display label of `id` (dated for dated kinds); the value unchanged when it names no indexed object. */
  labelFor: (id: string) => string
}

/** An object the caller already has in hand (answers before the read model). */
export type KnownReference = { id: string; title: string }

export type ObjectReferenceResolution = {
  forKind: (kind: ObjectKind, known?: readonly KnownReference[]) => KindReferenceResolver
  /** May `parentId` become the parent of `childId` (same kind)? 'unknown' without a read model: block. */
  parentCheck: (kind: ObjectKind, childId: string, parentId: string) => ParentAssignmentCheck
  /** `id` and every object below it (a parent picker's exclusions); just `id` when unknown. */
  blockedParentIds: (kind: ObjectKind, id: string) => Set<string>
  /** A message when the read model cannot answer, '' otherwise. */
  error: string
}

/** True when the parent change must be refused: a cycle, or no way to check. */
export function parentAssignmentBlocked(check: ParentAssignmentCheck) {
  return check !== 'ok'
}
