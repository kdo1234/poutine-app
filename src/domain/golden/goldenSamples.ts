import { compareCodePoints } from '../compareCodePoints'
import { normalizeWorkspaceObject, objectSchemas, type ObjectFieldSchema, type ObjectSchema } from '../objectSchemas'
import { objectIdPrefixForKind } from '../objectStorage'
import type { ObjectKind, WorkspaceObject } from '../types'

// Plan 59 (card A2-1): one deterministic sample record per kind, every field of the kind's schema filled, and a second
// value ("b") for each field, so the golden round trip can edit one field at a time. The golden files in
// tests/fixtures/cfg-golden/<kind>/ are what the real writer makes of variant "a". Nothing here is random or clock-based.

export type SampleVariant = 'a' | 'b'

export const goldenKinds = (Object.keys(objectSchemas) as ObjectKind[]).sort(compareCodePoints)

/** The instant every sample record is created and updated at. */
const goldenInstant = '2026-01-01T00:00:00.000Z'

const fixedFieldKeys = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])

export function schemaOf(kind: ObjectKind): ObjectSchema {
  return objectSchemas[kind]
}

/** The fields a golden edit changes one at a time: everything but the base fields. */
export function editableGoldenFields(kind: ObjectKind): ObjectFieldSchema[] {
  return schemaOf(kind).fields.filter((field) => !fixedFieldKeys.has(field.key))
}

export function goldenPath(kind: ObjectKind): string {
  return `${import.meta.dirname}/../../../tests/fixtures/cfg-golden/${kind}/golden.${schemaOf(kind).fileExtension}`
}

type Pair = { a: unknown; b: unknown }

/** Fields whose value must follow a rule the type does not show. A sample that fails normalization is added here. */
const overrides: Record<string, Pair> = {
  'task.sourceChatId': { a: 'chat_260101_010101_ab12', b: 'chat_260102_020202_cd34' },
  'note.sourceChatId': { a: 'chat_260101_010101_ab12', b: 'chat_260102_020202_cd34' },
  'attachment.chatId': { a: 'chat_260101_010101_ab12', b: 'chat_260102_020202_cd34' },
  'source.chatId': { a: 'chat_260101_010101_ab12', b: 'chat_260102_020202_cd34' },
  'task.recurrence': { a: 'daily', b: 'weekly:tue' },
  'routine.cron': { a: '0 5 * * *', b: '30 6 * * 1' },
  'person.emails': { a: ['alpha@example.com', 'beta@example.com'], b: ['gamma@example.com'] },
  'person.primaryEmail': { a: 'alpha@example.com', b: 'beta@example.com' },
  'person.mergedIds': { a: ['person_golden03'], b: ['person_golden04'] },
  'person.external': { a: { origin: 'https://example.com', fetchedAt: '2026-03-04T05:06:07.000Z' }, b: { origin: 'https://example.org' } },
}

/** Fields that change together when one is edited (the writer normalizes them as a set): the others are not compared. */
export const coupledFields: Record<string, readonly string[]> = {
  'person.primaryEmail': ['emails'],
  'person.emails': ['primaryEmail'],
}

function idPrefixOf(kind: ObjectKind, field: ObjectFieldSchema): string | undefined {
  if (field.idPrefix) return field.idPrefix
  return field.references ? objectIdPrefixForKind(field.references) : undefined
}

export function sampleValue(kind: ObjectKind, field: ObjectFieldSchema, variant: SampleVariant): unknown {
  const override = overrides[`${kind}.${field.key}`]
  if (override) return override[variant]
  const a = variant === 'a'
  const word = a ? 'alpha' : 'beta'
  const prefix = idPrefixOf(kind, field)
  switch (field.type) {
    case 'id': return prefix ? `${prefix}_golden0${a ? 2 : 3}` : undefined
    case 'id[]': return prefix ? (a ? [`${prefix}_golden02`, `${prefix}_golden03`] : [`${prefix}_golden04`]) : undefined
    case 'string[]': return a ? ['alpha', 'beta'] : ['gamma']
    case 'string':
    case 'text':
      if (schemaOf(kind).bodyField === field.key) return `${a ? 'First' : 'Changed'} line\n\nSecond paragraph`
      return `${field.key} ${word}`
    case 'number': return a ? 3 : 4
    case 'date': return a ? '2026-03-04' : '2026-03-05'
    case 'datetime': return a ? '2026-03-04T05:06:07.000Z' : '2026-03-05T05:06:07.000Z'
    case 'boolean': return a
    case 'enum': {
      const values = field.enumValues ?? []
      return a ? values[values.length > 1 ? 1 : 0] : values[0]
    }
    case 'taskSuggestion[]': return [{ title: `Suggest ${word}`, assignees: [], urgent: !a }]
    case 'paperRow[]': return a
      ? [{ rowId: 'row_a', type: 'task', height: 72, title: 'Row alpha', urgent: false }]
      : [{ rowId: 'row_b', type: 'note', height: 80, body: 'Row beta' }]
    case 'sourcePage[]': return a
      ? [{ id: 'pg_alpha1', width: 1200, height: 1600, ocrStatus: 'done', ocrEngine: 'apple-vision', ocrAt: '2026-03-04T05:06:07.000Z' }]
      : [{ id: 'pg_beta22', width: 800, height: 600, ocrStatus: 'pending' }]
    case 'table': return { label: word }
  }
}

function fixedValue(kind: ObjectKind, field: ObjectFieldSchema): unknown {
  switch (field.key) {
    case 'id': return `${objectIdPrefixForKind(kind)}_golden01`
    case 'createdAt':
    case 'updatedAt': return goldenInstant
    case 'pinned':
    case 'archived': return false
    default: return undefined
  }
}

/** The sample record of `kind` (variant "a" everywhere), with `edits` set over it, as the schema normalizes it. */
export function goldenRecord(kind: ObjectKind, edits: Record<string, unknown> = {}): WorkspaceObject {
  const input: Record<string, unknown> = {}
  for (const field of schemaOf(kind).fields) {
    const value = fixedFieldKeys.has(field.key) ? fixedValue(kind, field) : sampleValue(kind, field, 'a')
    if (value !== undefined) input[field.key] = value
  }
  return normalizeWorkspaceObject(kind, { ...input, ...edits }, goldenInstant)
}

/** A record's fields as a plain map (no cast): the test compares them one by one. */
export function fieldsOf(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value))
}
