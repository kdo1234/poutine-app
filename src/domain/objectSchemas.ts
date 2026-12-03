import { deepEqual } from './deepEqual'
import type { InvalidObjectFields, ObjectKind, TranscriptTaskSuggestion, WorkspaceObject } from './types'
import { isCalendarDateKey, nowDate } from './dateKeys'
import { isPoutineId, type IdPrefix } from './ids'
import { listEnumOptionLabels } from './enumLabels'
import { uniqueObjectReferenceIds } from './objectReferenceIds'
import { isConfiguredObjectId, objectPathForId } from './objectStorage'
import { kindFacts, kindNames } from './kindData'
import { unknownErrorMessage, unknownScalarText } from './unknownText'
import { recordHooks } from './recordHooks.generated'
import { normalizePaperRow } from './paperRowSchema'
import { normalizeSourcePage } from './sourcePageSchema'
import { validateTaskRecurrence } from './taskRecurrence'
import { validateCronExpression } from './cron'

export type ObjectFieldType = 'id' | 'string' | 'text' | 'number' | 'date' | 'datetime' | 'boolean' | 'enum' | 'string[]' | 'id[]' | 'taskSuggestion[]' | 'paperRow[]' | 'sourcePage[]' | 'table'
type UiControl = 'text' | 'textarea' | 'date' | 'datetime' | 'checkbox' | 'select' | 'reference' | 'reference-list' | 'tag-list'

export interface ObjectFieldSchema {
  key: string
  label: string
  type: ObjectFieldType
  required?: boolean
  enumValues?: readonly string[]
  references?: ObjectKind
  /** A delete of the referenced object is refused while this field points at it (A5 `block`). */
  onDelete?: 'block'
  idPrefix?: IdPrefix
  default?: unknown
  /** A text format the field's value must follow (`recurrence`: a task recurrence rule, FR24; `cron`: a routine's When, B15). */
  format?: 'recurrence' | 'cron'
  ui: {
    control: UiControl
    order: number
    lineMode?: 'single-line' | 'multiline'
    /** Stored and validated, but not rendered by the generic panel form. */
    panelHidden?: boolean
    /** Placeholder text for input controls; defaults to the field's label. */
    placeholder?: string
    /** A named field icon (`SchemaFieldIcons`). */
    icon?: 'letterF' | 'letterL' | 'title' | 'status' | 'favorite' | 'urgent' | 'due' | 'completed' | 'letterP'
    /** Drawn disabled; needs `writer = "machine"`. */
    readOnly?: boolean
    /** A rule-language condition over `record` and `today`; false hides the field and keeps its draft. */
    showWhen?: string
    platforms?: readonly ('desktop' | 'ipad' | 'iphone')[]
    slot?: 'location' | 'title' | 'body' | 'after'
    panelLabel?: string
    optionLabels?: Readonly<Record<string, string>>
    inline?: boolean
    fullWidth?: boolean
    /** `false`: no mic. */
    dictation?: boolean
    focusWhen?: 'new'
    showError?: boolean
    widget?: string
    widgetFields?: readonly string[]
    [key: string]: unknown
  }
}

export interface ObjectSchema {
  kind: ObjectKind
  format: `poutine.${ObjectKind}.v1`
  tableName: string
  vaultDirectory: string
  fileExtension: 'md' | 'toml'
  displayField: string
  fields: readonly ObjectFieldSchema[]
  /** True if the object is stored as a markdown document with TOML frontmatter */
  markdownDocument?: boolean
  /** Name of the field that holds the document body text (stored after frontmatter) */
  bodyField?: string
  /** True if the object can have associated asset files in a sibling assets directory */
  hasAssets?: boolean
  /** Folder holding each object's asset folder (`<assetDirectory>/<id>/`) when it isn't
   *  `<vaultDirectory>/assets` (source: `assets`); the
   *  Swift capture target reads the same schema value (RULE-1). */
  assetDirectory?: string
  /** Date field that leads the kind's reference labels ("Sun, May 10 · Standup"):
   *  objects of the kind are told apart by their date (transcripts, papers). */
  referenceLabelDateField?: string
  /** The kind is on the calendar, dated by this field (descriptor `[calendar]`). */
  calendar?: { readonly dateField: string }
  /** The kind as the target of reference fields (descriptor `[referenceTarget]`). */
  referenceTarget?: ObjectReferenceTargetConfig
  /** The sandbox agent may create and patch objects of the kind (descriptor `[sandbox] writable`; SEC opt-in). */
  sandboxWritable?: boolean
  /** A card can be made from selected text of its objects (descriptor `[cards] fromSelection`). */
  cardsFromSelection?: boolean
  /** Its markdown body's links feed the backlink index (descriptor `[links] bodyBacklinks`). */
  bodyBacklinks?: boolean
}

interface ObjectReferenceTargetConfig {
  /** A reference field can create one from the typed text. */
  readonly creatable?: boolean
  /** How: a saved object with the text as its display field (default), or a named draft panel. */
  readonly createFrom?: 'displayField' | 'namedDraft'
}

/** JSON has no `undefined`, and these two `ui` keys are always present on a field (the parity snapshots show them). */
function viewField(field: ObjectFieldSchema): ObjectFieldSchema {
  const { control, order, lineMode, placeholder, ...restUi } = field.ui
  return { ...field, ui: { control, order, lineMode, placeholder, ...restUi } }
}

function kindSchemasView(): Record<ObjectKind, ObjectSchema> {
  const schemas = kindFacts as Record<ObjectKind, { schema: ObjectSchema }>
  const out = {} as Record<ObjectKind, ObjectSchema>
  for (const kind of kindNames) out[kind] = { ...schemas[kind].schema, fields: schemas[kind].schema.fields.map(viewField) }
  return out
}

export const objectSchemas: Record<ObjectKind, ObjectSchema> = kindSchemasView()

export function yamlFormatForKind(kind: ObjectKind) {
  return objectSchemas[kind].format
}

/** Every kind has one format, `poutine.<kind>.v1`. A kind's record rules beyond its schema fields are its `record` hook (`recordHooks.generated.ts`, KIND-2). */

export function vaultPathForObject(kind: ObjectKind, id: string) {
  return objectPathForId(kind, id)
}

/**
 * Keys of the fields a user types into (string/text values edited in a text or
 * textarea control). Panels debounce autosave while only these change, so new
 * kinds get typing-friendly autosave from their schema alone.
 */
export function freeTextFieldKeys(schema: ObjectSchema): string[] {
  return schema.fields
    .filter((field) => field.key !== 'id')
    .filter((field) => field.type === 'string' || field.type === 'text')
    .filter((field) => field.ui.control === 'text' || field.ui.control === 'textarea')
    .map((field) => field.key)
}

/** The keys every object carries and only the app writes (`id`, `createdAt`, `updatedAt`, `pinned`, `archived`): the first
 *  five of a kind's fieldPolicy with `writer = "machine"`. The one list the creation, panel, list-row and read-model code share. */
export const objectBaseFieldKeys: ReadonlySet<string> = new Set(
  Object.entries(kindFacts[kindNames[0] ?? 'note'].fieldPolicy).slice(0, 5).filter(([, policy]) => policy.writer === 'machine').map(([key]) => key),
)

/** A `createdAt` stamp as text, or null when the value is not one. Objects store it as a string. */
function createdAtText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text.length > 0 ? text : null
}

/** True when two stamps are the same text or the same instant. */
function sameCreatedAt(left: string, right: string): boolean {
  if (left === right) return true
  const a = Date.parse(left)
  const b = Date.parse(right)
  return !Number.isNaN(a) && a === b
}

/**
 * Editing must not change `createdAt` (a machine-written base field). Null when there is no
 * previous stamp to keep, or the next stamp is that same instant.
 */
export function createdAtChangeError(
  previous: { id?: unknown; createdAt?: unknown } | null | undefined,
  next: { id?: unknown; createdAt?: unknown },
): string | null {
  const before = previous ? createdAtText(previous.createdAt) : null
  if (!before) return null
  const after = createdAtText(next.createdAt)
  if (after && sameCreatedAt(before, after)) return null
  const id = typeof next.id === 'string' ? next.id : typeof previous?.id === 'string' ? previous.id : 'this object'
  return `Refusing to save ${id}: editing must not change createdAt (${before} → ${after ?? 'none'}).`
}

/** An edit keeps the id it was based on, and the id is one of the kind it is saved as (STORE-4). */
export function identityChangeError(previous: { id?: unknown }, kind: ObjectKind, next: { id?: unknown }): string | null {
  if (typeof next.id !== 'string' || typeof previous.id !== 'string') return 'Refusing to save: the object has no id.'
  if (previous.id !== next.id) return `Refusing to save ${next.id}: editing must not change the id (${previous.id}).`
  if (!isConfiguredObjectId(next.id, kind)) return `Refusing to save ${next.id}: the id is not a ${kind} id.`
  return null
}

export function editableFields(schema: ObjectSchema) {
  return schema.fields
    .filter((field) => !objectBaseFieldKeys.has(field.key) && !['type', 'sequence', 'sourceChatMessageId', 'sourcePaperRowId', 'recurrenceSuccessorDate'].includes(field.key))
    .filter((field) => !field.ui.panelHidden)
    .sort((a, b) => a.ui.order - b.ui.order)
}

export type NormalizeObjectOptions = {
  /**
   * FR33 (a read of a file): a field out of shape does not refuse the whole record. The record
   * holds the field's default ('' for a required text, nothing for an optional field) and lists
   * it in `invalidFields` with the reason. The id is never read leniently, and a file with no value for a required field never gets here (`assertRequiredFieldsPresent` in objectYaml.ts).
   */
  keepInvalidFields?: boolean
}

export function normalizeObjectFromSchema<T extends WorkspaceObject>(schema: ObjectSchema, input: Record<string, unknown>, now = nowDate().toISOString(), options: NormalizeObjectOptions = {}): T {
  const output: Record<string, unknown> = {}
  const invalidFields: InvalidObjectFields = {}
  for (const schemaField of schema.fields) {
    const value = input[schemaField.key]
    const lenient = options.keepInvalidFields === true && schemaField.key !== 'id'
    try {
      if (schemaField.format === 'cron' && typeof value === 'string' && value.trim() === '') throw new Error(`${schemaField.label} is empty.`)
      if (lenient && schemaField.type === 'enum' && schemaField.required && typeof value === 'string' && value.trim() === '') throw new Error(`${schemaField.label} is empty.`)
      if (!fieldHasValue(value)) {
        if (schemaField.default !== undefined) output[schemaField.key] = structuredClone(schemaField.default)
        else if (schemaField.required) throw new Error(`Missing required field: ${schema.kind}.${schemaField.key}`)
        else if (schemaField.key === 'createdAt' || schemaField.key === 'updatedAt') output[schemaField.key] = now
        continue
      }
      const normalized = normalizeFieldValue(schemaField, value)
      // A Markdown-stored body is read back with LF endings (the reader normalizes CRLF), so it is written that way.
      output[schemaField.key] = schema.markdownDocument === true && schemaField.key === schema.bodyField && typeof normalized === 'string' ? normalized.replace(/\r\n/gu, '\n') : normalized
    } catch (error) {
      if (!lenient) throw error
      const shown = invalidFieldShownValue(schemaField, now, value)
      if (shown !== undefined) output[schemaField.key] = shown
      invalidFields[schemaField.key] = { message: unknownErrorMessage(error), ...(shown !== undefined ? { shown } : {}) }
    }
  }
  if (Object.keys(invalidFields).length > 0) output.invalidFields = invalidFields
  const normalize = recordHooks[schema.kind].recordNormalize
  return (normalize ? normalize(output) : output) as T
}

/** What a record holds for a field read out of shape: for a list, the entries that are fine on their own (so editing the list keeps them); else its default, '' for a required text, the read time for a required date-time, else nothing. */
function invalidFieldShownValue(schemaField: ObjectFieldSchema, now: string, value?: unknown): unknown {
  const entries = validListEntries(schemaField, value)
  if (entries !== undefined) return entries
  if (schemaField.default !== undefined) return structuredClone(schemaField.default)
  if (!schemaField.required) return undefined
  return schemaField.type === 'datetime' ? now : ''
}

function validListEntries(schemaField: ObjectFieldSchema, value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined
  if (schemaField.type === 'id[]') {
    const ids = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '' && isPoutineId(item, schemaField.idPrefix))
    return schemaField.references ? uniqueObjectReferenceIds(ids) : ids
  }
  const rows = rowFieldTypes[schemaField.type]
  if (rows) return value.map(rows.normalize).filter((row) => typeof row !== 'string')
  return undefined
}

/** The fields of `value` still holding what an out-of-shape read put there (FR33): unchanged
 *  since the read, so a save keeps the file's own text for them. */
export function unchangedInvalidFieldKeys(value: Record<string, unknown>): string[] {
  const invalid = value.invalidFields as InvalidObjectFields | undefined
  if (!invalid) return []
  return Object.entries(invalid)
    .filter(([key, entry]) => fieldHasValue(value[key]) ? deepEqual(value[key], entry.shown) : !fieldHasValue(entry.shown))
    .map(([key]) => key)
}

/** `record` with the out-of-shape marks (FR33) of the fields the user edited dropped: an edit that
 *  lands on the stand-in itself is still an edit, so the save writes it instead of the file's text.
 *  The one place a draft-to-record apply clears the marks; callers name the edited keys (the
 *  draft holds a field only once `patchFieldDraft` put it there). */
export function dropEditedInvalidFields<T extends { invalidFields?: InvalidObjectFields }>(record: T, editedKeys: Iterable<string>): T {
  const invalid = record.invalidFields
  if (!invalid) return record
  const remaining = { ...invalid }
  for (const key of editedKeys) delete remaining[key]
  if (Object.keys(remaining).length === Object.keys(invalid).length) return record
  const { invalidFields: _dropped, ...rest } = record
  return (Object.keys(remaining).length > 0 ? { ...rest, invalidFields: remaining } : rest) as T
}

export function normalizeWorkspaceObject<T extends WorkspaceObject>(kind: ObjectKind, input: Record<string, unknown>, now = nowDate().toISOString(), options: NormalizeObjectOptions = {}): T {
  return normalizeObjectFromSchema<T>(objectSchemas[kind], input, now, options)
}

/** The required fields with no default that `fields`, as a file or a merge holds them, have no
 *  value for. Such a file is refused, never read with a stand-in value. */
export function missingRequiredFieldKeys(schema: ObjectSchema, fields: Record<string, unknown>): string[] {
  return schema.fields
    .filter((schemaField) => schemaField.required && schemaField.default === undefined && !fieldHasValue(fields[schemaField.key]))
    .map((schemaField) => schemaField.key)
}

export function requiredFieldsHaveValues(schema: ObjectSchema, value: Record<string, unknown>) {
  return schema.fields
    .filter((schemaField) => schemaField.required)
    .every((schemaField) => fieldHasValue(value[schemaField.key]) || schemaField.default !== undefined)
}

export function validateFieldWithSchema(schemaField: ObjectFieldSchema, value: unknown) {
  if (!fieldHasValue(value)) {
    if (schemaField.required && schemaField.default === undefined) return `${schemaField.label} must not be empty.`
    return ''
  }
  if (schemaField.type === 'boolean') {
    if (typeof value !== 'boolean') return `${schemaField.label} must be true or false.`
    return ''
  }
  if (schemaField.type === 'enum') {
    if (typeof value !== 'string') throw wrongTypeError(schemaField, `one of ${schemaField.enumValues?.join(', ') ?? 'its values'}`, value)
    const text = value
    if (!schemaField.enumValues?.includes(text)) return `${schemaField.label} must be one of ${listEnumOptionLabels(schemaField.enumValues ?? [])}.`
    return ''
  }
  if (schemaField.type === 'id') {
    if (typeof value !== 'string') throw wrongTypeError(schemaField, 'an id', value)
    const text = value
    if (!isPoutineId(text, schemaField.idPrefix)) return `${schemaField.label} must be a valid ${schemaField.idPrefix ?? 'Poutine'} ID.`
    return ''
  }
  if (schemaField.type === 'id[]') {
    if (!Array.isArray(value)) return `${schemaField.label} must be a list of IDs.`
    const invalid = value.map(String).find((item) => !isPoutineId(item, schemaField.idPrefix))
    if (invalid) return `${schemaField.label} contains an invalid ${schemaField.idPrefix ?? 'Poutine'} ID: ${invalid}.`
    return ''
  }
  const rows = rowFieldTypes[schemaField.type]
  if (rows) {
    if (!Array.isArray(value)) return `${schemaField.label} must be a list.`
    const invalid = value.map(rows.normalize).find((item) => typeof item === 'string')
    if (invalid) return `${schemaField.label} ${invalid}.`
    return ''
  }
  if (schemaField.type === 'string[]' && !Array.isArray(value)) return `${schemaField.label} must be a list.`
  if (schemaField.type === 'date') {
    const text = String(value)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${schemaField.label} must be a date in YYYY-MM-DD format.`
    if (!isCalendarDateKey(text)) return `${schemaField.label} must be a real date in YYYY-MM-DD format.`
    return ''
  }
  if (schemaField.format === 'recurrence') return validateTaskRecurrence(String(value))
  if (schemaField.format === 'cron') return validateCronExpression(String(value))
  if (schemaField.type === 'number' && !Number.isFinite(Number(value))) return `${schemaField.label} must be a number.`
  if (schemaField.type === 'datetime') {
    const text = String(value)
    if (Number.isNaN(new Date(text).getTime())) return `${schemaField.label} must be a valid date and time.`
  }
  return ''
}

/** Each field's problem; a field a file held out of shape (FR33) shows its read error until it is edited. */
export function validateObjectFields(schema: ObjectSchema, value: Record<string, unknown>) {
  const invalid = value.invalidFields as InvalidObjectFields | undefined
  const unchangedInvalid = new Set(unchangedInvalidFieldKeys(value))
  return Object.fromEntries(
    schema.fields
      .map((schemaField) => [schemaField.key, unchangedInvalid.has(schemaField.key) ? invalid?.[schemaField.key]?.message ?? '' : validateFieldWithSchema(schemaField, value[schemaField.key])] as const)
      .filter(([, message]) => Boolean(message)),
  )
}

export function deriveFieldLabel(key: string) {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase()
}

/** How a wrong-typed value reads in its read error (VF2). */
function foundValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return 'a list'
  if (value instanceof Date) return 'a date'
  return value && typeof value === 'object' ? 'a table' : 'nothing'
}

/**
 * A field whose value has the wrong type (VF2): the object is a typed read error, shown through
 * the live read errors (SE4); the file is left as it is and nothing is coerced or saved back.
 */
function wrongTypeError(schemaField: ObjectFieldSchema, expected: string, value: unknown): Error {
  return new Error(`\`${schemaField.key}\` must be ${expected}, found ${foundValue(value)}`)
}

/** Text of a text-like field: a string, or a whole number (the one lossless widening, VF2). `version = 1.10` has already lost its zero. */
function fieldText(schemaField: ObjectFieldSchema, value: unknown, expected = 'text'): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isSafeInteger(value)) return `${value}`
  throw wrongTypeError(schemaField, expected, value)
}

/** A TOML date-time with no zone (`2026-05-11T10:05:00`): its instant depends on the device (VF3). */
function isZonelessTomlDate(value: Date): boolean {
  const local = (value as Date & { isLocal?: () => boolean }).isLocal
  return typeof local === 'function' && local.call(value)
}

/** RFC 3339 with `Z` or an offset, parsed by its fields (never `new Date(string)`, so V8 and JSC agree; VF3). */
const rfc3339DateTime = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?([Zz]|([+-])(\d{2}):(\d{2}))$/u

/** The instant of an RFC 3339 date-time with a zone, as a UTC ISO string with milliseconds; null for anything else. */
export function parseRfc3339DateTime(text: string): string | null {
  const match = rfc3339DateTime.exec(text)
  if (!match) return null
  const [, year, month, day, hour, minute, second, fraction, zone, sign, offsetHours, offsetMinutes] = match
  const millis = Math.floor(Number(`0${fraction ?? ''}`) * 1000)
  const monthNumber = Number(month)
  const dayNumber = Number(day)
  const hourNumber = Number(hour)
  const minuteNumber = Number(minute)
  const secondNumber = Number(second)
  if (monthNumber < 1 || monthNumber > 12 || dayNumber < 1 || dayNumber > 31 || hourNumber > 23 || minuteNumber > 59 || secondNumber > 60) return null
  // setUTCFullYear, not Date.UTC: Date.UTC reads a year under 100 as 19xx (Go's zero time, 0001-01-01).
  const local = new Date(0)
  local.setUTCFullYear(Number(year), monthNumber - 1, dayNumber)
  local.setUTCHours(hourNumber, minuteNumber, secondNumber, millis)
  const utc = local.getTime()
  const offset = (zone ?? '').toUpperCase() === 'Z' ? 0 : (sign === '-' ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes))
  const instant = new Date(utc - offset * 60_000)
  // A day the month does not have (Feb 30) rolls over in Date.UTC: refused.
  if (new Date(utc).getUTCDate() !== dayNumber) return null
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString()
}

function normalizeFieldValue(schemaField: ObjectFieldSchema, value: unknown) {
  if (schemaField.type === 'boolean') {
    if (typeof value !== 'boolean') throw wrongTypeError(schemaField, 'true/false', value)
    return value
  }
  if (schemaField.type === 'table') return normalizeFlatTable(schemaField, value)
  if (schemaField.type === 'string[]' || schemaField.type === 'id[]') {
    if (!Array.isArray(value)) throw wrongTypeError(schemaField, 'a list', value)
    const texts = value.map((item: unknown) => fieldText(schemaField, item, 'a list of text'))
    // A blank entry is dropped (a lossless repair, D2). Text entries are trimmed; an id entry is
    // kept as written, so a padded id is refused below, never trimmed into a valid one (D9).
    const items = schemaField.type === 'id[]' ? texts.filter((item) => item.trim()) : texts.map((item) => item.trim()).filter(Boolean)
    if (schemaField.type === 'id[]') {
      const invalid = items.find((item) => !isPoutineId(item, schemaField.idPrefix))
      if (invalid) throw new Error(`Invalid ID for ${schemaField.key}: ${invalid}`)
      if (schemaField.references) return uniqueObjectReferenceIds(items)
    }
    // A tag list keeps each exact tag once, first kept, order kept ("A" and "a" stay two: filters compare exactly).
    return schemaField.ui.control === 'tag-list' ? [...new Set(items)] : items
  }
  const rows = rowFieldTypes[schemaField.type]
  if (rows) {
    if (!Array.isArray(value)) throw new Error(`Expected array field: ${schemaField.key}`)
    const normalized = value.map(rows.normalize)
    const invalid = normalized.find((item) => typeof item === 'string')
    if (invalid) throw new Error(`Invalid ${rows.noun} for ${schemaField.key}: ${invalid}`)
    return normalized
  }
  if (schemaField.type === 'enum') {
    const text = String(value)
    if (!schemaField.enumValues?.includes(text)) throw new Error(`Invalid enum value for ${schemaField.key}: ${text}`)
    return text
  }
  if (schemaField.type === 'id') {
    const text = String(value)
    if (!isPoutineId(text, schemaField.idPrefix)) throw new Error(`Invalid ID for ${schemaField.key}: ${text}`)
    return text
  }
  if (schemaField.type === 'date') {
    // A date-time in a date field takes the day it was written with (FR33): a TOML date or
    // date-time keeps its written text, and a date-time string starts with its day.
    const written = value instanceof Date ? value.toISOString() : fieldText(schemaField, value, 'a date')
    const text = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}/u.test(written) ? written.slice(0, 10) : written
    // A day that does not exist (2026-02-30) is refused, never rolled over to another (FR24).
    if (!isCalendarDateKey(text)) throw new Error(`Invalid date for ${schemaField.key}: ${text}`)
    return text
  }
  if (schemaField.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw wrongTypeError(schemaField, 'a number', value)
    const number = value
    // TOML readers refuse an integer they cannot hold exactly, so it is never written (VF1).
    if (Number.isInteger(number) && !Number.isSafeInteger(number)) throw new Error(`${schemaField.label}: number too large`)
    return number
  }
  if (schemaField.type === 'datetime') {
    // RFC 3339 only (VF3): a TOML offset date-time or a string with `Z` or an offset; the
    // offset is normalized to `Z` (the instant is kept). Zone-less and loose text is refused.
    if (value instanceof Date) {
      if (isZonelessTomlDate(value) || Number.isNaN(value.getTime())) throw wrongTypeError(schemaField, 'a date-time with Z or an offset', value)
      // The instant in UTC: a TOML date's own toISOString keeps the offset it was written with.
      return new Date(value.getTime()).toISOString()
    }
    const instant = typeof value === 'string' ? parseRfc3339DateTime(value.trim()) : null
    if (instant === null) throw wrongTypeError(schemaField, 'a date-time with Z or an offset', value)
    return instant
  }
  return fieldText(schemaField, value)
}

const flatTableKeyPattern = /^[A-Za-z0-9_]+$/

/** A flat TOML `[table]`: scalar or string-list values under simple keys.
 *  Every such key is kept (not only the ones this build knows) so a newer
 *  build's provenance keys survive a save. */
function normalizeFlatTable(schemaField: ObjectFieldSchema, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Expected table field: ${schemaField.key}`)
  const output: Record<string, string | number | boolean | string[]> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    // Refused, not dropped (VF2): a key or a value the table can't hold is a read error.
    if (!flatTableKeyPattern.test(key)) throw new Error(`\`${schemaField.key}\` has a key that is not letters, digits and underscores: ${JSON.stringify(key)}`)
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') output[key] = entry
    // A table holds text, so a bare TOML date in it reads as its own text (written quoted after).
    else if (entry instanceof Date && !Number.isNaN(entry.getTime())) output[key] = entry.toISOString()
    else if (Array.isArray(entry)) output[key] = entry.map((item: unknown) => fieldText(schemaField, item, 'a list of text'))
    else throw wrongTypeError(schemaField, 'a table of text, numbers, true/false and lists', entry)
  }
  return output
}

function fieldHasValue(value: unknown) {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

const taskSuggestionKeys = new Set(['title', 'assignees', 'dueDate', 'dueDateEvidence', 'urgent', 'status', 'extractedTitle'])

/** The array-of-tables field types: each row's normalizer (the row, or why it is invalid) and its noun for errors. */
const rowFieldTypes: Partial<Record<ObjectFieldType, { normalize: (value: unknown) => object | string; noun: string }>> = {
  'taskSuggestion[]': { normalize: normalizeTaskSuggestion, noun: 'task suggestion' },
  'paperRow[]': { normalize: normalizePaperRow, noun: 'page row' },
  'sourcePage[]': { normalize: normalizeSourcePage, noun: 'source page' },
}

/** Whether a schema field type is an array of tables (a row normalizer owns its rows). */
export function isRowFieldType(type: ObjectFieldType): boolean {
  return rowFieldTypes[type] !== undefined
}

function normalizeTaskSuggestion(value: unknown): TranscriptTaskSuggestion | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'must contain task suggestion objects.'
  const input = value as Record<string, unknown>
  const unknownKey = Object.keys(input).find((key) => !taskSuggestionKeys.has(key))
  if (unknownKey) return `contains a key this version does not know: ${unknownKey}.`
  if (input.assignees !== undefined && !Array.isArray(input.assignees)) return 'contains assignees that are not a list.'
  if (input.urgent !== undefined && typeof input.urgent !== 'boolean') return 'contains an urgent value that is not true or false.'
  if (input.status !== undefined && input.status !== 'dismissed' && input.status !== 'created') return `contains an unknown status: ${unknownScalarText(input.status)}.`
  const title = unknownScalarText(input.title).trim()
  if (!title) return 'requires title.'
  const assigneesInput = Array.isArray(input.assignees) ? input.assignees : []
  // Ids are exact (D9): a blank entry is dropped, a padded one is refused below, never trimmed.
  const assignees = assigneesInput.map(String).filter((item) => item.trim())
  const invalidAssignee = assignees.find((item) => !isPoutineId(item, 'person'))
  if (invalidAssignee) return `contains invalid assignee ID: ${invalidAssignee}.`
  const rawDueDate = input.dueDate
  const rawDueDateText = unknownScalarText(rawDueDate).trim()
  // A TOML date is checked before the text (a `Date` has none), so a bare due date is never dropped.
  const dueDate = rawDueDate instanceof Date
    // A TOML date's own text (smol-toml keeps the written offset): a local date is its day, a
    // date-time keeps the day it was written with.
    // eslint-disable-next-line poutine/no-utc-date-key -- a TOML date's toISOString is the text written in the file, not a UTC day
    ? rawDueDate.toISOString().slice(0, 10)
    : rawDueDate == null || rawDueDateText === '' ? undefined : rawDueDateText
  if (dueDate && !isCalendarDateKey(dueDate)) return `contains invalid due date: ${dueDate}.`
  const status = input.status === 'dismissed' || input.status === 'created' ? input.status : undefined
  const extractedTitle = unknownScalarText(input.extractedTitle).trim()
  const dueDateEvidence = unknownScalarText(input.dueDateEvidence).trim()
  return {
    title,
    assignees,
    ...(dueDate ? { dueDate } : {}),
    ...(dueDateEvidence ? { dueDateEvidence } : {}),
    urgent: input.urgent === true,
    ...(status ? { status } : {}),
    ...(extractedTitle ? { extractedTitle } : {}),
  }
}


