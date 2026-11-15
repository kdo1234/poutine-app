import { fileMergePolicies, type FileMergePolicy, type KindMergePolicy } from './mergePolicy.generated'
import { canonicalJson, compareCodePoints, compareTimestamps, flattenTables, kindMergePolicy, mergeObjectFields, unflattenTables, type ConflictFieldReason, type ObjectMergeOptions } from './objectThreeWayMerge'
import { missingRequiredFieldKeys, objectSchemas } from './objectSchemas'
import { normalObjectStorageConfigs } from './objectStorage'
import { asWrittenTomlTypes, objectKindFromFormat, preservedUnknownTomlSegments, renderedUnknownTomlSegments, serializeTomlDocument, tomlCommentPlacement, tomlValueText, type TomlCommentPlacement } from './objectYaml'
import { canonicalTomlText, parseSpecToml, parseTomlValueText, splitTomlFrontmatter, stringifySpecToml } from './tomlReader'
import type { ObjectKind } from './types'
import { errorMessage } from './errors.ts'
import { markdownTextLines } from './markdownLineEndings'
import { trimTrailingAny } from './trailingTrim.ts'

/**
 * The ONE merge engine's file-level entry point (SYNC-2): base, ours and theirs of one vault
 * file in, the merged file or the conflicts out. Pure: no I/O, no platform APIs. The Swift sync
 * resolver runs exactly this code through JavaScriptCore (scripts/build-merge-bundle.mjs bundles
 * it into PoutineMergeBundle.generated.swift; PoutineGitCore `MergeEngine`), so a save and a sync
 * of the same edit end the same way. Covers:
 * - TOML objects and Markdown objects (`+++` TOML frontmatter and a body merged as the kind's
 *   body field), field by field by the kind files' merge rules (objectThreeWayMerge.ts), `[[rows]]` row by row;
 * - the non-object files merge.yaml declares under `files` (`settings/settings.yaml`), by
 *   top-level key.
 * A merged object is written by the canonical writer (objectYaml.ts) and read back: a result
 * that would not read back as exactly the merged values is a whole-file conflict, never a
 * silent drop (STORE-4).
 */

export type VaultFileMergeRequest = {
  /** Vault-relative path (`task/task_x.toml`): picks the kind's policy and the file format. */
  path: string
  /** The common ancestor; null or '' when both sides created the file. */
  base: string | null
  ours: string
  theirs: string
  /** A virtual merge base for a criss-cross history: a field the bases disagree on holds
   *  `unknownVirtualBaseValue` instead of conflicting. */
  virtualBase?: boolean
  /** A recorded manual resolution of a field's two values (TOML text), or null. */
  resolve?: (field: string, ours: string | null, theirs: string | null) => string | null | undefined
}

export type VaultFileConflictField = {
  /** The field (`external.etag` for a table key), or the kind's body field. */
  field: string
  /** The Markdown body, not a frontmatter field: the values are the body texts. */
  body: boolean
  /** Each side's value as TOML text (the body as text); null where the side lacks it. */
  base: string | null
  ours: string | null
  theirs: string | null
  /** Set when the conflict is more than "both sides changed it" (an oversized text value). */
  reason?: ConflictFieldReason
}

export type VaultFileMergeResult =
  | { status: 'merged'; text: string }
  | {
    status: 'conflict'
    fields: VaultFileConflictField[]
    /** The file can't be merged or reported field by field: the whole file is the conflict. */
    wholeFile: boolean
    /** The working copy while the user decides: every field that merged at its merged value,
     *  each conflicting one at ours. Null for a whole-file conflict. */
    partial: string | null
    oursUpdatedAt: string | null
    theirsUpdatedAt: string | null
    reason: string
  }

/** Stands for "the merge bases disagree on this field" in a virtual base. Never equal to a real
 *  value, so the outer merge sees the field changed on both sides: it merges when they agree and
 *  conflicts on that field when they don't. */
export const unknownVirtualBaseValue = '⁣poutine: merge bases disagree⁣'

type FieldMap = Record<string, unknown>

function conflict(reason: string, extra: Partial<Extract<VaultFileMergeResult, { status: 'conflict' }>> = {}): VaultFileMergeResult {
  return { status: 'conflict', fields: [], wholeFile: true, partial: null, oursUpdatedAt: null, theirsUpdatedAt: null, reason, ...extra }
}

export function mergeVaultFile(request: VaultFileMergeRequest): VaultFileMergeResult {
  const filePolicy = fileMergePolicies[request.path]
  if (filePolicy) return mergeYamlKeys(filePolicy, request)
  if (request.path.endsWith('.toml') || request.path.endsWith('.md')) return mergeObjectFile(request)
  return conflict('not a file the merge engine merges')
}

// ─── Objects ────────────────────────────────────────────────────────────────

type ObjectSide = { fields: FieldMap; frontmatter: string; body: string | null }

/** The kind whose vault folder holds `path` (`task/…` → task). */
function kindForFolder(path: string): ObjectKind | null {
  const folder = path.split('/')[0]
  return Object.values(normalObjectStorageConfigs).find((config) => config.directory === folder)?.kind ?? null
}

/** A file's fields as the writer types them (asWrittenTomlTypes): a declared date read quoted
 *  merges as the bare date the file will hold, not as a change of type. */
function readSide(text: string, markdown: boolean): ObjectSide {
  if (!markdown) return { fields: asWrittenTomlTypes(parseSpecToml(text)), frontmatter: text, body: null }
  if (text === '') return { fields: {}, frontmatter: '', body: '' }
  const split = splitTomlFrontmatter(text)
  if (!split) throw new Error('A Markdown object has no TOML frontmatter.')
  return { fields: asWrittenTomlTypes(parseSpecToml(split.frontmatter)), frontmatter: split.frontmatter, body: split.body }
}

function withBody(side: ObjectSide, bodyKey: string | null): FieldMap {
  if (bodyKey === null || side.body === null) return side.fields
  if (Object.hasOwn(side.fields, bodyKey)) throw new Error(`The frontmatter holds the body field ${bodyKey}.`)
  return { ...side.fields, [bodyKey]: side.body.trimEnd() }
}

/** The kind (folder, else `format`) and its policy; a Markdown file's body always merges as text. */
function objectPolicy(path: string, format: unknown, markdown: boolean): { policy: KindMergePolicy; bodyKey: string | null } {
  const kind = kindForFolder(path) ?? objectKindFromFormat(format)
  const policy = kindMergePolicy(kind)
  if (!markdown) return { policy, bodyKey: null }
  const bodyKey = policy.bodyField ?? '$body'
  return { policy: { ...policy, fields: { ...policy.fields, [bodyKey]: policy.fields[bodyKey] ?? 'text' } }, bodyKey }
}

/** The value a field reads back as: the writer trims a multi-line string's trailing whitespace. */
function canonicalValue(value: unknown): unknown {
  if (typeof value === 'string') return canonicalTomlText(value)
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value && typeof value === 'object' && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, canonicalValue(entry)]))
  return value
}

function genericToml(document: FieldMap, order: readonly string[]) {
  const keys = [...new Set(['format', ...order, ...Object.keys(document).sort(compareCodePoints)])].filter((key) => document[key] !== undefined)
  const text = stringifySpecToml(Object.fromEntries(keys.map((key) => [key, document[key]])))
  return text.endsWith('\n') ? text : `${text}\n`
}

/** The merged object as the canonical writer writes it (a file of no kind this build knows:
 *  every key, in our order). Unknown keys keep our file's bytes when their values didn't change. */
type ObjectSides = { base: ObjectSide; ours: ObjectSide; theirs: ObjectSide }

/**
 * The comments of each statement the merged file keeps (SD5): a side that changed a statement's
 * comments wins over one that left them as the base had them; when both changed them, the one
 * that sorts first wins, so two devices merging the same pair write the same bytes.
 */
function mergedComments(kind: ObjectKind, sides: ObjectSides): TomlCommentPlacement {
  const placements = (['base', 'ours', 'theirs'] as const).map((name) => {
    try {
      return tomlCommentPlacement(kind, sides[name].frontmatter)
    } catch {
      // best-effort: a side whose comments cannot be placed contributes none
      return new Map() as TomlCommentPlacement
    }
  })
  const [base, ours, theirs] = placements as [TomlCommentPlacement, TomlCommentPlacement, TomlCommentPlacement]
  const text = (placement: TomlCommentPlacement, id: string) => JSON.stringify(placement.get(id) ?? null)
  const merged = new Map<string, NonNullable<ReturnType<TomlCommentPlacement['get']>>>()
  for (const id of new Set([...ours.keys(), ...theirs.keys()])) {
    const [mine, theirsText, baseText] = [text(ours, id), text(theirs, id), text(base, id)]
    const winner = mine === theirsText || theirsText === baseText ? ours : mine === baseText ? theirs : compareCodePoints(mine, theirsText) <= 0 ? ours : theirs
    const carried = winner.get(id)
    if (carried) merged.set(id, carried)
  }
  return merged
}

function renderObject(merged: FieldMap, markdown: boolean, bodyKey: string | null, sides: ObjectSides): string {
  const ours = sides.ours
  const document = { ...merged }
  let body = ''
  if (bodyKey !== null) {
    body = typeof document[bodyKey] === 'string' ? document[bodyKey] : ''
    delete document[bodyKey]
  }
  const writerKind = objectKindFromFormat(document.format)
  let toml: string
  if (writerKind) {
    const schema = objectSchemas[writerKind]
    const writable = new Set(['format', ...schema.fields.map((field) => field.key)])
    const split = (fields: FieldMap, keep: boolean) => Object.fromEntries(Object.entries(fields).filter(([key]) => writable.has(key) === keep))
    const unknown = split(document, false)
    const segments = canonicalJson(unknown) === canonicalJson(split(ours.fields, false))
      ? preservedUnknownTomlSegments(writerKind, ours.frontmatter, unknown)
      : renderedUnknownTomlSegments(unknown)
    toml = serializeTomlDocument(writerKind, split(document, true), segments, mergedComments(writerKind, sides))
  } else {
    toml = genericToml(document, Object.keys(ours.fields))
  }
  return markdown ? `+++\n${toml}+++\n${body.trimEnd()}\n` : toml
}

/** `merged` rendered, when it reads back as exactly the merged values; else null. */
function renderExactly(merged: FieldMap, markdown: boolean, bodyKey: string | null, sides: ObjectSides): string | null {
  try {
    const text = renderObject(merged, markdown, bodyKey, sides)
    const readBack = withBody(readSide(text, markdown), bodyKey)
    return canonicalJson(canonicalValue(readBack)) === canonicalJson(canonicalValue(asWrittenTomlTypes(merged))) ? text : null
  } catch {
    // best-effort: a render that does not read back is not written
    return null
  }
}

/** The merged fields in an order both sides compute alike: the base's keys in the base's
 *  order, then every other key in code-point order. Table keys and unknown keys are written in
 *  this order, so two devices merging the same pair write the same bytes. */
function symmetricOrder(merged: FieldMap, base: FieldMap): FieldMap {
  const flat = flattenTables(merged)
  const baseKeys = Object.keys(flattenTables(base)).filter((key) => Object.hasOwn(flat, key))
  const added = Object.keys(flat).filter((key) => !baseKeys.includes(key)).sort(compareCodePoints)
  return unflattenTables(Object.fromEntries([...baseKeys, ...added].map((key) => [key, flat[key]])))
}

function mergeObjectFile(request: VaultFileMergeRequest): VaultFileMergeResult {
  const markdown = request.path.endsWith('.md')
  let sides: ObjectSides
  try {
    sides = { base: readSide(request.base ?? '', markdown), ours: readSide(request.ours, markdown), theirs: readSide(request.theirs, markdown) }
  } catch (error) {
    return conflict(`unreadable: ${errorMessage(error)}`)
  }
  const format = sides.ours.fields.format ?? sides.theirs.fields.format ?? sides.base.fields.format
  const { policy, bodyKey } = objectPolicy(request.path, format, markdown)
  let fields: { base: FieldMap; ours: FieldMap; theirs: FieldMap }
  try {
    fields = { base: withBody(sides.base, bodyKey), ours: withBody(sides.ours, bodyKey), theirs: withBody(sides.theirs, bodyKey) }
  } catch (error) {
    return conflict(`unreadable: ${errorMessage(error)}`)
  }
  const resolve = request.resolve
  const options: ObjectMergeOptions = {
    resolve: resolve
      ? (field, ours, theirs) => {
        if (field === bodyKey) return undefined
        const text = resolve(field, tomlValueText(ours), tomlValueText(theirs))
        if (text === null || text === undefined) return undefined
        const value = parseTomlValueText(text)
        return { value: value === undefined ? text : value }
      }
      : undefined,
    unresolvedValue: request.virtualBase ? unknownVirtualBaseValue : undefined,
  }
  const fieldMerge = mergeObjectFields(policy, fields.base, fields.ours, fields.theirs, options)
  const result = { ...fieldMerge, merged: symmetricOrder(fieldMerge.merged, fields.base) }
  const flat = { base: flattenTables(fields.base), ours: flattenTables(fields.ours), theirs: flattenTables(fields.theirs) }
  const updatedAt = { oursUpdatedAt: tomlValueText(flat.ours.updatedAt), theirsUpdatedAt: tomlValueText(flat.theirs.updatedAt) }
  // A merge that would write a file with no value for a required field is the whole file's
  // conflict: both sides' bytes go to the inbox, and every other file still merges.
  const mergedKind = objectKindFromFormat(format)
  const missing = mergedKind && !request.virtualBase ? missingRequiredFieldKeys(objectSchemas[mergedKind], result.merged) : []
  if (missing.length > 0) return conflict(`no value for required field ${missing.join(', ')}`, updatedAt)
  if (request.virtualBase && bodyKey !== null && result.unresolved?.includes(bodyKey)) return conflict('the bases disagree on the body', updatedAt)
  if (result.conflicts.length === 0) {
    const text = renderExactly(result.merged, markdown, bodyKey, sides)
    return text === null ? conflict('the merged object would not read back as the merged values', updatedAt) : { status: 'merged', text }
  }
  const reasonOf = (field: string) => (result.reasons?.[field] ? { reason: result.reasons[field] } : {})
  const bodyConflict = bodyKey !== null && result.conflicts.includes(bodyKey)
  const conflictFields: VaultFileConflictField[] = result.conflicts.filter((field) => field !== bodyKey).map((field) => ({
    field,
    body: false,
    base: tomlValueText(flat.base[field]),
    ours: tomlValueText(flat.ours[field]),
    theirs: tomlValueText(flat.theirs[field]),
    ...reasonOf(field),
  }))
  if (bodyConflict && bodyKey !== null) {
    conflictFields.push({ field: bodyKey, body: true, base: sides.base.body, ours: sides.ours.body, theirs: sides.theirs.body, ...reasonOf(bodyKey) })
  }
  // A conflicting array of tables can't be applied as one field value (the conflict inbox writes
  // `key = value`): the whole file is the conflict.
  const holdsTables = (value: unknown) => Array.isArray(value) && value.some((item) => item && typeof item === 'object' && !(item instanceof Date))
  const wholeFile = result.conflicts.some((field) => [flat.base, flat.ours, flat.theirs].some((side) => holdsTables(side[field])))
  return {
    status: 'conflict',
    fields: conflictFields,
    wholeFile,
    partial: wholeFile ? null : renderExactly(result.merged, markdown, bodyKey, sides),
    ...updatedAt,
    reason: `both sides changed ${result.conflicts.join(', ')}`,
  }
}

/** Every field of a vault object file as the engine reads it (table keys dotted, the Markdown
 *  body under the kind's body field). Throws when the file can't be read. */
export function readVaultObjectFields(path: string, text: string): FieldMap {
  const markdown = path.endsWith('.md')
  const side = readSide(text, markdown)
  const { bodyKey } = objectPolicy(path, side.fields.format, markdown)
  return flattenTables(withBody(side, bodyKey))
}

// ─── Applying a resolved field (the conflict inbox) ──────────────────────────

export type ObjectFieldWriteRequest = {
  /** Vault-relative path of the object file (`task/task_x.toml`, `note/n.md`). */
  path: string
  /** The file as it is now; null when it is missing. */
  text: string | null
  /** The field as the engine reports a conflict (`external.etag`), or `$body` / the kind's
   *  body field for a Markdown body. */
  field: string
  /** The value the conflict recorded for the side the file holds now (TOML text, a body's
   *  text; null: the side lacked the field). The write is refused as `stale` when the file
   *  holds something else: a later sync or edit changed the field after the conflict was
   *  recorded. Absent: no check. */
  expected?: string | null
  /** The chosen value: the field's TOML text exactly as a side wrote it (a text that is not a
   *  TOML value is a string), a body's text; null removes the field (an empty body). */
  value: string | null
}

export type ObjectFieldWriteResult =
  | { status: 'written'; text: string }
  | { status: 'stale'; reason: string }
  | { status: 'unwritable'; reason: string }

/**
 * The object file with one field set to a resolved value (SYNC-2: the conflict inbox applies a
 * kept side through the merge engine, never by editing TOML lines itself). The value keeps its
 * type: `5`, `true`, `[1, 2]`, `{ a = 1 }` and `'literal'` stay a number, a boolean, an array, a
 * table and a string (STORE-4). Every other field keeps its value. The file is written by the
 * canonical writer and must read back as exactly the fields asked for, or it is `unwritable`.
 */
export function writeVaultObjectField(request: ObjectFieldWriteRequest): ObjectFieldWriteResult {
  const markdown = request.path.endsWith('.md')
  let side: ObjectSide
  let fields: FieldMap
  let bodyKey: string | null
  try {
    side = readSide(request.text ?? '', markdown)
    bodyKey = objectPolicy(request.path, side.fields.format, markdown).bodyKey
    fields = flattenTables(withBody(side, bodyKey))
  } catch (error) {
    return { status: 'unwritable', reason: `unreadable: ${errorMessage(error)}` }
  }
  const key = bodyKey !== null && (request.field === '$body' || request.field === bodyKey) ? bodyKey : request.field
  const isBody = bodyKey !== null && key === bodyKey
  const decode = (raw: string | null): unknown => {
    if (raw === null) return isBody ? '' : undefined
    if (isBody) return raw.trimEnd()
    const value = parseTomlValueText(raw)
    return value === undefined ? raw : value
  }
  const same = (left: unknown, right: unknown) => canonicalJson(canonicalValue(left)) === canonicalJson(canonicalValue(right))
  if (request.expected !== undefined) {
    const current = Object.hasOwn(fields, key) ? fields[key] : isBody ? '' : undefined
    if (!same(current, decode(request.expected))) {
      return { status: 'stale', reason: `${key} changed after the conflict was recorded` }
    }
  }
  const next: FieldMap = { ...fields }
  const value = decode(request.value)
  if (value === undefined) delete next[key]
  else next[key] = value
  const merged = unflattenTables(next)
  const text = renderExactly(merged, markdown, bodyKey, { base: side, ours: side, theirs: side })
  return text === null ? { status: 'unwritable', reason: `the object would not read back with ${key} set` } : { status: 'written', text }
}

// ─── Field maps (the Swift `mergeStructuredFields` API) ──────────────────────

export type TomlFieldMapMergeRequest = {
  path: string
  base: Record<string, string>
  ours: Record<string, string>
  theirs: Record<string, string>
  resolve?: VaultFileMergeRequest['resolve']
}

/**
 * The field merge over flat maps of raw TOML value texts (`external.etag` → `"e1"`), the shape
 * PoutineGitCore's `mergeStructuredFields` takes. A text that isn't a TOML value is a string.
 */
export function mergeTomlFieldMaps(request: TomlFieldMapMergeRequest): { merged: Record<string, string>; conflicts: VaultFileConflictField[] } {
  const decode = (raw: string) => {
    const value = parseTomlValueText(raw)
    return value === undefined ? raw : value
  }
  const decodeMap = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([key, raw]) => [key, decode(raw)]))
  const format = decode(request.ours.format ?? request.theirs.format ?? request.base.format ?? '')
  const policy = kindMergePolicy(kindForFolder(request.path) ?? objectKindFromFormat(format))
  const resolve = request.resolve
  const result = mergeObjectFields(policy, decodeMap(request.base), decodeMap(request.ours), decodeMap(request.theirs), {
    resolve: resolve
      ? (field, ours, theirs) => {
        const text = resolve(field, request.ours[field] ?? tomlValueText(ours), request.theirs[field] ?? tomlValueText(theirs))
        return text === null || text === undefined ? undefined : { value: decode(text) }
      }
      : undefined,
  })
  // A value the sides that hold it wrote the same way keeps that text; one written differently
  // (`5.0` and `5.00`) is returned as the writer writes it (`5`), the same on both devices.
  const rawFor = (key: string, value: unknown) => {
    const texts = new Set([request.ours, request.theirs, request.base]
      .map((side) => side[key])
      .filter((raw): raw is string => raw !== undefined && canonicalJson(decode(raw)) === canonicalJson(value)))
    const [onlyText] = texts
    return texts.size === 1 && onlyText !== undefined ? onlyText : tomlValueText(value) ?? ''
  }
  const merged = Object.fromEntries(Object.entries(flattenTables(result.merged)).map(([key, value]) => [key, rawFor(key, value)]))
  return {
    merged,
    conflicts: result.conflicts.map((field) => ({ field, body: false, base: request.base[field] ?? null, ours: request.ours[field] ?? null, theirs: request.theirs[field] ?? null, ...(result.reasons?.[field] ? { reason: result.reasons[field] } : {}) })),
  }
}

// ─── Non-object files by top-level key (merge.yaml `files`) ─────────────────

type YamlKeys = { preamble: string[]; keys: string[]; blocks: Map<string, string[]> }

function trimLineEnd(line: string) {
  return trimTrailingAny(line, ' \t')
}

/** A top-level key line (`key: value`, `key:`): not indented, a comment or a list item. */
function topLevelKey(line: string): string | null {
  const first = line[0]
  if (first === undefined || first === ' ' || first === '\t' || first === '#' || first === '-') return null
  const colon = line.indexOf(':')
  if (colon <= 0) return null
  const key = line.slice(0, colon)
  if (key.includes(' ')) return null
  const after = line[colon + 1]
  return after === undefined || after === ' ' || after === '\t' ? key : null
}

function parseYamlKeys(text: string): YamlKeys {
  const lines = markdownTextLines(text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n'))
  const preamble: string[] = []
  const keys: string[] = []
  const blocks = new Map<string, string[]>()
  let current: string | null = null
  for (const line of lines) {
    const key = topLevelKey(line)
    if (key !== null && !blocks.has(key)) {
      current = key
      keys.push(key)
      blocks.set(key, [trimLineEnd(line)])
    } else if (current !== null) {
      blocks.get(current)?.push(trimLineEnd(line))
    } else if (line.trim()) {
      preamble.push(trimLineEnd(line))
    }
  }
  // Trailing blank lines belong to no key (the renderer adds the final newline).
  for (const block of blocks.values()) {
    while (block.length > 1 && block[block.length - 1] === '') block.pop()
  }
  return { preamble, keys, blocks }
}

function yamlScalar(document: YamlKeys, key: string): string | null {
  const first = document.blocks.get(key)?.[0]
  if (first === undefined) return null
  const value = first.slice(key.length + 1).trim()
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) return value.slice(1, -1)
  return value
}

function yamlIsEmpty(document: YamlKeys, key: string) {
  const block = document.blocks.get(key)
  if (!block) return true
  if (block.length > 1) return false
  return ['', '""', "''", 'null', '~', '[]', '{}'].includes((block[0] ?? '').slice(key.length + 1).trim())
}

function renderYaml(preamble: readonly string[], keys: readonly string[], blocks: ReadonlyMap<string, readonly string[]>) {
  return `${[...preamble, ...keys.flatMap((key) => blocks.get(key) ?? [])].join('\n')}\n`
}

/** Two key blocks are the same lines, scalar by scalar. */
function sameBlock(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  if (!left || !right) return left === right
  return left.length === right.length && left.every((line, index) => line === right[index])
}

/** The side whose `primaryClock` names the earlier instant (a side without one is newer; equal:
 *  the smaller normalized text). Symmetric, so both devices pick the same side. */
function isPrimary(left: YamlKeys, right: YamlKeys, clock: string | null) {
  const leftClock = clock ? yamlScalar(left, clock) || null : null
  const rightClock = clock ? yamlScalar(right, clock) || null : null
  if (leftClock && rightClock && leftClock !== rightClock) return compareTimestamps(leftClock, rightClock) < 0
  if (leftClock && !rightClock) return true
  if (!leftClock && rightClock) return false
  return compareCodePoints(renderYaml(left.preamble, left.keys, left.blocks), renderYaml(right.preamble, right.keys, right.blocks)) <= 0
}

function mergeYamlKeys(policy: FileMergePolicy, request: VaultFileMergeRequest): VaultFileMergeResult {
  const ours = parseYamlKeys(request.ours)
  const theirs = parseYamlKeys(request.theirs)
  const base = request.base ? parseYamlKeys(request.base) : null
  const oursFirst = isPrimary(ours, theirs, policy.primaryClock)
  const primary = oursFirst ? ours : theirs
  const secondary = oursFirst ? theirs : ours
  const keys = [...primary.keys, ...secondary.keys.filter((key) => !primary.keys.includes(key))]
  const blocks = new Map<string, string[]>()
  const conflicting: string[] = []
  const take = (key: string, block: string[] | undefined) => {
    if (block) blocks.set(key, block)
  }
  for (const key of keys) {
    const ourBlock = ours.blocks.get(key)
    const theirBlock = theirs.blocks.get(key)
    if (sameBlock(ourBlock, theirBlock)) {
      take(key, ourBlock)
      continue
    }
    if (base) {
      const baseBlock = base.blocks.get(key)
      if (sameBlock(ourBlock, baseBlock)) {
        take(key, theirBlock)
        continue
      }
      if (sameBlock(theirBlock, baseBlock)) {
        take(key, ourBlock)
        continue
      }
    }
    const strategy = policy.fields[key] ?? 'scalar'
    if (strategy === 'earliest' || strategy === 'latest') {
      const direction = strategy === 'earliest' ? -1 : 1
      const ourValue = yamlScalar(ours, key)
      const values = [ourValue, yamlScalar(theirs, key)].filter((value): value is string => Boolean(value))
      const pick = values.reduce<string | null>((best, value) => (best === null || compareTimestamps(value, best) * direction > 0 ? value : best), null)
      take(key, pick === ourValue ? ourBlock : theirBlock)
    } else if (!base && yamlIsEmpty(ours, key) !== yamlIsEmpty(theirs, key)) {
      // Both sides created the file (a device joining a vault): an empty value never beats one.
      take(key, yamlIsEmpty(ours, key) ? theirBlock : ourBlock)
    } else if (!base || strategy === 'primary') {
      take(key, primary.blocks.get(key) ?? secondary.blocks.get(key))
    } else {
      conflicting.push(key)
    }
  }
  if (conflicting.length > 0) return conflict(`both sides changed ${conflicting.join(', ')}`)
  const preamble = primary.preamble.length > 0 ? primary.preamble : secondary.preamble
  return { status: 'merged', text: renderYaml(preamble, keys.filter((key) => blocks.has(key)), blocks) }
}
