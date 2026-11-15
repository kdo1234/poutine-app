import { isPoutineId } from './ids'
import { objectKindSchemaConfig, objectKindUiLabel } from './objectKindConfig'
import { uniqueObjectReferenceIds } from './objectReferenceIds'
import type { ObjectKind } from './types'

/**
 * A reference field's value is the referenced object's id (KIND-3), in a saved
 * object and in every unsaved draft. A single-reference draft holds one of:
 *
 * - `''`: empty;
 * - the id of the object the user picked (it matches the referenced kind's id pattern);
 * - text the user typed and never picked: unresolved. It stays visible, blocks the save
 *   with `unresolvedReferenceMessage`, and is never matched by name later.
 *
 * What a reference field shows is the current label of the object its id names (the
 * read model's label for that id), so a rename shows everywhere with nothing rewritten.
 * Name search happens only while the user is choosing (the picker's options); a
 * non-interactive chooser (dictation, a slash command, AI extraction) resolves its text
 * once, at its choosing moment, through `src/app/referenceChoosing.ts`.
 */

/** True when `value` has the id form of `kind`'s objects. */
export function isReferenceIdOf(value: string, kind: ObjectKind): boolean {
  return isPoutineId(value.trim(), objectKindSchemaConfig(kind).idPrefix)
}

/** The id a single-reference draft holds, or '' (empty, or unresolved text). */
export function referenceDraftValueId(value: unknown, kind: ObjectKind): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed && isReferenceIdOf(trimmed, kind) ? trimmed : ''
}

/** The typed text a single-reference draft holds that names no picked object, '' when none. */
export function unresolvedReferenceText(value: unknown, kind: ObjectKind): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed && !isReferenceIdOf(trimmed, kind) ? trimmed : ''
}

/** What a single-reference field shows: the label of the id it holds, else its typed text. */
export function referenceDraftDisplay(value: unknown, kind: ObjectKind, labelFor: (id: string) => string): string {
  const id = referenceDraftValueId(value, kind)
  if (id) return labelFor(id)
  return typeof value === 'string' ? value : ''
}

/** The error an unresolved reference shows (and the save refuses with). */
export function unresolvedReferenceMessage(kind: ObjectKind, text: string): string {
  return `Pick a ${objectKindUiLabel(kind).toLowerCase()} from the list for "${text.trim()}".`
}

/** What a field says when a dictated or typed name matched several people (KIND-3: no silent pick). */
export function ambiguousPersonMessage(text: string): string {
  return `Several people match "${text.trim()}": pick one from the list.`
}

/** The ids a reference-list draft holds (an `id[]` field): non-ids are dropped, duplicates removed. */
export function referenceListDraftIds(value: unknown, kind: ObjectKind): string[] {
  if (!Array.isArray(value)) return []
  return uniqueObjectReferenceIds(value.filter((entry): entry is string => typeof entry === 'string' && isReferenceIdOf(entry, kind)))
}

/** The entries of a reference-list draft that are not ids of `kind` (a guard against stored names). */
export function nonIdReferenceListEntries(value: unknown, kind: ObjectKind): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => String(entry).trim()).filter((entry) => entry && !isReferenceIdOf(entry, kind))
}
