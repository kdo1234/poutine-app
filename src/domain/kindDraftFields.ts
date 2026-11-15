import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }
import { objectSchemas } from './objectSchemas'
import { dateOnly } from './references'
import { scalarText } from './scalarText'
import { referenceDraftValueId, referenceListDraftIds } from './referenceDraft'
import { normalizedTags } from './taskNoteTags'
import { formatTaskSuggestions, parseTaskSuggestionDraft } from '../eval/taskSuggestionParsing'
import type { ObjectKind, TranscriptTaskSuggestion } from './types'

export type DraftFieldRead = (key: string, field: string, fallback: unknown) => unknown

/**
 * One user-written field of a kind, as a save reads it. A field that is not in the list is
 * machine-written: the save never reads a draft for it, so it can only keep the record's value
 * or be set by `prepareSave` or a call's `overrides`.
 */
export type SaveFieldSpec = {
  key: string
  /** `text`: every scalar a form edits as text (select and date too). `value`: an object field, kept as it is. */
  type: 'text' | 'number' | 'boolean' | 'list' | 'reference' | 'value'
  /** `type = "reference"` or `items = "ids"`: a draft that names no id of this kind saves as empty. */
  references?: ObjectKind
  trim?: true
  /** How the record's value reads as a draft when no draft is staged, and how a draft saves. */
  draftCodec?: 'dateOnly' | 'suggestionText'
  /** `list`: how items are saved. Default: a copy. */
  items?: 'strings' | 'tags' | 'ids'
  /** An empty value: written (default), left out of the file, or the record's value stays. */
  whenEmpty?: 'store' | 'absent' | 'keep'
  /** `store`: the value a record with no such key saves. Default: stays missing. */
  missingAs?: ''
  /** The draft stays after a successful save (a live recording appends to it). */
  keepDraftAfterSave?: true
}

/** The TOML keys a save reads, as `fieldPolicy` holds them. */
type SaveFieldPolicy = Pick<SaveFieldSpec, 'trim' | 'draftCodec' | 'items' | 'whenEmpty' | 'missingAs' | 'keepDraftAfterSave'>

/** One schema field and its TOML keys as a save reads them: the type follows the schema's, so a field's type is written once. */
function saveFieldFromSchema(field: { key: string; type: string; references?: ObjectKind; ui: { control: string } }, policy: SaveFieldPolicy): SaveFieldSpec {
  const type: SaveFieldSpec['type'] = policy.draftCodec === 'suggestionText' ? 'text'
    : field.type === 'boolean' || field.type === 'number' ? field.type
      : field.type === 'string[]' || field.type === 'id[]' ? 'list'
        : field.type === 'table' ? 'value'
          : field.type === 'id' && field.references ? 'reference'
            : 'text'
  const items = policy.items ?? (field.ui.control === 'tag-list' ? 'tags' : undefined)
  return {
    key: field.key,
    type,
    ...(field.references && (type === 'reference' || items === 'ids') ? { references: field.references } : {}),
    ...(policy.trim ? { trim: true as const } : {}),
    ...(policy.draftCodec ? { draftCodec: policy.draftCodec } : {}),
    ...(items ? { items } : {}),
    ...(policy.whenEmpty ? { whenEmpty: policy.whenEmpty } : {}),
    ...(policy.missingAs !== undefined ? { missingAs: policy.missingAs } : {}),
    ...(policy.keepDraftAfterSave ? { keepDraftAfterSave: true as const } : {}),
  }
}

function values(record: object): Readonly<Record<string, unknown>> {
  return record as Readonly<Record<string, unknown>>
}

type FieldPolicies = Record<string, SaveFieldPolicy & { writer: 'user' | 'machine' }>
const kindPolicies = (kindsJson as { kinds: Record<string, { fieldPolicy: FieldPolicies }> }).kinds
const saveFieldsCache = new Map<ObjectKind, readonly SaveFieldSpec[]>()

/** `whenEmpty = "absent"`: the field's file leaves it out when its value is empty (a text or a list), whoever writes it. */
export function leavesFileWhenEmpty(kind: ObjectKind, key: string): boolean {
  return kindPolicies[kind]?.fieldPolicy[key]?.whenEmpty === 'absent'
}

/** A kind's user-written fields in schema order. A field not here is never read from a draft (R7). */
export function saveFieldsOfKind(kind: ObjectKind): readonly SaveFieldSpec[] {
  const known = saveFieldsCache.get(kind)
  if (known) return known
  const policies = kindPolicies[kind]?.fieldPolicy ?? {}
  const fields = objectSchemas[kind].fields
    .filter((field) => policies[field.key]?.writer === 'user')
    .map((field) => saveFieldFromSchema(field, policies[field.key] as SaveFieldPolicy))
  saveFieldsCache.set(kind, fields)
  return fields
}

/** The record's value as a draft of this field reads when no draft is staged. */
function saveFieldFallback(field: SaveFieldSpec, current: unknown): unknown {
  if (field.draftCodec === 'dateOnly') return dateOnly(current as string | undefined)
  if (field.draftCodec === 'suggestionText') return formatTaskSuggestions((current ?? []) as TranscriptTaskSuggestion[])
  return current
}

/** The drafts the user holds now, read once before anything waits: a closing panel discards its drafts. */
export function readSaveFieldDrafts(fields: readonly SaveFieldSpec[], record: object, draftField: DraftFieldRead, objectId: string): ReadonlyMap<string, unknown> {
  const drafts = new Map<string, unknown>()
  for (const field of fields) drafts.set(field.key, draftField(objectId, field.key, saveFieldFallback(field, values(record)[field.key])))
  return drafts
}

/** What a number field's draft holds: plain decimal digits only, so `0x10`, `1e3` and `1,000` are refused, never read as something else (lens-data 11). */
export function numberDraftValue(draft: unknown): number | 'empty' | 'invalid' {
  if (draft === undefined || draft === null) return 'empty'
  if (typeof draft === 'number') return Number.isFinite(draft) ? draft : 'invalid'
  if (typeof draft !== 'string') return 'invalid'
  const text = draft.trim()
  if (!text) return 'empty'
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : 'invalid'
}

function applyListField(output: Record<string, unknown>, field: SaveFieldSpec, draft: unknown) {
  if (field.items === 'ids') {
    output[field.key] = referenceListDraftIds(draft, field.references as ObjectKind)
    return
  }
  const held: unknown = Array.isArray(draft) ? draft : output[field.key]
  if (!Array.isArray(held)) return
  const list = held as unknown[]
  const items = field.items === 'strings' ? list.map(String) : field.items === 'tags' ? normalizedTags(list) : [...list]
  if (items.length === 0 && field.whenEmpty === 'absent') delete output[field.key]
  else if (items.length > 0 || field.whenEmpty !== 'keep') output[field.key] = items
}

function applyScalarField(output: Record<string, unknown>, field: SaveFieldSpec, draft: unknown) {
  if (field.draftCodec === 'suggestionText') {
    output[field.key] = parseTaskSuggestionDraft(typeof draft === 'string' ? draft : '')
    return
  }
  if (field.type === 'value') {
    if (draft !== undefined) output[field.key] = draft
    return
  }
  if (field.type === 'boolean') {
    output[field.key] = draft === true
    return
  }
  if (field.type === 'number') {
    const value = numberDraftValue(draft)
    // An emptied number leaves the file; an invalid one never gets here (the editor state refuses it).
    if (value === 'empty') delete output[field.key]
    else if (value !== 'invalid') output[field.key] = value
    return
  }
  const text = field.type === 'reference'
    ? referenceDraftValueId(draft, field.references as ObjectKind)
    : typeof draft === 'string' ? (field.trim ? draft.trim() : draft) : draft === undefined || draft === null ? draft : scalarText(draft)
  if (text !== '' && text !== undefined && text !== null) output[field.key] = text
  else if (field.whenEmpty === 'absent') delete output[field.key]
  else if (field.whenEmpty !== 'keep') output[field.key] = text === '' ? '' : field.missingAs ?? output[field.key]
}

/** The record with the read drafts on it. Machine fields are not in `fields`, so they stay the record's. */
export function assembleSavedFields<R extends object>(fields: readonly SaveFieldSpec[], record: R, drafts: ReadonlyMap<string, unknown>, updatedAt: string): R {
  const output: Record<string, unknown> = { ...(record as object) }
  for (const field of fields) {
    if (field.type === 'list') applyListField(output, field, drafts.get(field.key))
    else applyScalarField(output, field, drafts.get(field.key))
  }
  output.updatedAt = updatedAt
  return output as R
}

function comparableDraftValue(field: SaveFieldSpec, value: unknown): string {
  if (field.draftCodec === 'suggestionText') return JSON.stringify(parseTaskSuggestionDraft(typeof value === 'string' ? value : ''))
  if (field.type === 'boolean') return String(value === true)
  if (field.type === 'value') return JSON.stringify(value ?? null)
  if (field.type === 'list') {
    const held: unknown[] = Array.isArray(value) ? value : []
    const list = field.items === 'ids' ? [...new Set(held)] : held // a save writes each id once
    return JSON.stringify(field.items === 'tags' ? normalizedTags(list) : field.items === 'strings' ? list.map(String) : list)
  }
  const text = value === undefined || value === null ? '' : typeof value === 'string' ? value : scalarText(value)
  return field.trim || field.type === 'reference' ? text.trim() : text
}

/** Would a save write this field differently from the record? Unpicked reference text counts as a change. */
function saveFieldDraftChanged(field: SaveFieldSpec, record: object, draftField: DraftFieldRead, objectId: string): boolean {
  const base = saveFieldFallback(field, values(record)[field.key])
  if (field.whenEmpty === 'keep' && comparableDraftValue(field, draftField(objectId, field.key, base)) === comparableDraftValue(field, field.type === 'list' ? [] : '')) return false // a save keeps the record's value for an emptied draft
  return comparableDraftValue(field, draftField(objectId, field.key, base)) !== comparableDraftValue(field, base)
}

/** The one change check: does any user-written field's draft differ from the record? */
export function saveFieldDraftsChanged(fields: readonly SaveFieldSpec[], record: object, draftField: DraftFieldRead, objectId: string): boolean {
  return fields.some((field) => saveFieldDraftChanged(field, record, draftField, objectId))
}

/** What a field's draft starts from: what a panel opened on the record shows. */
function baseDraftValue(field: SaveFieldSpec, current: unknown): unknown {
  const fallback = saveFieldFallback(field, current)
  if (field.type === 'list') return Array.isArray(fallback) ? [...(fallback as unknown[])] : []
  if (field.type === 'boolean') return fallback === true
  if (field.type === 'value') return fallback
  return fallback ?? ''
}

/** The one base draft: the record's user-written fields, under their draft keys. */
export function baseDraftFieldsFromSaveFields(fields: readonly SaveFieldSpec[], record: object | undefined): Record<string, unknown> {
  if (!record) return {}
  return Object.fromEntries(fields.map((field) => [field.key, baseDraftValue(field, values(record)[field.key])]))
}

/** The draft fields a successful save clears when they equal what it wrote. */
export function cleanupDraftKeysFromSaveFields(fields: readonly SaveFieldSpec[]): ReadonlySet<string> {
  return new Set(fields.filter((field) => !field.keepDraftAfterSave).map((field) => field.key))
}
