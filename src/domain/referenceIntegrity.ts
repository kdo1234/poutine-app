import { isObjectKind } from './objectKindConfig'
import { objectSchemas, type ObjectFieldSchema } from './objectSchemas'
import { isReferenceIdOf } from './referenceDraft'
import type { ObjectKind } from './types'
import { scalarText } from './scalarText'

/**
 * KIND-3 at the save boundary: every reference field of a saved object holds the id of an
 * object of its schema `references` kind (a single `id` field, every entry of an `id[]`
 * field, and the person ids nested in task suggestions and paper rows), never a name or a
 * `Name (person_id)` label. Schema-driven (KIND-2): a kind's reference fields come from
 * its schema, so a new kind is checked with no code.
 */

export type ReferenceIntegrityViolation = { field: string; value: string; kind: ObjectKind }

function textOf(value: unknown) {
  return scalarText(value).trim()
}

function fieldViolations(field: ObjectFieldSchema, value: unknown): ReferenceIntegrityViolation[] {
  const violations: ReferenceIntegrityViolation[] = []
  const check = (path: string, entry: unknown, kind: ObjectKind) => {
    const text = textOf(entry)
    if (text && !isReferenceIdOf(text, kind)) violations.push({ field: path, value: text, kind })
  }
  const references = field.references && isObjectKind(field.references) ? field.references : undefined
  if (references && field.type === 'id') check(field.key, value, references)
  if (references && field.type === 'id[]' && Array.isArray(value)) value.forEach((entry, index) => check(`${field.key}[${index}]`, entry, references))
  // Nested person references (their shapes are schema field types, not kinds).
  if (field.type === 'taskSuggestion[]' && Array.isArray(value)) {
    value.forEach((suggestion, index) => {
      const assignees = (suggestion as { assignees?: unknown } | null)?.assignees
      if (Array.isArray(assignees)) assignees.forEach((entry, position) => check(`${field.key}[${index}].assignees[${position}]`, entry, 'person'))
    })
  }
  if (field.type === 'paperRow[]' && Array.isArray(value)) {
    value.forEach((row, index) => check(`${field.key}[${index}].assigneeId`, (row as { assigneeId?: unknown } | null)?.assigneeId, 'person'))
  }
  return violations
}

/** The reference fields of `object` that do not hold an id of their referenced kind. */
export function referenceIntegrityViolations(kind: ObjectKind, object: object): ReferenceIntegrityViolation[] {
  const values = object as Readonly<Record<string, unknown>>
  return objectSchemas[kind].fields.flatMap((field) => fieldViolations(field, values[field.key]))
}

/** Throws ("must be an id (KIND-3)") when a reference field of `object` holds anything but an id. */
export function assertReferenceFieldsHoldIds(kind: ObjectKind, object: object) {
  const violations = referenceIntegrityViolations(kind, object)
  if (violations.length) throw new Error(`A ${kind} reference must be an id (KIND-3): ${violations.map((entry) => `${entry.field} holds "${entry.value}", not a ${entry.kind} id`).join('; ')}.`)
}
