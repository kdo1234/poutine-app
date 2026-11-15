import { objectSchemas } from './objectSchemas'
import { objectKindUiLabel } from './objectKindConfig'
import { maxParentDepth } from './selfParentTree'
import type { ObjectKind } from './types'

/**
 * The one write-path check for self-parenting kinds (SJ4): a save that gives a project (parentProjectId)
 * or a task (parentTaskId) a new parent is refused when the parent is the object itself or one of its
 * descendants, or when the new chain would be deeper than `maxParentDepth` (the limit Local Integrity reports). Every writer reaches it through the object mutation coordinator: panel saves,
 * drag-and-drop, chat tools (update_object, link_objects), slash commands, the sandbox bridge and
 * background writers. An unchanged parent is not re-checked, so an untouched record saves as it was.
 * The vault-wide ancestry comes from the read model; when it cannot answer, the change is refused
 * (READ-2: fail closed).
 */

/** The kind's self-referencing parent field (an id field that references the kind itself), or null. */
export function selfParentField(kind: ObjectKind): string | null {
  return objectSchemas[kind].fields.find((field) => field.type === 'id' && field.references === kind)?.key ?? null
}

export type AncestorIdsOf = (kind: ObjectKind, id: string) => Promise<readonly string[] | null>

/** Levels below an object (0 for a leaf); null when the read model cannot answer. */
export type SubtreeHeightOf = (kind: ObjectKind, id: string) => Promise<number | null>

function parentText(record: object | undefined, field: string): string {
  const value = (record as Record<string, unknown> | undefined)?.[field]
  return typeof value === 'string' ? value.trim() : ''
}

/** Null when the save may go ahead (no change of parent: synchronously); otherwise the refusal
 *  message, or a promise of it while the read model is asked for the new parent's ancestors. */
export function parentWriteRefusal(
  kind: ObjectKind,
  object: { id: string },
  previous: object | undefined,
  ancestorIdsOf: AncestorIdsOf,
  subtreeHeightOf: SubtreeHeightOf,
): string | null | Promise<string | null> {
  const field = selfParentField(kind)
  // Stryker disable next-line ConditionalExpression: equivalent — with no field the parent reads as blank and the next line returns null
  if (!field) return null
  const parentId = parentText(object, field)
  if (!parentId || parentId === parentText(previous, field)) return null
  const label = objectKindUiLabel(kind).toLowerCase()
  if (parentId === object.id) return `A ${label} can't be its own parent.`
  return (async () => {
    const ancestors = await ancestorIdsOf(kind, parentId)
    if (!ancestors) return `The ${label}'s new parent can't be checked until the vault index is ready. Try again in a moment.`
    if (ancestors.includes(object.id)) return `That parent is inside this ${label}: a ${label} can't be moved under its own sub-${label}.`
    const height = await subtreeHeightOf(kind, object.id)
    if (height === null) return `The ${label}'s new parent can't be checked until the vault index is ready. Try again in a moment.`
    // The object sits one level below its parent, which sits below the parent's ancestors; its sub-tree hangs below it.
    return ancestors.length + 2 + height > maxParentDepth ? `That would be deeper than ${maxParentDepth} ${label}s.` : null
  })()
}
