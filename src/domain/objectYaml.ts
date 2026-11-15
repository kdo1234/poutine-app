import { isCalendarDateKey } from './dateKeys'
import { leavesFileWhenEmpty } from './kindDraftFields'
import { isRowFieldType, missingRequiredFieldKeys, normalizeWorkspaceObject, objectSchemas, unchangedInvalidFieldKeys, yamlFormatForKind, type ObjectFieldType } from './objectSchemas'
import { parseSpecToml, parseTomlValueText, scanToml, splitTomlFrontmatter, stringifySpecToml, tomlBasicString, tomlStringValue } from './tomlReader'
import type { ObjectKind, WorkspaceObject } from './types'
import { unknownScalarText, isRecord } from './unknownText'
import { errorMessage } from './errors.ts'
import { compareCodePoints } from './compareCodePoints.ts'
import { markdownTextLineStarts, markdownTextLines } from './markdownLineEndings'
import { firstAtLineStart } from './textSpans.ts'
import { trimTrailingAny, trimLeadingAny } from './trailingTrim.ts'

/** The space a body's end drops: spaces, tabs and line ends only. A no-break space in a body is the person's, as in TOML text. */

type ObjectDocument = Record<string, unknown> & {
  format?: string
}

/** A TOML table value: an object that is not an array and not a TOML date (`Date`). */
function isTomlTable(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
}

function removeUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(removeUndefined)
  if (isTomlTable(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entryValue]) => entryValue !== undefined)
        .map(([key, entryValue]) => [key, removeUndefined(entryValue)]),
    )
  }
  return value
}

function isIsoDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function isIsoDateTime(value: string) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
}

/** A date or date-time text that is a real day (and instant): only those are written as bare
 *  TOML literals, which a reader refuses when invalid (FR34); anything else stays quoted. */
function isWritableDateLiteral(value: string) {
  if (isIsoDate(value)) return isCalendarDateKey(value)
  return isIsoDateTime(value) && isCalendarDateKey(value.slice(0, 10)) && !Number.isNaN(Date.parse(value))
}

/** A date-typed field's text as a bare TOML date or date-time, when it is a real day (and instant). */
function isBareDateFor(type: ObjectFieldType | undefined, value: string) {
  if (type === 'date') return isIsoDate(value) && isWritableDateLiteral(value)
  return type === 'datetime' && isIsoDateTime(value) && isWritableDateLiteral(value)
}

/** An object's fields typed as the writer writes them (D6, VF7): a declared `date` or `datetime`
 *  field's text that is written bare reads back as that TOML date. The schema, not the file's
 *  quoting, types a declared date, so a merge compares what the file will hold; an undeclared
 *  field keeps the type it was read with. */
export function asWrittenTomlTypes(fields: Record<string, unknown>): Record<string, unknown> {
  const kind = objectKindFromFormat(fields.format)
  if (!kind) return fields
  const typed = { ...fields }
  for (const field of objectSchemas[kind].fields) {
    const value = fields[field.key]
    if (typeof value === 'string' && isBareDateFor(field.type, value)) typed[field.key] = parseTomlValueText(value)
  }
  return typed
}

/** One value as TOML. Strings are written by schema type (D6, VF7): only a `date` or `datetime`
 *  field is a bare TOML date; every other string is quoted, even one that looks like a date, so
 *  any TOML reader reads it as text. A TOML date read from a file (`Date`) is written bare again. */
function tomlScalar(value: unknown, key = '', type?: ObjectFieldType): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return String(value)
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(`Invalid TOML date: ${key}`)
    return value.toISOString()
  }
  if (typeof value === 'string') return isBareDateFor(type, value) ? value : tomlStringValue(value)
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'string')) return `[${value.map((item) => tomlScalar(item)).join(', ')}]`
    throw new Error(`Unsupported TOML array field: ${key}`)
  }
  if (isTomlTable(value)) {
    const entries = Object.entries(value)
    if (entries.every(([entryKey, entryValue]) => /^[A-Za-z0-9_]+$/.test(entryKey) && typeof entryValue === 'string')) {
      return `{ ${entries.map(([entryKey, entryValue]) => `${entryKey} = ${tomlBasicString(entryValue as string)}`).join(', ')} }`
    }
  }
  throw new Error(`Unsupported TOML field: ${key}`)
}

/** A value as the TOML text the canonical writer writes for it (`"a"`, `2026-10-04`,
 *  `["x", "y"]`, a multi-line string); any other shape as smol-toml writes it. Null for none. */
export function tomlValueText(value: unknown): string | null {
  if (value === undefined || value === null) return null
  try {
    return tomlScalar(value)
  } catch {
    if (Array.isArray(value) && value.every((item) => item === null || typeof item !== 'object' || Array.isArray(item))) {
      const items = value.map(tomlValueText)
      if (items.every((item) => item !== null)) return `[${items.join(', ')}]`
    }
    const text = stringifySpecToml({ value })
    return text.startsWith('value = ') ? trimTrailingAny(text.slice('value = '.length), '\n') : null
  }
}

function tomlKey(key: string) {
  return /^[A-Za-z0-9_-]+$/u.test(key) ? key : tomlBasicString(key)
}

/** The comments a schema statement carries in the file being replaced: the full-line comments
 *  right above it and its inline comment (SD5). Keyed by statement id: a root key by its name, a
 *  table header as `[name]#n` (its n-th occurrence), a key in a table as `[name]#n.key`. */
type TomlStatementComments = { leading: string[]; inline: string | null }
export type TomlCommentPlacement = ReadonlyMap<string, TomlStatementComments>

const noTomlComments: TomlCommentPlacement = new Map()

export function serializeTomlDocument(kind: ObjectKind, source: ObjectDocument, unknown: UnknownTomlSegments = emptyUnknownTomlSegments, comments: TomlCommentPlacement = noTomlComments) {
  return `${tomlDocumentLines(kind, source, unknown, comments).lines.join('\n')}\n`
}

/** The document's lines, each schema statement with its comments, and the ids of the statements written. */
function tomlDocumentLines(kind: ObjectKind, source: ObjectDocument, unknown: UnknownTomlSegments, comments: TomlCommentPlacement) {
  const schema = objectSchemas[kind]
  const lines: string[] = []
  const written = new Set<string>()
  const statement = (id: string, text: string) => {
    written.add(id)
    const carried = comments.get(id)
    if (carried) lines.push(...carried.leading)
    lines.push(carried?.inline ? `${text} ${carried.inline}` : text)
  }
  const arrayTableFields: Array<[string, Record<string, unknown>[]]> = []
  const tableFields: Array<[string, Record<string, unknown>]> = []
  for (const field of [{ key: 'format', type: 'string' as ObjectFieldType }, ...schema.fields]) {
    const value = source[field.key]
    if (value === undefined) continue
    if (field.type === 'table') {
      if (isTomlTable(value)) tableFields.push([field.key, value])
      continue
    }
    if (Array.isArray(value) && value.some(isTomlTable)) {
      arrayTableFields.push([field.key, value as Record<string, unknown>[]])
      continue
    }
    statement(field.key, `${field.key} = ${tomlScalar(value, field.key, field.type)}`)
  }
  lines.push(...unknown.topLevelLines)
  for (const [field, table] of tableFields) {
    const entries = Object.entries(removeUndefined(table) as Record<string, unknown>)
    if (entries.length === 0) continue
    if (lines.length > 0) lines.push('')
    statement(`[${field}]#0`, `[${field}]`)
    for (const [key, value] of entries) statement(`[${field}]#0.${key}`, `${key} = ${tomlScalar(value, key)}`)
  }
  for (const [field, values] of arrayTableFields) {
    values.forEach((entry, index) => {
      if (lines.length > 0) lines.push('')
      statement(`[${field}]#${index}`, `[[${field}]]`)
      Object.entries(removeUndefined(entry) as Record<string, unknown>).forEach(([key, value]) => {
        statement(`[${field}]#${index}.${key}`, `${key} = ${tomlScalar(value, key)}`)
      })
    })
  }
  for (const section of unknown.sections) {
    if (lines.length > 0) lines.push('')
    lines.push(...section)
  }
  return { lines, written }
}

/** Raw TOML text of keys/tables the object schema does not declare, captured verbatim from the
 *  file being replaced: a merge keeps them, and an object save leaves them out and hands them to
 *  the conflict inbox, so data another app version, device or tool wrote is never dropped
 *  silently (people-email-keyed.md §1.10, SD5, D4). */
export type UnknownTomlSegments = {
  topLevelLines: string[]
  sections: string[][]
}

const emptyUnknownTomlSegments: UnknownTomlSegments = { topLevelLines: [], sections: [] }

function knownTomlKeys(kind: ObjectKind) {
  const schema = objectSchemas[kind]
  const known = new Set<string>(['format', ...schema.fields.map((field) => field.key)])
  if (schema.bodyField) known.add(schema.bodyField)
  return known
}

/** The schema-unknown keys and tables of a TOML text, verbatim: every root key/value statement
 *  (a multi-line value whole) whose key the schema doesn't declare or `keep` names (a field held
 *  out of shape, FR33), every full-line comment before the first table (FR34), and every table
 *  or array-of-tables block (header to the next header, comments included) whose name it
 *  doesn't. Spans come from the reader's own scan (tomlReader.ts). */
export function unknownTomlSegments(kind: ObjectKind, tomlText: string, keep: ReadonlySet<string> = new Set()): UnknownTomlSegments {
  const known = knownTomlKeys(kind)
  const { statements, source } = scanToml(tomlText)
  const topLevelLines: string[] = []
  const sections: string[][] = []
  const firstHeader = statements.findIndex((statement) => statement.kind === 'header')
  const rootEnd = statements[firstHeader]?.start ?? source.length
  const rootStatements = statements.filter((statement) => statement.kind === 'key' && statement.start < rootEnd)
  // Root lines in source order: a comment line outside every statement, and each kept statement.
  const rootLines: Array<{ start: number; lines: string[] }> = []
  // The statements are in source order and never overlap, so one forward pointer finds the
  // statement a line could sit in (linear in the file, N1: a hostile file must not stall this).
  let current = 0
  for (const { line, start } of markdownTextLineStarts(source.slice(0, rootEnd))) {
    while (current < rootStatements.length && (rootStatements[current]?.end ?? start) < start) current += 1
    const statement = rootStatements[current]
    const inside = statement !== undefined && start >= statement.start && start <= statement.end
    if (!inside && line.trim().startsWith('#')) rootLines.push({ start, lines: [line] })
  }
  for (const statement of rootStatements) {
    if (!known.has(statement.head) || keep.has(statement.head)) rootLines.push({ start: statement.start, lines: markdownTextLines(source.slice(statement.start, statement.end)) })
  }
  rootLines.sort((a, b) => a.start - b.start).forEach((entry) => topLevelLines.push(...entry.lines))
  // Each statement's next header, found walking back once (not a scan per header).
  const nextHeaderStart: number[] = new Array<number>(statements.length)
  let following = source.length
  for (let index = statements.length - 1; index >= 0; index -= 1) {
    nextHeaderStart[index] = following
    const statement = statements[index]
    if (statement?.kind === 'header') following = statement.start
  }
  statements.forEach((statement, index) => {
    if (statement.kind === 'key' || known.has(statement.head)) return
    const section = markdownTextLines(source.slice(statement.start, nextHeaderStart[index]))
    while (section.length > 1 && !(section[section.length - 1] ?? '').trim()) section.pop()
    sections.push(section)
  })
  return { topLevelLines, sections }
}

/** Unknown segments rendered from values (smol-toml's writer): the fallback when a verbatim
 *  copy would not read back as the same values, and for merged unknown values (STORE-4). */
export function renderedUnknownTomlSegments(values: Record<string, unknown>): UnknownTomlSegments {
  const topLevelLines: string[] = []
  const tables: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    const text = isTomlTable(value) || (Array.isArray(value) && value.some(isTomlTable)) ? null : tomlValueText(value)
    if (text === null) tables[key] = value
    else topLevelLines.push(...markdownTextLines(`${tomlKey(key)} = ${text}`))
  }
  if (Object.keys(tables).length === 0) return { topLevelLines, sections: [] }
  return { topLevelLines, sections: [markdownTextLines(trimLeadingAny(trimTrailingAny(stringifySpecToml(tables), '\n'), '\n'))] }
}

/** The values of the keys a kind's schema doesn't declare. */
function unknownTomlValues(kind: ObjectKind, document: Record<string, unknown>): Record<string, unknown> {
  const known = knownTomlKeys(kind)
  return Object.fromEntries(Object.entries(document).filter(([key]) => !known.has(key)))
}

/** The segments text, read back. */
function segmentValues(segments: UnknownTomlSegments) {
  return parseSpecToml([...segments.topLevelLines, ...segments.sections.flatMap((section) => ['', ...section])].join('\n'))
}

/** Verbatim unknown segments when they read back as exactly `values`, else rendered ones: a
 *  save never drops or changes a value another app version, device or tool wrote (STORE-4). */
export function preservedUnknownTomlSegments(kind: ObjectKind, tomlText: string, values: Record<string, unknown>, keep: ReadonlySet<string> = new Set()): UnknownTomlSegments {
  try {
    const verbatim = unknownTomlSegments(kind, tomlText, keep)
    if (JSON.stringify(sortedValue(segmentValues(verbatim))) === JSON.stringify(sortedValue(values))) return verbatim
  } catch {
    // best-effort: YAML that is not readable on its own falls through to the rendered form
  }
  return renderedUnknownTomlSegments(values)
}

/**
 * How an object save lays out the file it replaces (SD5, D4): each schema statement's comments
 * by statement id (written back with it), the FR33 kept statements verbatim, and the parts a
 * save does not write: schema-unknown root statements and tables (verbatim, their comments
 * with them), comment lines inside schema values (the writer renders the value without them)
 * and comments after the last statement. Spans come from the reader's own scan (tomlReader.ts).
 */
type TomlSaveLayout = {
  comments: Map<string, TomlStatementComments>
  innerComments: string[]
  keptLines: string[]
  unknownLines: string[]
  unknownSections: string[][]
  trailing: string[]
}

function commentLines(text: string) {
  return markdownTextLines(text).map((line) => line.trim()).filter((line) => line.startsWith('#'))
}

/** The comments each schema statement of `tomlText` carries, by statement id (SD5), for a writer that lays out a file it did not read. */
export function tomlCommentPlacement(kind: ObjectKind, tomlText: string): TomlCommentPlacement {
  return tomlSaveLayout(kind, tomlText, new Set()).comments
}

function tomlSaveLayout(kind: ObjectKind, tomlText: string, keep: ReadonlySet<string>): TomlSaveLayout {
  const known = knownTomlKeys(kind)
  const { statements, source } = scanToml(tomlText)
  const layout: TomlSaveLayout = { comments: new Map(), innerComments: [], keptLines: [], unknownLines: [], unknownSections: [], trailing: [] }
  const headerCounts = new Map<string, number>()
  let table: { id: string; lines: string[] | null } | null = null
  let previousEnd = 0
  const place = (id: string, leading: string[], comment: string | null, innerComments: string[]) => {
    layout.innerComments.push(...innerComments)
    // A second statement with the same id (a dotted key's head) has nowhere of its own to go.
    if (layout.comments.has(id)) layout.innerComments.push(...leading, ...(comment ? [comment] : []))
    else layout.comments.set(id, { leading, inline: comment })
  }
  for (const statement of statements) {
    const leading = commentLines(source.slice(previousEnd, statement.start))
    if (statement.kind === 'header') {
      const lineEnd = source.indexOf('\n', statement.end)
      previousEnd = lineEnd < 0 ? source.length : lineEnd
      const occurrence = headerCounts.get(statement.head) ?? 0
      headerCounts.set(statement.head, occurrence + 1)
      const id = `[${statement.head}]#${occurrence}`
      const lines = known.has(statement.head) ? null : [...leading, source.slice(statement.start, previousEnd).trimEnd()]
      table = { id, lines }
      if (lines) layout.unknownSections.push(lines)
      else place(id, leading, statement.comment, [])
      continue
    }
    previousEnd = statement.end
    const verbatim = [...leading, ...markdownTextLines(source.slice(statement.start, statement.end))]
    if (table?.lines) table.lines.push(...verbatim)
    else if (table) place(`${table.id}.${statement.head}`, leading, statement.comment, statement.innerComments)
    else if (keep.has(statement.head)) layout.keptLines.push(...verbatim)
    else if (!known.has(statement.head)) layout.unknownLines.push(...verbatim)
    else place(statement.head, leading, statement.comment, statement.innerComments)
  }
  // Comments after the last statement belong to an unknown table that ends the file, else to no statement.
  const trailing = commentLines(source.slice(previousEnd))
  if (table?.lines) table.lines.push(...trailing)
  else layout.trailing = trailing
  return layout
}

function sortedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedValue)
  if (isTomlTable(value)) {
    return Object.fromEntries(Object.keys(value).sort(compareCodePoints).map((key) => [key, sortedValue((value)[key])]))
  }
  return value
}

/** Read a TOML document (the shared reader, src/domain/tomlReader.ts). */
export function parseTomlDocument(text: string): ObjectDocument {
  return parseSpecToml(text)
}

export { splitTomlFrontmatter }

function isScalar(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Date
}

function isFlatValue(value: unknown): boolean {
  if (isScalar(value)) return true
  if (Array.isArray(value)) return value.every(isScalar)
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string')
}

/**
 * A declared field holding a shape the canonical writer can't write back (a table nested in a
 * table field, an array of tables where the schema has a list of strings) is refused with an
 * error, never read into a record whose save would drop it (STORE-4). Unknown keys can hold
 * anything: they are carried over as they are.
 */
function assertWritableKnownFields(kind: ObjectKind, document: ObjectDocument) {
  const schema = objectSchemas[kind]
  for (const field of schema.fields) {
    const value = document[field.key]
    if (value === undefined) continue
    const writable = field.type === 'table'
      ? isRecord(value) && Object.values(value).every((entry) => isScalar(entry) || (Array.isArray(entry) && entry.every(isScalar)))
      : isRowFieldType(field.type)
        ? Array.isArray(value) && value.every((row) => isRecord(row) && Object.values(row).every(isFlatValue))
        : isFlatValue(value)
    if (!writable) throw new Error(`unsupported TOML value for ${field.key}: this build can't write it back.`)
  }
}

const formatToKind: Record<string, ObjectKind> = Object.fromEntries(
  Object.values(objectSchemas).map((schema) => [schema.format, schema.kind]),
)

export function objectKindFromFormat(format: unknown): ObjectKind | null {
  if (typeof format !== 'string') return null
  return formatToKind[format] ?? null
}

function trimBodyEnd(value: string): string {
  return trimTrailingAny(value, ' \t\r\n')
}

export function workspaceObjectFormatFromText(raw: string) {
  const frontmatter = splitTomlFrontmatter(raw)
  if (frontmatter) return parseTomlDocument(frontmatter.frontmatter).format
  const tomlFormat = firstAtLineStart(raw, /format\s*=\s*"([^"]+)"/gu)?.[1]
  if (tomlFormat) return tomlFormat
  return undefined
}

export function parseWorkspaceObject(raw: string) {
  const frontmatter = splitTomlFrontmatter(raw)
  const document = frontmatter ? parseTomlDocument(frontmatter.frontmatter) : parseTomlDocument(raw)
  const kind = objectKindFromFormat(document.format)
  if (!kind) throw new Error('Unsupported object format.')
  assertWritableKnownFields(kind, document)
  const bodyField = objectSchemas[kind].bodyField
  const withBody = bodyField && frontmatter
    ? { ...document, [bodyField]: trimBodyEnd(frontmatter.body) }
    : document
  assertRequiredFieldsPresent(kind, withBody)
  return normalizeWorkspaceObject<WorkspaceObject>(kind, withBody, undefined, readOptions)
}

export function parseWorkspaceObjectForKind(raw: string, expectedKind: ObjectKind) {
  const frontmatter = splitTomlFrontmatter(raw)
  const document = frontmatter ? parseTomlDocument(frontmatter.frontmatter) : parseTomlDocument(raw)
  const expectedFormat = yamlFormatForKind(expectedKind)
  if (document.format !== expectedFormat) {
    throw new Error(`Expected object format "${expectedFormat}", found ${typeof document.format === 'string' ? `"${document.format}"` : 'missing format'}.`)
  }
  assertWritableKnownFields(expectedKind, document)
  const bodyField = objectSchemas[expectedKind].bodyField
  const withBody = bodyField && frontmatter
    ? { ...document, [bodyField]: trimBodyEnd(frontmatter.body) }
    : document
  assertRequiredFieldsPresent(expectedKind, withBody)
  return normalizeWorkspaceObject<WorkspaceObject>(expectedKind, withBody, undefined, readOptions)
}

/** FR33: an object file with a field out of shape still reads (the field marked invalid). A file
 *  with no value for a required field does not: see `assertRequiredFieldsPresent`. */
const readOptions = { keepInvalidFields: true }

/** A file with no value for a required field is refused as unreadable: it reaches the read-error
 *  notice naming the file, keeps what the app read last, and is never written over (READ-2). */
function assertRequiredFieldsPresent(kind: ObjectKind, fields: Record<string, unknown>) {
  const missing = missingRequiredFieldKeys(objectSchemas[kind], fields)
  if (missing.length === 0) return
  throw new Error(`This ${kind} file has no value for its required ${missing.length === 1 ? 'field' : 'fields'} ${missing.join(', ')}.`)
}

export type SerializeWorkspaceObjectOptions = {
  /** The raw file this serialization replaces: its comments travel with their keys, and its
   *  schema-unknown keys and tables are carried over verbatim (serializeWorkspaceObject) or left
   *  out and returned (serializeWorkspaceObjectForSave). Required: a new file (or one that is not
   *  read) says `null`, so no caller drops a file's keys by leaving the option out (ratchet
   *  `serialize-without-preserve`). */
  preserveUnknownFrom: string | null
  /** serializeWorkspaceObjectForSave: what an earlier save of this file left out, kept in
   *  `keptText` when the file replaced now has nothing of its own to leave out. */
  earlierDropped?: UnknownTomlSegments
}

/** VF5: the file a serialization would replace does not parse, so its unknown keys cannot be
 *  carried over. Thrown instead of serializing without them: an unreadable file is never
 *  overwritten as if it held nothing (READ-2). */
export class UnparseableVaultFileError extends Error {
  readonly kind: ObjectKind

  constructor(kind: ObjectKind, cause: unknown) {
    super(`The ${kind} file on disk does not parse (${errorMessage(cause)}).`, { cause })
    this.name = 'UnparseableVaultFileError'
    this.kind = kind
  }
}

/** True when a parsed file names another kind's or version's format: a save would replace what this build can't read. */
export function rawHoldsOtherFormat(kind: ObjectKind, raw: string): boolean {
  const frontmatter = splitTomlFrontmatter(raw)
  const document = parseTomlDocument(frontmatter ? frontmatter.frontmatter : raw)
  return typeof document.format === 'string' && document.format !== yamlFormatForKind(kind)
}

/** The file's save layout with its FR33 kept statements and its unknown parts as written:
 *  verbatim when they read back as the same values, else rendered (STORE-4); null for no file
 *  or a file of another format. */
function saveSegmentsFromRaw(kind: ObjectKind, raw: string | null | undefined, keep: ReadonlySet<string>) {
  if (!raw) return null
  let document: ReturnType<typeof parseTomlDocument>
  let tomlText: string
  try {
    const frontmatter = splitTomlFrontmatter(raw)
    tomlText = frontmatter ? frontmatter.frontmatter : raw
    document = parseTomlDocument(tomlText)
  } catch (error) {
    throw new UnparseableVaultFileError(kind, error)
  }
  if (document.format !== yamlFormatForKind(kind)) return null
  try {
    assertRequiredFieldsPresent(kind, document)
  } catch (error) {
    throw new UnparseableVaultFileError(kind, error)
  }
  const layout = tomlSaveLayout(kind, tomlText, keep)
  const keptValues = Object.fromEntries([...keep].filter((key) => document[key] !== undefined).map((key) => [key, document[key]]))
  const unknownValues = unknownTomlValues(kind, document)
  let verbatim = false
  try {
    const segments = { topLevelLines: [...layout.keptLines, ...layout.unknownLines], sections: layout.unknownSections }
    verbatim = JSON.stringify(sortedValue(segmentValues(segments))) === JSON.stringify(sortedValue({ ...unknownValues, ...keptValues }))
  } catch {
    // best-effort: YAML that is not readable on its own is rendered below
  }
  const kept: UnknownTomlSegments = verbatim ? { topLevelLines: layout.keptLines, sections: [] } : renderedUnknownTomlSegments(keptValues)
  const unknown: UnknownTomlSegments = verbatim ? { topLevelLines: layout.unknownLines, sections: layout.unknownSections } : renderedUnknownTomlSegments(unknownValues)
  return { layout, kept, unknown }
}

/** The out-of-shape fields `object` still holds as read (FR33): kept from `raw` as written, or
 *  the save is refused naming the field, so a value the app could not read is never lost. The
 *  file being replaced decides which fields are out of shape (an object loaded from elsewhere
 *  need not carry `invalidFields`); without one, the object's own list does. */
function keptInvalidFields(kind: ObjectKind, object: WorkspaceObject, raw: string | null | undefined): Set<string> {
  let invalidFields = object.invalidFields
  if (raw) {
    try {
      invalidFields = parseWorkspaceObjectForKind(raw, kind).invalidFields
    } catch {
      // best-effort: a file that no longer reads at all keeps the object's own list
    }
  }
  const keys = unchangedInvalidFieldKeys({ ...(object as unknown as Record<string, unknown>), invalidFields })
  if (keys.length === 0) return new Set()
  const frontmatter = raw ? splitTomlFrontmatter(raw) : null
  const rawKeys = new Set(raw ? scanToml(frontmatter ? frontmatter.frontmatter : raw).statements.map((statement) => statement.head) : [])
  const lost = keys.find((key) => !rawKeys.has(key))
  if (lost !== undefined) {
    throw new Error(`This ${kind} was not saved: its field "${lost}" is out of shape in its file (${invalidFields?.[lost]?.message ?? ''}); fix the field first.`)
  }
  return new Set(keys)
}

/** Equal as the canonical writer stores them: text compares without trailing whitespace. */
function canonicalValueEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') return trimBodyEnd(a) === trimBodyEnd(b)
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => canonicalValueEqual(item, b[index]))
  }
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.toISOString() === b.toISOString()
  if (isTomlTable(a) && isTomlTable(b)) {
    const left = a
    const right = b
    const keys = new Set([...Object.keys(left), ...Object.keys(right)].filter((key) => left[key] !== undefined || right[key] !== undefined))
    return [...keys].every((key) => canonicalValueEqual(left[key], right[key]))
  }
  return Object.is(a, b)
}

/**
 * The file text for `object`, keeping what the file it replaces holds beyond the schema (its
 * unknown keys and tables, and comments with no key to go with), checked by reading it back
 * (VF1): the writer's own reader must parse it to the same canonical value, or this throws,
 * naming the field, before anything is written, so the in-app copy stays and no file is left
 * that the app cannot open. An object save writes serializeWorkspaceObjectForSave's text.
 */
export function serializeWorkspaceObject(kind: ObjectKind, object: WorkspaceObject, options: SerializeWorkspaceObjectOptions) {
  const { keptText } = workspaceObjectTexts(kind, object, options)
  assertReadsBack(kind, object, keptText)
  return keptText
}

/** What an object save writes, and what it leaves out of the file it replaces (SD5, D4). */
export type WorkspaceObjectSaveText = {
  /** The file text: the schema keys, each with its comments, and FR33 kept fields verbatim. */
  text: string
  /** The unknown keys and tables and the comments with no key to go with that `text` leaves out. */
  dropped: UnknownTomlSegments
  /** `dropped` as file lines; empty when the save leaves nothing out. */
  droppedLines: string[]
  /** The same object written keeping `dropped` (what Restore writes back); `text` when nothing is dropped. */
  keptText: string
}

/** An object save's text (a save writes the schema keys, comments travelling with their key) and
 *  what it leaves out, for the conflict inbox: nothing is dropped silently (SD5, D4, STORE-4). */
export function serializeWorkspaceObjectForSave(kind: ObjectKind, object: WorkspaceObject, options: SerializeWorkspaceObjectOptions): WorkspaceObjectSaveText {
  const texts = workspaceObjectTexts(kind, object, options)
  assertReadsBack(kind, object, texts.text)
  if (texts.keptText !== texts.text) assertReadsBack(kind, object, texts.keptText)
  return texts
}

function assertReadsBack(kind: ObjectKind, object: WorkspaceObject, text: string) {
  const expected = normalizeWorkspaceObject(kind, object as unknown as Record<string, unknown>) as unknown as Record<string, unknown>
  let readBack: Record<string, unknown>
  try {
    readBack = parseWorkspaceObjectForKind(text, kind) as unknown as Record<string, unknown>
  } catch (error) {
    throw new Error(`This ${kind} was not saved: its file would not read back (${errorMessage(error)}).`, { cause: error })
  }
  const changed = Object.keys(expected).find((key) => !canonicalValueEqual(expected[key], readBack[key]))
  if (changed !== undefined) throw new Error(`This ${kind} was not saved: its field "${changed}" would not read back as written.`)
}

function hasSegments(segments: UnknownTomlSegments) {
  return segments.topLevelLines.length > 0 || segments.sections.length > 0
}

/** A save writes no defaulted field the file never held while its value is still the default: the reader fills it in again, so nothing is lost. A value the user changed stays written. */
function dropUnheldDefaults(kind: ObjectKind, normalized: Record<string, unknown>, raw: string) {
  const frontmatter = splitTomlFrontmatter(raw)
  const heldKeys = new Set(scanToml(frontmatter ? frontmatter.frontmatter : raw).statements.map((statement) => statement.head))
  for (const field of objectSchemas[kind].fields) {
    if (field.default === undefined || heldKeys.has(field.key) || field.key === 'id' || field.key === 'updatedAt' || field.key === 'createdAt') continue
    if (canonicalValueEqual(normalized[field.key], field.default)) delete normalized[field.key]
  }
}

/** `whenEmpty = "absent"` fields leave the file when empty; the reader gives them back as the schema reads a missing key. */
function dropEmptyAbsentFields(kind: ObjectKind, normalized: Record<string, unknown>) {
  for (const field of objectSchemas[kind].fields) {
    const value = normalized[field.key]
    if (leavesFileWhenEmpty(kind, field.key) && (value === '' || (Array.isArray(value) && value.length === 0))) delete normalized[field.key]
  }
}

function workspaceObjectTexts(kind: ObjectKind, object: WorkspaceObject, options: SerializeWorkspaceObjectOptions): WorkspaceObjectSaveText {
  const keptFields = keptInvalidFields(kind, object, options.preserveUnknownFrom)
  const segments = saveSegmentsFromRaw(kind, options.preserveUnknownFrom, keptFields)
  const normalized = normalizeWorkspaceObject(kind, object as unknown as Record<string, unknown>) as unknown as Record<string, unknown>
  for (const key of keptFields) delete normalized[key]
  if (segments) dropUnheldDefaults(kind, normalized, options.preserveUnknownFrom ?? '')
  dropEmptyAbsentFields(kind, normalized)
  const document = removeUndefined({
    format: yamlFormatForKind(kind),
    ...normalized,
  }) as ObjectDocument
  const schema = objectSchemas[kind]
  let body: string | null = null
  if (schema.markdownDocument) {
    const bodyField = schema.bodyField
    body = bodyField ? unknownScalarText(document[bodyField]) : ''
    if (bodyField) delete document[bodyField]
  }
  const fileText = (lines: string[]) => {
    const toml = `${lines.join('\n')}\n`
    return body === null ? toml : `+++\n${toml}+++\n${trimBodyEnd(body)}\n`
  }
  const comments = segments?.layout.comments ?? noTomlComments
  const kept = segments?.kept ?? emptyUnknownTomlSegments
  const written = tomlDocumentLines(kind, document, kept, comments)
  // Comments whose statement is not written (its key is gone), inside a re-rendered value, or after the last statement.
  const unplaced = segments
    ? [
        ...[...comments].filter(([id]) => !written.written.has(id)).flatMap(([, carried]) => [...carried.leading, ...(carried.inline ? [carried.inline] : [])]),
        ...segments.layout.innerComments,
        ...segments.layout.trailing,
      ]
    : []
  const fresh = segments ? { topLevelLines: [...segments.unknown.topLevelLines, ...unplaced], sections: segments.unknown.sections } : emptyUnknownTomlSegments
  const dropped = hasSegments(fresh) ? fresh : options.earlierDropped ?? emptyUnknownTomlSegments
  const text = fileText(written.lines)
  if (!hasSegments(dropped)) return { text, dropped, droppedLines: [], keptText: text }
  const withDropped = { topLevelLines: [...kept.topLevelLines, ...dropped.topLevelLines], sections: [...kept.sections, ...dropped.sections] }
  return {
    text,
    dropped,
    droppedLines: [...dropped.topLevelLines, ...dropped.sections.flat()],
    keptText: fileText(tomlDocumentLines(kind, document, withDropped, comments).lines),
  }
}
