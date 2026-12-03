import { saveFieldsOfKind, readSaveFieldDrafts, type DraftFieldRead } from '../domain/kindDraftFields'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import { referenceDraftValueId, unresolvedReferenceMessage, unresolvedReferenceText } from '../domain/referenceDraft'
import type { ObjectKind } from '../domain/types'

/** A record's saved value for a field key (not its draft). */
export const recordFieldValue = (record: { id: string }, key: string): unknown => (record as Record<string, unknown>)[key]

/** What a form shows: a user-written field's draft (its codec applied), a machine field's record value. */
export function kindFormDraft(kind: ObjectKind, record: { id: string }, draftField: DraftFieldRead): Record<string, unknown> {
  const drafts = readSaveFieldDrafts(saveFieldsOfKind(kind), record, draftField, record.id)
  return Object.fromEntries(objectSchemas[kind].fields.map((field) => [field.key, drafts.has(field.key) ? drafts.get(field.key) : recordFieldValue(record, field.key)]))
}

/** One field a save refuses (SAVE-VALID): its key, its label and what must be corrected. */
export type FieldProblem = { field: string; label: string; message: string }

/** Each field's validation message for the record with its draft. A reference draft is checked by its id (KIND-3). */
function kindFieldErrors(kind: ObjectKind, record: { id: string }, draft: Readonly<Record<string, unknown>>): Record<string, string> {
  const checked: Record<string, unknown> = { ...record, ...draft }
  for (const field of objectSchemas[kind].fields) {
    if (field.ui.control === 'reference' && field.references && isObjectKind(field.references)) checked[field.key] = referenceDraftValueId(draft[field.key], field.references)
  }
  return validateObjectFields(objectSchemas[kind], checked)
}

/**
 * The errors a form shows: `showError` fields, and any other field the panel shows that fails (a refused close names each, so each is outlined), once `shown` says so. A reference draft is checked by
 * its id, since unpicked text shows its own unresolved error, not a format error (KIND-3).
 */
export function kindFormErrors(kind: ObjectKind, record: { id: string }, draft: Readonly<Record<string, unknown>>, shown: (fieldKey: string, message: string) => string): Record<string, string> {
  const errors = kindFieldErrors(kind, record, draft)
  return Object.fromEntries(objectSchemas[kind].fields.filter((field) => field.ui.showError || (!field.ui.panelHidden && errors[field.key])).map((field) => [field.key, shown(field.key, errors[field.key] ?? '')]))
}

/**
 * Every field the person can edit that keeps the record from saving, in the kind's field order, from the same
 * validation the form's errors come from: a refused save names these, one line each, and the panel outlines them.
 * A reference holding typed text nobody picked says so instead (KIND-3).
 */
export function kindFieldProblems(kind: ObjectKind, record: { id: string }, draft: Readonly<Record<string, unknown>>): FieldProblem[] {
  const errors = kindFieldErrors(kind, record, draft)
  return objectSchemas[kind].fields.flatMap((field) => {
    if (field.ui.panelHidden) return []
    const referenceKind = field.ui.control === 'reference' && field.references && isObjectKind(field.references) ? field.references : undefined
    const unpicked = referenceKind ? unresolvedReferenceText(draft[field.key], referenceKind) : ''
    const message = referenceKind && unpicked ? unresolvedReferenceMessage(referenceKind, unpicked) : errors[field.key] ?? ''
    return message ? [{ field: field.key, label: field.label, message }] : []
  })
}
