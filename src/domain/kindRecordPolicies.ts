import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }
import { compareCodePoints } from './compareCodePoints'
import { learnDayKey } from './learnDayStart'
import { localDateKey } from './dateKeys'
import { assembleSavedFields, readSaveFieldDrafts, saveFieldsOfKind, type DraftFieldRead } from './kindDraftFields'
import { appendUniqueNonEmpty, firstNonEmptyString, mergeIdArrays } from './mergeHelpers'
import { objectBaseFieldKeys, objectSchemas } from './objectSchemas'
import { normalizedTags } from './taskNoteTags'
import type { ObjectKind, ObjectKindRecordMap } from './types'

type Policy = { combine?: 'first' | 'union' | 'any' | 'every' | 'latest' | 'append' | 'survivor'; combineGroup?: string; clone?: boolean; blank?: unknown; defaultFrom?: 'today' | 'learnDay' | 'now'; whenEmpty?: string; items?: string }
const kinds = (kindsJson as { kinds: Record<string, { fieldPolicy: Record<string, Policy> }> }).kinds
const policyOf = (kind: ObjectKind, key: string): Policy => kinds[kind]?.fieldPolicy[key] ?? {}
const fieldKeys = (kind: ObjectKind) => objectSchemas[kind].fields.map((field) => field.key).filter((key) => !objectBaseFieldKeys.has(key))

const valuesOf = (record: object) => record as Record<string, unknown>
const isFilled = (value: unknown) => value !== undefined && value !== null && value !== ''

/** One field's merged value for the rules that read plain values: the first filled, any or every true, the latest by code point. */
export function combinedScalar(how: 'first' | 'any' | 'every' | 'latest', values: readonly unknown[]): unknown {
  if (how === 'first') return firstNonEmptyString(values as (string | undefined)[])
  if (how === 'any') return values.some((value) => value === true)
  if (how === 'every') return values.every((value) => value === true)
  return [...(values.filter(isFilled) as string[])].sort(compareCodePoints).at(-1)
}

/** The merged record's fields, by each field's `combine`. Code on top decides what a rule can't (a body, a status). `ordered` starts with the survivor. */
export function combinedRecord<K extends ObjectKind>(kind: K, survivor: ObjectKindRecordMap[K], ordered: readonly ObjectKindRecordMap[K][]): ObjectKindRecordMap[K] {
  const output = { ...survivor }
  const setField = (key: string, value: unknown) => { Reflect.set(output, key, value) }
  const values = (key: string) => ordered.map((record) => valuesOf(record)[key])
  const groupsDone = new Set<string>()
  for (const key of fieldKeys(kind)) {
    const policy = policyOf(kind, key)
    if (policy.combineGroup) {
      if (groupsDone.has(policy.combineGroup)) continue
      groupsDone.add(policy.combineGroup)
      const members = fieldKeys(kind).filter((member) => policyOf(kind, member).combineGroup === policy.combineGroup)
      // The group's fields stay one set, from the first record that holds either half of them.
      const from = ordered.find((record) => members.some((member) => isFilled(valuesOf(record)[member])))
      for (const member of members) setField(member, from ? valuesOf(from)[member] || undefined : undefined)
      continue
    }
    const how = policy.combine ?? 'first'
    if (how === 'survivor') continue
    if (how === 'first' || how === 'any' || how === 'every' || how === 'latest') setField(key, combinedScalar(how, values(key)))
    else if (how === 'append') setField(key, appendUniqueNonEmpty(values(key) as (string | undefined)[]) ?? valuesOf(output)[key])
    else {
      const lists = values(key).map((value) => (Array.isArray(value) ? value as string[] : []))
      const merged = policy.items === 'tags' || objectSchemas[kind].fields.find((field) => field.key === key)?.ui.control === 'tag-list' ? normalizedTags(lists.flat()) : mergeIdArrays(lists)
      if (merged.length === 0 && policy.whenEmpty === 'absent') Reflect.deleteProperty(output, key)
      else setField(key, merged)
    }
  }
  return output
}

const clonedFieldsOf = (kind: ObjectKind) => saveFieldsOfKind(kind).filter((field) => policyOf(kind, field.key).clone !== false)

/** The drafts a clone starts from: the user's fields, as the panel holds them, except `clone = false`. */
export function clonedFieldDrafts(kind: ObjectKind, record: { id: string }, draftField: DraftFieldRead): Record<string, unknown> {
  return Object.fromEntries(readSaveFieldDrafts(clonedFieldsOf(kind), record, draftField, record.id))
}

/** The same fields as a clone's record: reference drafts as the ids they hold. */
export function clonedFields(kind: ObjectKind, record: { id: string }, draftField: DraftFieldRead): Record<string, unknown> {
  const fields = clonedFieldsOf(kind)
  const { updatedAt: _updatedAt, ...saved } = assembleSavedFields(fields, {}, readSaveFieldDrafts(fields, record, draftField, record.id), '') as Record<string, unknown>
  return saved
}

/** A field's value in a new record. Undefined: left out of the record and the file. */
export function blankFieldValue(kind: ObjectKind, key: string, now: Date): unknown {
  const field = objectSchemas[kind].fields.find((item) => item.key === key)
  const policy = policyOf(kind, key)
  if (policy.defaultFrom === 'learnDay') return learnDayKey(now)
  if (policy.defaultFrom === 'today' || policy.blank === 'today') return localDateKey(now)
  if (policy.defaultFrom === 'now') return now.toISOString()
  if (policy.blank !== undefined) return policy.blank
  if (field?.default !== undefined) return field.default
  if (field?.type === 'boolean') return false
  if (field?.type === 'string[]' || field?.type === 'id[]') return policy.whenEmpty === 'absent' ? undefined : []
  return undefined
}
