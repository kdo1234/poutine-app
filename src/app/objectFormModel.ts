import { saveFieldsOfKind, readSaveFieldDrafts, type DraftFieldRead } from '../domain/kindDraftFields'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import { referenceDraftValueId } from '../domain/referenceDraft'
import type { ObjectKind } from '../domain/types'

/** A record's saved value for a field key (not its draft). */
export const recordFieldValue = (record: { id: string }, key: string): unknown => (record as Record<string, unknown>)[key]

/** What a form shows: a user-written field's draft (its codec applied), a machine field's record value. */
export function kindFormDraft(kind: ObjectKind, record: { id: string }, draftField: DraftFieldRead): Record<string, unknown> {
  const drafts = readSaveFieldDrafts(saveFieldsOfKind(kind), record, draftField, record.id)
  return Object.fromEntries(objectSchemas[kind].fields.map((field) => [field.key, drafts.has(field.key) ? drafts.get(field.key) : recordFieldValue(record, field.key)]))
}

/**
 * The errors a form shows: `showError` fields, once `shown` says so. A reference draft is checked by
 * its id, since unpicked text shows its own unresolved error, not a format error (KIND-3).
 */
export function kindFormErrors(kind: ObjectKind, record: { id: string }, draft: Readonly<Record<string, unknown>>, shown: (fieldKey: string, message: string) => string): Record<string, string> {
  const fields = objectSchemas[kind].fields
  const checked: Record<string, unknown> = { ...record, ...draft }
  for (const field of fields) {
    if (field.ui.control === 'reference' && field.references && isObjectKind(field.references)) checked[field.key] = referenceDraftValueId(draft[field.key], field.references)
  }
  const errors = validateObjectFields(objectSchemas[kind], checked)
  return Object.fromEntries(fields.filter((field) => field.ui.showError).map((field) => [field.key, shown(field.key, errors[field.key] ?? '')]))
}
