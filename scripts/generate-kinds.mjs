#!/usr/bin/env node
// Kind generator (plan item 59, spike p1): reads kinds/*.kind.toml and writes kinds/kinds.generated.json.
//
//   node scripts/generate-kinds.mjs                 write kinds/kinds.generated.json (whole file)
//   node scripts/generate-kinds.mjs --lenient       parity runs only: a missing merge rule is not an error
//   node scripts/generate-kinds.mjs --check         exit 1 when the file on disk differs from the output
//   node scripts/generate-kinds.mjs --dir <d> --out <f>   read another folder (tests plant bad keys there); writes nothing unless --out names the JSON
//
// Rules: (1) every table at every level is checked against SPEC below: an unknown key is an error, with a
// "did you mean" hint; (2) every error is collected and printed, and nothing is written when there is one;
// (3) defaults are filled in here, so the JSON holds every value and the app applies none;
// (4) the file is written whole, never patched (no anchors).
import fs from 'node:fs'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { ruleExpressionIdentifiers } from '../src/domain/ruleExpression.ts'
import { renderKindTypes } from './lib/kindTypes.mjs'
import { writeOrCheckGenerated } from './lib/writeOrCheckOutputs.mjs'

const repoRoot = path.resolve(import.meta.dirname, '..')

// ─── The closed key spec ─────────────────────────────────────────────────────
// A leaf is a type name; { table: {...} } a table with fixed keys; { array: {...} } an array of such tables;
// { map: leaf } a table whose keys are data (chatContextDefaults, statusIcons, filterValues ...).
const S = 'string', B = 'boolean', N = 'number', I = 'integer', SL = 'string[]', A = 'any'
const strategy = { enum: ['scalar', 'text', 'set', 'latest', 'earliest', 'rows', 'log'] }
const readModelBlock = {
  alias: S, relatedPreviewRows: SL, equalityFilters: SL, columnOrder: SL,
  indexes: { array: { columns: SL, join: S } },
  title: { table: { fields: SL, firstLine: B, fallback: S, searchFallback: S, searchFallbackText: S, join: S, untitledLabel: S } },
  listOrder: { table: { priorityDesc: SL, defaultSort: S, defaultSortDirection: { enum: ['asc', 'desc'] }, fallbackField: S } },
  globalSearch: { table: { metaField: S, metaOrPath: B, relatedFields: SL, matchedWhenReferenced: SL } },
  filters: { array: { key: S, type: { enum: ['string', 'boolean', 'enum', 'string[]', 'record'] }, options: SL, doc: S, context: B, viewOptions: SL } },
  computed: { array: { key: S, type: { enum: ['number', 'string', 'boolean', 'string[]', 'ref', 'ref[]'] }, sortable: B, required: B, rowless: B, doc: S } },
}
export const SPEC = {
  kind: S, labelSingular: S, labelPlural: S, lucideIcon: S, objectIcon: S, sfSymbol: S, storage: { enum: ['toml', 'markdown'] },
  bodyField: S, pluralId: S, hasAssets: B, assetDirectory: S, referenceLabelDateField: S,
  dragOut: { enum: ['asset'] }, idStrategy: { enum: ['random', 'dated', 'derived', 'minted'] }, userCreatable: B,
  navigation: { table: { showInSidebar: B, sidebarOrder: I, commandOrder: I, newCommandOrder: I, listSfSymbol: S, advancedOnly: B } },
  actions: { table: { actionBar: SL, contextMenu: SL, linkedMenu: SL, swipe: SL } },
  referenceTarget: { table: { creatable: B, createFrom: { enum: ['displayField', 'namedDraft'] } } },
  sandbox: { table: { writable: B, deletable: B } },
  chat: { table: { createFields: SL, writable: B } },
  cards: { table: { fromSelection: B } },
  links: { table: { bodyBacklinks: B, deleteBlockingFields: SL } },
  calendar: { table: { dateField: S } },
  capture: { table: { label: S, titleFallbacks: { map: S }, defaults: { map: A }, swiftConstants: B } },
  saveTransforms: { array: { id: S, when: S, set: { map: A }, clear: SL, appendUnique: { map: A } } },
  merge: { table: { clockGroups: { map: { table: { clock: S, members: SL } } } } },
  code: { table: { app: S, ui: S, record: S, readModel: S, indexExtras: S, panel: S, hooks: SL, modules: SL } },
  id: { table: { shape: S } },
  panel: { table: { chatContextDefaults: { map: S }, chatContextExcerptKey: S, indexedFallback: { enum: ['persisted', 'always'] },
    relatedSections: { array: { id: S, title: S, objectType: S, backlinks: B, action: S } } } },
  list: { table: { titleField: S, multilineRows: B, filterOption: B, searchDateStyle: S,
    filterControl: { enum: ['task', 'recorded', 'person', 'project', 'note', 'source', 'archive'] },
    sortChoices: { array: { value: S, label: S } }, countMeta: { array: { id: S, singular: S, icon: S } },
    createTemplates: { array: { id: S, label: S } },
    presenceFilters: { array: { key: S, label: S, ariaLabelSuffix: S, relatedControl: S } },
    relatedFilterControls: SL, relatedFilterDefaults: { map: S }, relatedSectionControls: { map: SL },
    filters: { array: { key: S, type: { enum: ['string', 'boolean', 'enum', 'string[]'] }, options: SL, default: A, optional: B } },
    readModelFilterFields: SL, sortColumns: { map: S }, bundled: B, directDraftSave: B,
  } },
  preview: { array: { id: S, when: S } },
  poutineView: { table: { filters: SL, sorts: SL, columns: SL, contextFilters: SL,
  } },
  readModel: { table: readModelBlock },
  fields: { array: {
    key: S, type: { enum: ['text', 'longtext', 'date', 'datetime', 'boolean', 'number', 'select', 'reference', 'references', 'people', 'tags', 'table', 'taskSuggestions', 'paperRows', 'sourcePages'] },
    label: S, doc: S, order: I, required: B, optional: B, default: A, options: SL, refKind: S, idPrefix: S, format: { enum: ['recurrence', 'cron'] },
    placeholder: S, singleLine: B, statusIcons: { map: S }, statusSymbols: { map: S },
    showInList: B, filterable: B, sortable: B, searchable: B, row: { any: [false, 'string', 'optional', 'title'] }, dateKind: { enum: ['date-only', 'utc-instant'] },
    storage: { enum: ['excluded', 'fts-only'] }, storageReason: S, join: B, readModelColumn: B,
    merge: { any: strategy, rows: { table: { rowKey: S, fields: { map: S }, keys: { map: S }, removal: { enum: ['wins'] }, clockGroups: { map: { table: { clock: S, members: SL } } } } } },
    writer: { enum: ['user', 'machine'] }, aiWritable: B, aiVisible: B, typeName: S,
    defaultFrom: { enum: ['today', 'learnDay', 'now'] }, blank: A,
    combine: { enum: ['first', 'union', 'any', 'every', 'latest', 'append', 'survivor'] }, combineGroup: S, clone: B,
    icon: { enum: ['letterF', 'letterL', 'title', 'status', 'favorite', 'urgent', 'due', 'completed', 'letterP'] },
    panelHidden: B, readOnly: B, markdown: B, showWhen: S, platforms: SL, slot: { enum: ['location', 'title', 'body', 'after'] }, panelLabel: S, optionLabels: { map: S }, whenUnarchived: { table: { from: S, to: S } },
    inline: B, fullWidth: B, showError: B, dictation: B, focusWhen: { enum: ['new'] },
    widget: { enum: ['projectLocation', 'parentProjectLocation', 'taskParent', 'teamSubteams', 'sourceChatRef', 'linkedObject', 'readOnlyPeople', 'personContact', 'routineModel', 'routineRunsOn', 'markdownBody', 'taskTeams'] }, widgetFields: SL,
    draftCodec: { enum: ['suggestionText', 'dateOnly'] }, trim: B, items: { enum: ['strings', 'tags', 'ids'] }, whenEmpty: { enum: ['store', 'absent', 'keep'] }, missingAs: { enum: [''] },
    keepDraftAfterSave: B, clearMatchingDraft: B,
  } },
}
export const RECORD_SPEC = {
  record: S, labelSingular: S, labelPlural: S, lucideIcon: S, sfSymbol: S, directory: S, idPrefix: S, extensions: SL, panelIdKey: S,
  navigation: SPEC.navigation, actions: { table: { contextMenu: SL } }, conflictLabels: { map: S },
  // A record has no [[fields]], so its read-model columns and its row are stated.
  readModel: { table: {
    ...readModelBlock, searchColumns: SL,
    columns: { array: { key: S, list: B, filter: B, sort: B, fts: B, dateKind: S } },
  } },
  row: { table: { fields: { array: { key: S, type: { enum: ['string', 'number', 'boolean', 'string[]', 'ref'] }, optional: B, doc: S } } } },
}

// ─── Validation against SPEC ─────────────────────────────────────────────────
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)
const describe = (v) => (Array.isArray(v) ? 'a list' : isPlain(v) ? 'a table' : typeof v)

function checkLeaf(type, value, where, errors) {
  if (type === 'any') return
  if (typeof type === 'object' && type.enum) { if (!type.enum.includes(value)) errors.push(`${where}: ${JSON.stringify(value)} is not one of ${type.enum.join(', ')}.`); return }
  if (typeof type === 'object' && type.any) {
    // A union of leaves and tables: a string strategy, or a rows table; or the literal values listed.
    if (Array.isArray(type.any)) { if (!type.any.includes(value)) errors.push(`${where}: ${JSON.stringify(value)} is not one of ${type.any.map((x) => JSON.stringify(x)).join(', ')}.`); return }
    if (isPlain(value)) return checkTable(type.rows.table, value, where, errors)
    return checkLeaf(type.any, value, where, errors)
  }
  if (typeof type === 'object' && type.table) return checkTable(type.table, value, where, errors)
  if (typeof type === 'object' && type.array) {
    if (!Array.isArray(value)) return void errors.push(`${where}: expected a list of tables, found ${describe(value)}.`)
    value.forEach((item, index) => checkTable(type.array, item, `${where}[${isPlain(item) && typeof item.key === 'string' ? item.key : index}]`, errors))
    return
  }
  if (typeof type === 'object' && type.map) {
    if (!isPlain(value)) return void errors.push(`${where}: expected a table, found ${describe(value)}.`)
    for (const [key, item] of Object.entries(value)) checkLeaf(type.map, item, `${where}.${key}`, errors)
    return
  }
  const ok = type === S ? typeof value === 'string' : type === B ? typeof value === 'boolean' : type === N ? typeof value === 'number'
    : type === I ? Number.isInteger(value) : type === SL ? Array.isArray(value) && value.every((x) => typeof x === 'string') : false
  if (!ok) errors.push(`${where}: expected ${type === SL ? 'a list of strings' : type}, found ${describe(value)}.`)
}

function checkTable(spec, value, where, errors) {
  if (!isPlain(value)) return void errors.push(`${where}: expected a table, found ${describe(value)}.`)
  const known = Object.keys(spec)
  for (const [key, item] of Object.entries(value)) {
    if (!(key in spec)) {
      const near = known.filter((k) => editDistance(k.toLowerCase(), key.toLowerCase()) <= 2).sort((a, b) => editDistance(a, key) - editDistance(b, key))[0]
      errors.push(`${where === '' ? 'top level' : where}: unknown key "${key}"${near ? ` (did you mean "${near}"?)` : ` (allowed: ${known.join(', ')})`}.`)
      continue
    }
    checkLeaf(spec[key], item, where === '' ? key : `${where}.${key}`, errors)
  }
}

// ─── Derivations ────────────────────────────────────────────────────────────────
const pascal = (s) => s.split(/[-_]/).map((p) => p[0].toUpperCase() + p.slice(1)).join('')
const deriveLabel = (key) => { const sp = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2'); return sp[0].toUpperCase() + sp.slice(1).toLowerCase() }
const schemaType = { text: 'string', longtext: 'text', select: 'enum', reference: 'id', references: 'id[]', people: 'id[]', tags: 'string[]', taskSuggestions: 'taskSuggestion[]', paperRows: 'paperRow[]', sourcePages: 'sourcePage[]' }
const fieldSchemaType = (f) => schemaType[f.type] ?? f.type
const controlFor = (f) => ({ date: 'date', datetime: 'datetime', boolean: 'checkbox', select: 'select', reference: 'reference', references: 'reference-list', people: 'reference-list', tags: 'tag-list', taskSuggestions: 'textarea', paperRows: 'textarea', sourcePages: 'textarea' })[f.type]
  ?? (f.type === 'longtext' ? (f.singleLine ? 'text' : 'textarea') : 'text')
const listTypes = new Set(['references', 'people', 'tags', 'taskSuggestions', 'paperRows', 'sourcePages'])
const isOptional = (f) => f.optional === true || (!f.required && ['reference', 'date', 'datetime', 'table'].includes(f.type))
function defaultValue(f) {
  if (f.optional) return undefined
  if (f.default !== undefined) return f.default
  if (f.required && (f.type === 'text' || f.type === 'longtext')) return undefined
  if (f.type === 'boolean') return false
  if (f.type === 'number') return 0
  if (listTypes.has(f.type)) return []
  if (f.type === 'select') return f.options[0]
  return isOptional(f) ? undefined : ''
}
const strip = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined))
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]))
const FIELD_POLICY_KEYS = ['typeName', 'defaultFrom', 'blank', 'combine', 'combineGroup', 'clone', 'icon', 'readOnly', 'markdown', 'showWhen', 'platforms', 'slot', 'panelLabel', 'optionLabels', 'whenUnarchived',
  'inline', 'fullWidth', 'showError', 'dictation', 'focusWhen', 'widget', 'widgetFields', 'draftCodec', 'trim', 'items', 'whenEmpty', 'missingAs', 'keepDraftAfterSave', 'clearMatchingDraft']
const KIND_POLICY_KEYS = ['dragOut', 'idStrategy', 'userCreatable', 'chat', 'sandbox', 'links', 'capture', 'saveTransforms', 'code', 'id']
/** The list filters' defaults: \`archive: 'active'\` first unless the kind declares an archive filter. */
function listFilterDefaults(raw) {
  const filters = raw.list?.filters ?? []
  const declared = Object.fromEntries(filters.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]))
  return filters.some((f) => f.key === 'archive') ? declared : { archive: 'active', ...declared }
}

// Base fields every kind has (src/domain/objectSchemas.ts `baseFields`).
const baseFieldKeys = ['id', 'createdAt', 'updatedAt', 'pinned', 'archived']
const baseFields = (kind) => [
  { key: 'id', label: 'ID', type: 'id', required: true, idPrefix: kind, ui: { control: 'text', order: 0, panelHidden: true } },
  { key: 'createdAt', label: 'Created', type: 'datetime', required: true, ui: { control: 'datetime', order: 900, panelHidden: true } },
  { key: 'updatedAt', label: 'Updated', type: 'datetime', required: true, ui: { control: 'datetime', order: 901, panelHidden: true } },
  { key: 'pinned', label: 'Pinned', type: 'boolean', required: true, default: false, ui: { control: 'checkbox', order: 902, panelHidden: true } },
  { key: 'archived', label: 'Archived', type: 'boolean', required: true, default: false, ui: { control: 'checkbox', order: 903, panelHidden: true } },
]

// Merge defaults (they were merge.yaml's `version`, `typeDefaults` and `allKinds`). Object rules are on each kind's
// `[[fields]]` `merge` and `[merge.clockGroups]`; docs/creating-kinds.md has the key shapes.
// The engine (src/domain/objectThreeWayMerge.ts, vaultFileMerge.ts) runs in TypeScript at the save boundary and
// bundled for JavaScriptCore in PoutineGitCore. Every strategy first takes the shared value when both sides agree
// and the changed side when only one changed; the strategy decides only a field BOTH sides changed differently:
//   scalar   one value: a conflict.
//   text     free text: line-level diff3 (word-level inside a region both sides edited).
//   set      unordered strings: base items both kept plus every addition; a removal on either side wins.
//   latest / earliest   a clock: the later / earlier instant (never a conflict).
//   fields   a [table]: merged key by key as dotted fields (`external.fetchedAt`).
//   rows     an array of tables merged row by row, rows matched by `rowKey`; `removal = "wins"` makes a row removed on one
//            side and edited on the other stay removed; the row's `clockGroups` follow the object rule below.
//   log      an append-only JSON-array log: the union of entries keyed by (`at`, `grade`), sorted by `at`.
// A field the schema does not declare is never dropped: `set` when every side holds plain strings, else `scalar`.
// `typeDefaults`: the strategy per schema field type; every type a schema uses must be listed. `allKinds`: the
// object-base fields: updatedAt is the later of the two SYNCED values (every device picks the same one whatever its
// clock says); createdAt is when the object FIRST existed on any device. `clockGroups` list fields that only mean
// something together, stamped by one clock field: the side with the later clock takes the whole group (equal
// clocks: the larger member values); a group changed on one side only merges field by field. The `text` overrides
// are the free-text names and titles typed by people; every other `string` is one value.
// version: 1 (nothing reads it).
export const mergeTypeDefaults = { id: 'scalar', string: 'scalar', text: 'text', number: 'scalar', boolean: 'scalar', enum: 'scalar', date: 'scalar', datetime: 'scalar', 'id[]': 'set', 'string[]': 'set', table: 'fields', 'paperRow[]': 'rows', 'taskSuggestion[]': 'rows', 'sourcePage[]': 'rows' }
export const mergeAllKinds = { updatedAt: 'latest', createdAt: 'earliest' }
/** A rows field's merge policy: the row key, the row fields' strategies, whether a removal beats an edit
 *  (`removal = "wins"`), and the row's clock groups (`clockGroups`, the same rule as an object's). */
const rowMergePolicy = (m) => strip({
  key: m.rowKey, fields: sortKeys(m.fields ?? {}), removalWins: m.removal === 'wins' ? true : undefined,
  clockGroups: m.clockGroups ? Object.entries(m.clockGroups).map(([name, g]) => ({ name, clock: g.clock, members: g.members })) : undefined,
})
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

function regexError(source) {
  try { new RegExp(source, 'u'); return '' } catch (error) { return `${source} is not a valid regular expression (${error.message})` }
}

/** The ids a kind's creator mints, as a regex source. Nothing reads it at run time yet: `isConfiguredObjectId` keeps its prefix check. */
export const idShapesByStrategy = {
  random: (kind) => `^${kind}_[A-Za-z0-9]{8}$`,
  dated: (kind) => `^${kind}_[0-9_TZ-]+_[A-Za-z0-9]{4}$`,
  derived: (kind) => `^${kind}_[A-Za-z0-9_]+$`,
  minted: (kind) => `^${kind}_[A-Za-z0-9_-]+$`,
}
const derivedIdShape = (kind, strategy) => idShapesByStrategy[strategy](kind)

export const FORM_WIDGET_NAMES = ['projectLocation', 'parentProjectLocation', 'sourceChatRef', 'linkedObject', 'readOnlyPeople', 'taskParent', 'taskTeams', 'teamSubteams', 'personContact', 'routineModel', 'routineRunsOn', 'markdownBody']
const FORM_PLATFORMS = ['desktop', 'ipad', 'iphone']
const SHOW_WHEN_ROOTS = new Set(['record', 'today', 'has', 'size'])

/** The problems of one showWhen expression: bad syntax (the app's own parser says), a name outside the rule 3 roots, an unknown field. */
export function showWhenProblems(expression, keys) {
  let names
  try { names = ruleExpressionIdentifiers(expression) } catch (error) { return [error instanceof Error ? error.message : String(error)] }
  const problems = []
  for (const name of names) {
    const [root, field] = name.split('.')
    if (!SHOW_WHEN_ROOTS.has(root)) problems.push(`may read only record and today (rule 3): "${name}"`)
    else if (root === 'record' && field !== undefined && !keys.has(field) && !baseFieldKeys.includes(field)) problems.push(`names unknown "record.${field}"`)
  }
  return problems
}

/** Form-key checks (F-common section 1); readOnly's writer check and widgetFields-needs-widget are in buildKind. Each rule pushes one error naming `<kind>.<field>`. */
export function checkFormKeys(kindName, fields, errors) {
  const keys = new Set(fields.map((field) => field.key))
  const byKey = new Map(fields.map((field) => [field.key, field]))
  for (const field of fields) {
    const at = `${kindName}.${field.key}`
    for (const platform of field.platforms ?? []) if (!FORM_PLATFORMS.includes(platform)) errors.push(`${at}: platforms names "${platform}", not one of ${FORM_PLATFORMS.join(', ')}`)
    for (const value of Object.keys(field.optionLabels ?? {})) {
      if (!field.options?.includes(value)) errors.push(`${at}: optionLabels names "${value}", not in options`)
    }
    if (field.widget && !FORM_WIDGET_NAMES.includes(field.widget)) errors.push(`${at}: unknown widget "${field.widget}"`)
    for (const other of field.widgetFields ?? []) {
      if (!keys.has(other)) errors.push(`${at}: widgetFields names unknown field "${other}"`)
      else if (other !== field.key && byKey.get(other).panelHidden !== true) errors.push(`${at}: widgetFields "${other}" must be panelHidden`)
    }
    if (field.showWhen) for (const problem of showWhenProblems(field.showWhen, keys)) errors.push(`${at}: showWhen ${problem}`)
  }
}

function buildKind(raw, fileName, errors, lenient = false) {
  const where = fileName
  const err = (m) => errors.push(`${where}: ${m}`)
  for (const key of ['kind', 'pluralId', 'labelSingular', 'labelPlural', 'lucideIcon', 'sfSymbol']) if (typeof raw[key] !== 'string' || !raw[key]) err(key === 'pluralId' ? `${raw.kind ?? where}: pluralId is required` : `${key} is required.`)
  if (!Array.isArray(raw.fields) || !raw.fields.length) err('at least one [[fields]] entry is required.')
  if (raw.userCreatable === false && raw.navigation?.newCommandOrder !== undefined) err(`${raw.kind}: userCreatable = false can't have newCommandOrder`)
  if (fileName !== `${raw.kind}.kind.toml`) err(`file name must be ${raw.kind}.kind.toml.`)
  const idShapeError = raw.id?.shape === undefined ? '' : regexError(raw.id.shape)
  if (idShapeError) err(`id.shape: ${idShapeError}`)
  if (errors.length) return null
  const kind = raw.kind
  const storage = raw.storage ?? 'toml'
  const pluralId = raw.pluralId
  const tableName = pluralId
  const listSfSymbol = raw.navigation?.listSfSymbol ?? raw.sfSymbol
  const sidebarOrder = raw.navigation?.sidebarOrder ?? 79
  const commandOrder = raw.navigation?.commandOrder ?? sidebarOrder
  const bodyField = raw.bodyField ?? ''
  if (storage === 'markdown' && !bodyField) err('storage = "markdown" requires bodyField.')

  // fields
  let order = 0
  const fields = raw.fields.map((entry) => {
    const type = entry.type
    const refKind = type === 'people' ? 'person' : entry.refKind ?? ''
    if (entry.type === 'select' && !entry.options?.length) err(`field "${entry.key}": select needs options.`)
    if (['reference', 'references'].includes(type) && !refKind && !entry.idPrefix) err(`field "${entry.key}": ${type} needs refKind.`)
    if (entry.optional && entry.required) err(`field "${entry.key}": optional and required together.`)
    if (entry.optional && entry.default !== undefined) err(`field "${entry.key}": an optional field has no default.`)
    order = entry.order ?? order + 10
    return { ...entry, type, label: entry.label ?? deriveLabel(entry.key), refKind, options: entry.options ?? [], required: entry.required === true, optional: entry.optional === true, order }
  })
  const fieldKeys = new Set(fields.map((f) => f.key))
  const dup = fields.map((f) => f.key).find((k, i, all) => all.indexOf(k) !== i)
  if (dup) err(`field key "${dup}" is duplicated.`)
  for (const f of fields) {
    if (f.readOnly === true && f.writer !== 'machine') err(`${kind}.${f.key}: readOnly needs writer = "machine".`)
    if (f.readOnly === true && f.aiWritable === true) err(`${kind}.${f.key}: readOnly can't be aiWritable.`)
    if (f.widgetFields && !f.widget) err(`${kind}.${f.key}: widgetFields needs widget.`)
    if (f.whenUnarchived && ![f.whenUnarchived.from, f.whenUnarchived.to].every((o) => f.options?.includes(o))) err(`${kind}.${f.key}: whenUnarchived from and to must both be in options.`)
  }

  checkFormKeys(kind, fields, errors)

  const schemaFields = fields.map((f) => {
    const dv = defaultValue(f)
    const multiline = f.type === 'longtext' && !f.singleLine
    const lineMode = f.type === 'text' || f.type === 'longtext' ? (multiline ? 'multiline' : 'single-line') : undefined
    const out = strip({
      key: f.key, label: f.label, type: fieldSchemaType(f),
      required: f.required || undefined,
      enumValues: f.type === 'select' ? f.options : undefined,
      references: f.refKind || undefined,
      idPrefix: f.refKind || f.idPrefix || undefined,
      default: dv,
      format: f.format,
      ui: strip({ control: controlFor(f), order: f.order, lineMode, placeholder: f.placeholder || undefined,
        panelHidden: f.panelHidden === true ? true : undefined,
        icon: f.icon, readOnly: f.readOnly === true ? true : undefined, showWhen: f.showWhen, platforms: f.platforms?.length ? f.platforms : undefined,
        slot: f.slot, panelLabel: f.panelLabel, optionLabels: f.optionLabels, inline: f.inline === true ? true : undefined,
        fullWidth: f.fullWidth === true ? true : undefined, dictation: f.dictation === false ? false : undefined, focusWhen: f.focusWhen,
        showError: f.showError === true ? true : undefined, widget: f.widget, widgetFields: f.widgetFields?.length ? f.widgetFields : undefined,
        statusOptions: f.statusIcons ? Object.fromEntries(Object.entries(f.statusIcons).map(([o, icon]) => [o, f.statusSymbols?.[o] ? { icon, symbol: f.statusSymbols[o] } : { icon }])) : undefined }),
    })
    return out
  })
  const schema = strip({
    kind, format: `poutine.${kind}.v1`, tableName, vaultDirectory: kind, fileExtension: storage === 'markdown' ? 'md' : 'toml',
    displayField: raw.list?.titleField ?? fields[0].key,
    markdownDocument: storage === 'markdown' ? true : undefined, bodyField: bodyField || undefined,
    hasAssets: raw.hasAssets === true ? true : undefined, assetDirectory: raw.assetDirectory,
    referenceLabelDateField: raw.referenceLabelDateField,
    calendar: raw.calendar ? { dateField: raw.calendar.dateField } : undefined,
    referenceTarget: raw.referenceTarget && Object.keys(raw.referenceTarget).length ? strip({ creatable: raw.referenceTarget.creatable === true ? true : undefined, createFrom: raw.referenceTarget.createFrom }) : undefined,
    sandboxWritable: raw.sandbox?.writable === true ? true : undefined,
    cardsFromSelection: raw.cards?.fromSelection === true ? true : undefined,
    bodyBacklinks: raw.links?.bodyBacklinks === true ? true : undefined,
    fields: [...baseFields(kind), ...schemaFields],
  })

  // storage config (src/domain/objectStorage.ts normalObjectStorageConfig)
  const storageConfig = { kind, directory: kind, idPrefix: kind, fileExtension: schema.fileExtension }

  // navigation registry entry + sidebar
  const navigation = {
    display: { label: raw.labelPlural, icon: raw.objectIcon ?? raw.lucideIcon, listSymbol: listSfSymbol, newIcon: 'plus' },
    navigation: { showInSidebar: raw.navigation?.showInSidebar !== false, sidebarOrder, listAction: `navigate.${pluralId}`, newAction: `new.${kind}`, advancedOnly: false, commandOrder, newCommandOrder: raw.navigation?.newCommandOrder ?? commandOrder },
  }

  const actions = {
    actionBar: raw.actions?.actionBar ?? ['pin', 'archive', 'id', 'copyLink', 'undoField', 'history', 'chat', 'raw', 'delete'],
    contextMenu: raw.actions?.contextMenu ?? ['open', 'copyLink', 'pin', 'archive', 'chat', 'delete'],
    linkedMenu: raw.actions?.linkedMenu ?? ['open'],
    swipe: raw.actions?.swipe ?? ['pin'],
  }

  const panel = strip({
    chatContextDefaults: raw.panel?.chatContextDefaults ?? {},
    chatContextExcerptKey: raw.panel?.chatContextExcerptKey,
    relatedSections: (raw.panel?.relatedSections ?? []).map((s) => strip({ id: s.id, title: s.title, objectType: s.objectType, backlinks: s.backlinks === true ? true : undefined, action: s.action })),
  })

  const preview = (raw.preview ?? []).map((p) => ({ id: p.id, when: p.when }))

  // list config (objectListKindConfigs): only declared options; absent when none
  const L = raw.list ?? {}
  const list = strip({
    filterOption: L.filterOption === true ? true : undefined, multilineRows: L.multilineRows === true ? true : undefined, searchDateStyle: L.searchDateStyle, filterControl: L.filterControl,
    countMeta: L.countMeta, presenceFilters: L.presenceFilters, sortChoices: L.sortChoices, createTemplates: L.createTemplates,
    relatedFilterControls: L.relatedFilterControls, relatedFilterDefaults: L.relatedFilterDefaults, relatedSectionControls: L.relatedSectionControls,
    readModelFilterFields: L.readModelFilterFields, sortColumns: L.sortColumns,
    bundled: L.bundled, directDraftSave: L.directDraftSave === true ? true : undefined,
  })

  // read model (src/services/readModel/config.ts)
  const R = raw.readModel ?? {}
  const readColumn = (f) => {
    const isList = f.type === 'references' || f.type === 'people' || (f.type === 'tags' && f.join)
    if (f.storage || isList) {
      const reason = f.storageReason || (f.type === 'tags' ? `tag list represented by ${kind}_${f.key}` : f.join ? `multi-value ${f.refKind} reference represented by ${kind}_${f.key}` : `multi-value reference loaded from the ${kind} object`)
      return strip({ key: f.key, storage: f.storage || 'excluded', reason, row: f.row === false ? false : undefined })
    }
    const isDate = f.type === 'date' || f.type === 'datetime'
    const dateKind = f.dateKind || (isDate && f.sortable ? (f.type === 'date' ? 'date-only' : 'utc-instant') : undefined)
    const searchable = (f.type === 'text' || f.type === 'longtext') && f.searchable !== false
    return strip({ key: f.key, list: f.showInList !== false || undefined, filter: f.filterable || undefined, sort: f.sortable || undefined, fts: searchable || undefined, dateKind, row: f.row })
  }
  const ordered = R.columnOrder ? R.columnOrder.map((k) => fields.find((f) => f.key === k)).filter(Boolean) : fields.filter((f) => f.readModelColumn !== false)
  for (const k of R.columnOrder ?? []) if (!fieldKeys.has(k)) err(`readModel.columnOrder names unknown field "${k}".`)
  const title = R.title === undefined ? { firstLine: true } : strip({
    fields: R.title.fields, firstLine: R.title.firstLine === true ? true : undefined, fallback: R.title.fallback,
    searchFallback: R.title.searchFallbackText ? { text: R.title.searchFallbackText } : R.title.searchFallback, join: R.title.join, untitledLabel: R.title.untitledLabel })
  const lo = R.listOrder ?? {}
  const listOrder = strip({ priorityDesc: lo.priorityDesc?.length ? lo.priorityDesc : undefined, defaultSort: lo.defaultSort ? { field: lo.defaultSort, direction: lo.defaultSortDirection } : undefined, fallbackField: lo.fallbackField })
  const gs = R.globalSearch
  const readModel = strip({
    kind,
    fields: [{ key: 'id', list: true }, ...ordered.map(readColumn), { key: 'pinned', list: true, filter: true }, { key: 'archived', list: true, filter: true },
      { key: 'createdAt', list: true, sort: true, dateKind: 'utc-instant' }, { key: 'updatedAt', list: true, sort: true, dateKind: 'utc-instant' }],
    joins: fields.filter((f) => f.join).map((f) => f.key),
    indexOverrides: (R.indexes ?? []).map((i) => (i.join ? { join: i.join, columns: i.columns } : { columns: i.columns })),
    listRow: { relatedPreviewRows: R.relatedPreviewRows ?? [] },
    alias: R.alias,
    title: Object.keys(title).length ? title : undefined,
    listOrder: Object.keys(listOrder).length ? listOrder : undefined,
    equalityFilters: R.equalityFilters?.length ? R.equalityFilters : undefined,
    globalSearch: gs ? strip({ meta: gs.metaField ? (gs.metaOrPath ? { field: gs.metaField, orPath: true } : { field: gs.metaField }) : undefined, relatedFields: gs.relatedFields, matchedWhenReferenced: gs.matchedWhenReferenced?.length ? gs.matchedWhenReferenced : undefined }) : undefined,
  })

  const filterValueOf = (p) => {
    if (p.viewOptions) return { enum: p.viewOptions }
    if (p.type === 'boolean') return 'boolean'
    if (p.type === 'enum' && p.options.join() === 'all,yes') return 'yesAll'
    if (p.type === 'enum' && p.options.join() === 'all,yes,no') return 'yesNoAll'
    if (p.type === 'enum') return { enum: p.options }
    return null
  }
  const viewFilters = new Set(raw.poutineView?.filters ?? [])
  const poutineView = raw.poutineView ? { filters: raw.poutineView.filters, sorts: raw.poutineView.sorts, columns: raw.poutineView.columns, contextFilters: raw.poutineView.contextFilters ?? [],
    filterValues: Object.fromEntries((R.filters ?? []).filter((p) => viewFilters.has(p.key)).flatMap((p) => { const value = filterValueOf(p); return value ? [[p.key, value]] : [] })) } : undefined

  // merge policy (replaces rules/merge.yaml `kinds.<kind>` + typeDefaults + allKinds)
  const mergeFields = {}
  for (const f of schema.fields) { const s = mergeTypeDefaults[f.type]; if (s !== 'fields') mergeFields[f.key] = s }
  Object.assign(mergeFields, mergeAllKinds)
  const rows = {}
  for (const f of fields) {
    if (f.merge === undefined) continue
    if (typeof f.merge === 'string') mergeFields[f.key] = f.merge
    else {
      if (!f.merge.rowKey && !f.merge.keys) err(`field "${f.key}" has a merge object with neither rowKey nor keys.`)
      if (f.merge.rowKey) rows[f.key] = rowMergePolicy(f.merge)
      for (const [k, v] of Object.entries(f.merge.keys ?? {})) mergeFields[`${f.key}.${k}`] = v
    }
  }
  for (const f of fields) if (!lenient && mergeTypeDefaults[fieldSchemaType(f)] === 'rows' && !rows[f.key]) err(`field "${f.key}" merges row by row and needs merge = { rowKey = ..., fields = {...} }.`)
  const defaults = {}
  for (const f of schema.fields) if (mergeFields[f.key] === 'scalar' && ['string', 'number', 'boolean'].includes(typeof f.default)) defaults[f.key] = f.default
  const merge = {
    bodyField: schema.markdownDocument && schema.bodyField ? schema.bodyField : null,
    fields: sortKeys(mergeFields), defaults: sortKeys(defaults),
    clockGroups: Object.entries(raw.merge?.clockGroups ?? {}).map(([name, g]) => ({ name, clock: g.clock, members: g.members })),
    rows: sortKeys(rows),
  }

  const label = raw.labelPlural.toLowerCase()
  return {
    kind, Kind: pascal(kind), pluralId, labelSingular: raw.labelSingular, labelPlural: raw.labelPlural, lucideIcon: raw.lucideIcon, objectIcon: raw.objectIcon ?? raw.lucideIcon,
    sfSymbol: raw.sfSymbol, listSfSymbol, storage, ext: schema.fileExtension, 
    emptyLabels: { emptyLabel: `No ${label}`, filteredEmptyLabel: `No ${label} match` },
    listFilterDefaults: listFilterDefaults(raw),
    /** Authorship and every key with no other output, for the runs that read them (toml-keys.md). */
    fieldPolicy: Object.fromEntries([...baseFieldKeys.map((key) => [key, { writer: 'machine', aiWritable: false, aiVisible: true }]),
      ...fields.map((f) => {
        const writer = f.writer ?? 'user'
        return [f.key, strip({ ...pick(f, FIELD_POLICY_KEYS), writer, aiWritable: f.aiWritable ?? writer === 'user', aiVisible: f.aiVisible ?? f.panelHidden !== true })]
      })]),
    kindPolicy: strip({ ...pick(raw, KIND_POLICY_KEYS.filter((key) => key !== 'id')), idShape: raw.id?.shape ?? derivedIdShape(kind, raw.idStrategy ?? 'random') }),
    schema, storageConfig, navigation, actions, panel, preview, list: Object.keys(list).length ? list : null, readModel, poutineView: poutineView ?? null, merge,
  }
}

// ─── Hooks ───────────────────────────────────────────────────────────────────
/** A capability's presence in the TOML makes its hooks required. */
const CAPABILITIES = {
  merge: { has: (d) => (d.actions?.contextMenu ?? []).includes('merge'), hooks: ['mergeObjects'] },
  clone: { has: (d) => (d.actions?.actionBar ?? []).includes('clone'), hooks: ['cloneDraft'] },
  calendar: { has: (d) => Boolean(d.schema?.calendar), hooks: ['calendarEntry', 'calendarRowsById', 'calendarOrder'] },
}
/** Hooks with a generic default: a kind overrides one only by listing it in `[code] hooks`. */
const OVERRIDES = new Set(['isValid', 'prepareSave', 'writeTarget', 'requestExtras', 'afterPersist', 'saveErrorEntry', 'blankRecord', 'saveRoute', 'companionWrites', 'refuseWrite', 'planDelete', 'createObject', 'removeObject', 'save', 'saveById', 'saveWith', 'extras', 'rowDockItem', 'listDockItems', 'editorState', 'panelArg', 'calendarRowFilters', 'calendarFilterExtra', 'naturalSearch', 'relatedFilterControls', 'dockRowDrag', 'searchPreviewDockItem', 'recordChooser', 'openNamedDraft', 'unsavedAutosaveReady', 'heldBackOnSaveAll', 'relatedDockItem'])
/** One registry file each. E16 adds readModel; E15's record layer has its own writer. */
const LAYERS = ['app', 'ui']
const HOOK_HEADER = '// Generated by scripts/generate-kinds.mjs from kinds/*.kind.toml. Do not edit.\n'

const codeOf = (kind) => kind.kindPolicy?.code ?? {}
/** The hooks the TOML says a kind has: the ones its capabilities require, then its `[code] hooks`. */
function declaredHooks(kind) {
  const required = Object.values(CAPABILITIES).filter((c) => c.has(kind)).flatMap((c) => c.hooks)
  return [...required, ...(codeOf(kind).hooks ?? [])].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/** Errors for a kind's `[code]` table: an unknown hook name, hooks with no module, a module without `satisfies`. */
function hookProblems(kinds, repoDir) {
  const problems = []
  for (const kind of Object.values(kinds)) {
    const code = codeOf(kind)
    const where = `${kind.kind}`
    for (const hook of code.hooks ?? []) if (!OVERRIDES.has(hook)) problems.push(`${where}: [code] hooks names "${hook}", which is not an override hook (allowed: ${[...OVERRIDES].join(', ')}).`)
    if ((code.hooks ?? []).length && !code.app) problems.push(`${where}: [code] hooks is not empty but [code] app names no module.`)
    if (code.record) {
      const file = path.join(repoDir, code.record)
      if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes('satisfies RecordHooks')) problems.push(`${where}: ${code.record} must end with satisfies RecordHooks.`)
    }
    if (code.readModel) {
      const file = path.join(repoDir, code.readModel)
      if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(`satisfies ListSqlExtension<'${kind.kind}'>`)) problems.push(`${where}: ${code.readModel} must declare satisfies ListSqlExtension<'${kind.kind}'>.`)
    }
    if (code.panel && !fs.existsSync(path.join(repoDir, code.panel))) problems.push(`${where}: [code] panel names ${code.panel}, which does not exist.`)
    if (code.indexExtras) {
      const file = path.join(repoDir, code.indexExtras)
      if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes('satisfies IndexExtras')) problems.push(`${where}: ${code.indexExtras} must declare ${kind.kind}IndexExtras satisfies IndexExtras.`)
    }
    for (const layer of LAYERS) {
      if (!code[layer]) continue
      const file = path.join(repoDir, code[layer])
      if (!fs.existsSync(file)) continue // tsc reports the missing module
      if (!fs.readFileSync(file, 'utf8').includes(`satisfies LayerHooks<'${layer}', '${kind.kind}'>`)) problems.push(`${where}: ${code[layer]} must end with satisfies LayerHooks<'${layer}', '${kind.kind}'>.`)
    }
  }
  return problems
}

const hookIdent = (kind, layer) => `${kind}${layer[0].toUpperCase()}${layer.slice(1)}Hooks`
const contextName = (kind) => `${kind[0].toUpperCase()}${kind.slice(1)}HookContext`
const extrasName = (kind) => `${kind[0].toUpperCase()}${kind.slice(1)}Extras`
const hasExtras = (k) => (codeOf(k).hooks ?? []).includes('extras')
const hookImportPath = (module) => `./${path.relative('src/app/kindHooks', module).replace(/\\/gu, '/').replace(/\.ts$/u, '')}`

/** The registry and context files under src/app/kindHooks. A kind with no `[code]` module is `{}` and `object`. */
export function kindHookSources(kinds) {
  const list = Object.values(kinds).sort((a, b) => (a.kind < b.kind ? -1 : 1))
  const out = {}
  for (const layer of LAYERS) {
    const owners = list.filter((k) => codeOf(k)[layer])
    out[`${layer}Hooks.generated.ts`] = `${HOOK_HEADER}import type { HookRegistry } from './kindHooks'
${owners.map((k) => `import { ${hookIdent(k.kind, layer)} } from '${hookImportPath(codeOf(k)[layer])}'`).join('\n')}

export const ${layer}Hooks = {
${list.map((k) => `  ${k.kind}: ${codeOf(k)[layer] ? hookIdent(k.kind, layer) : '{}'},`).join('\n')}
} satisfies HookRegistry<'${layer}'>
`
  }
  const withApp = list.filter((k) => codeOf(k).app)
  out['kindContexts.generated.ts'] = `${HOOK_HEADER}${withApp.map((k) => `import type { ${contextName(k.kind)}${hasExtras(k) ? `, ${extrasName(k.kind)}` : ''} } from '${hookImportPath(codeOf(k).app)}'`).join('\n')}

/** What each kind's hook module asks of the composition root. A kind with no module asks nothing. */
export type KindContexts = {
${list.map((k) => `  ${k.kind}: ${codeOf(k).app ? contextName(k.kind) : 'object'}`).join('\n')}
}

/** What each kind's extras hook returns: its factory's non-save functions, spread onto its actions. A kind with none is object. */
export type KindExtras = {
${list.map((k) => `  ${k.kind}: ${hasExtras(k) ? extrasName(k.kind) : 'object'}`).join('\n')}
}
`
  return out
}

/**
 * src/services/readModel/kindListSql.generated.ts: each kind's `[code] readModel` module (its list SQL).
 * A kind with no module is `{}`. Services can't import src/app, so this registry sits beside the read model.
 */
export function kindListSqlSource(kinds) {
  const list = Object.values(kinds).sort((a, b) => (a.kind < b.kind ? -1 : 1))
  const owners = list.filter((k) => codeOf(k).readModel)
  const importPath = (module) => `./${path.relative('src/services/readModel', module).replace(/\\/gu, '/').replace(/\.ts$/u, '')}`
  return `${HOOK_HEADER}import type { ObjectKind } from '../../domain/types'
import type { ListSqlExtension } from './listSqlExtensionTypes'
${owners.map((k) => `import { ${k.kind}ListSql } from '${importPath(codeOf(k).readModel)}'`).join('\n')}

/** A kind's list SQL beyond what its read-model config says. A kind with no module has none. */
export const kindListSql = {
${list.map((k) => `  ${k.kind}: ${codeOf(k).readModel ? `${k.kind}ListSql` : '{}'},`).join('\n')}
} satisfies { [K in ObjectKind]: ListSqlExtension<K> }
`
}

/**
 * src/services/readModel/kindIndexExtras.generated.ts: each kind's `[code] indexExtras` module (side tables).
 * Apart from the list SQL modules on purpose: schema.ts reads this, and the list SQL reaches schema.ts.
 */
export function kindIndexExtrasSource(kinds) {
  const owners = Object.values(kinds).filter((k) => codeOf(k).indexExtras).sort((a, b) => (a.kind < b.kind ? -1 : 1))
  const importPath = (module) => `./${path.relative('src/services/readModel', module).replace(/\\/gu, '/').replace(/\.ts$/u, '')}`
  return `${HOOK_HEADER}import type { IndexExtras } from './kindIndexExtras'
${owners.map((k) => `import { ${k.kind}IndexExtras } from '${importPath(codeOf(k).indexExtras)}'`).join('\n')}

/** The kinds with side tables: created with the schema, written with a row, cleared with it. */
export const kindIndexExtras: Readonly<Record<string, IndexExtras>> = {
${owners.map((k) => `  ${k.kind}: ${k.kind}IndexExtras,`).join('\n')}
}
`
}

/** Import path of a panel file, relative to src/app/kindPanels.generated.ts, with no extension. */
function panelImportSpecifier(panel, repoDir) {
  let rel = path.relative(path.join(repoDir, 'src/app'), path.join(repoDir, panel)).replace(/\\/gu, '/')
  const ext = path.posix.extname(rel)
  if (ext) rel = rel.slice(0, -ext.length)
  return rel.startsWith('.') ? rel : `./${rel}`
}

/**
 * src/app/kindPanels.generated.ts: each kind's panel component, from `[code] panel` (its file, named like the
 * component). The lazy wrapper is the export of the same name in components/lazyObjectPanels or lazyPanels,
 * so chunking and preloading stay as they were. A basename in neither barrel is a local `lazy()` import, and
 * `lazy` is imported only then. A kind with no key gets the generic schema panel.
 * Nothing under kindHooks imports this, so no edge goes back to a hook module.
 */
export function kindPanelsSource(kinds, repoDir) {
  const list = Object.values(kinds).sort((a, b) => (a.kind < b.kind ? -1 : 1))
  const loaders = ['lazyObjectPanels', 'lazyPanels']
  const barrel = Object.fromEntries(loaders.map((m) => [m, fs.readFileSync(path.join(repoDir, 'src/components', `${m}.ts`), 'utf8')]))
  const loaderOf = (name) => loaders.find((m) => new RegExp(`export const ${name} =`, 'u').test(barrel[m]))
  const nameOf = (k) => path.basename(codeOf(k).panel, path.extname(codeOf(k).panel))
  const owners = list.filter((k) => codeOf(k).panel)
  const local = owners.filter((k) => !loaderOf(nameOf(k)))
  const byLoader = (m) => owners.filter((k) => loaderOf(nameOf(k)) === m).map((k) => nameOf(k))
  const generic = list.filter((k) => !codeOf(k).panel)
  const lines = [`import ${local.length ? '{ lazy, type ComponentType }' : 'type { ComponentType }'} from 'react'`, '', `import type { ObjectKind } from '../domain/types'`]
  const imports = loaders.map((m) => [m, byLoader(m).concat(m === 'lazyObjectPanels' && generic.length ? ['lazyGenericSchemaObjectPanel'] : [])]).filter(([, names]) => names.length)
  for (const [m, names] of imports) lines.push(`import { ${names.join(', ')} } from '../components/${m}'`)
  lines.push(`import type { WorkspacePanel } from './types'`, '')
  const bindings = local.map((k) => {
    const name = nameOf(k)
    return `const ${name} = lazy(() => import('${panelImportSpecifier(codeOf(k).panel, repoDir)}').then((module) => ({ default: module.${name} })))`
  })
  const prelude = bindings.length ? `${bindings.join('\n')}\n\n` : '\n'
  return `${HOOK_HEADER}${lines.join('\n')}
${prelude}/** Each kind's panel: a lazy chunk. A kind with no \`[code] panel\` gets the generic schema panel. */
export const kindPanels = {
${list.map((k) => `  ${k.kind}: ${codeOf(k).panel ? nameOf(k) : `lazyGenericSchemaObjectPanel('${k.kind}')`},`).join('\n')}
} as const satisfies { [K in ObjectKind]: ComponentType<{ panel: Extract<WorkspacePanel, { type: K }> }> }

export function objectKindPanelComponent<K extends ObjectKind>(kind: K): ComponentType<{ panel: Extract<WorkspacePanel, { type: K }> }> {
  return kindPanels[kind] as ComponentType<{ panel: Extract<WorkspacePanel, { type: K }> }>
}
`
}

/** src/domain/recordHooks.generated.ts: a kind's `[code] record` module, in the domain so the merge and index bundles reach it. A total map. */
export function recordHooksSource(kinds) {
  const list = Object.values(kinds).sort((a, b) => (a.kind < b.kind ? -1 : 1))
  const owners = list.filter((k) => codeOf(k).record)
  const importPath = (module) => `./${path.relative('src/domain', module).replace(/\\/gu, '/').replace(/\.ts$/u, '')}`
  return `${HOOK_HEADER}import type { ObjectKind } from './types'
import type { RecordHooks } from './recordHooks'
${owners.map((k) => `import { ${k.kind}RecordHooks } from '${importPath(codeOf(k).record)}'`).join('\n')}

/** A kind's normalize, beyond its schema fields. No entry: nothing beyond the schema. */
export const recordHooks: Record<ObjectKind, RecordHooks> = {
${list.map((k) => `  ${k.kind}: ${codeOf(k).record ? `${k.kind}RecordHooks` : '{}'},`).join('\n')}
}
`
}

// ─── Main ────────────────────────────────────────────────────────────────────
// Today's kind order. It decides list and tool-enum order. A kind not listed goes after these, by name.
const kindOrder = ['person', 'project', 'task', 'note', 'transcript', 'paper', 'source', 'routine', 'report', 'card', 'study', 'team', 'learnday', 'learnpack']
export const byKindOrder = (a, b) => {
  const [x, y] = [kindOrder.indexOf(a), kindOrder.indexOf(b)]
  if (x >= 0 && y >= 0) return x - y
  if (x >= 0) return -1
  if (y >= 0) return 1
  return a < b ? -1 : 1
}

/** The parsed kind files, `{ [kind]: parsedToml }` in `byKindOrder` order. */
export function readRawKinds(dir) {
  const raws = {}
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.kind.toml')).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) {
    const raw = parseToml(fs.readFileSync(path.join(dir, file), 'utf8'))
    raws[raw.kind] = raw
  }
  return Object.fromEntries(Object.keys(raws).sort(byKindOrder).map((k) => [k, raws[k]]))
}

/** The parsed record files, `{ [record]: parsedToml }`. */
export function readRawRecords(dir) {
  const raws = {}
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.record.toml')).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) {
    const raw = parseToml(fs.readFileSync(path.join(dir, file), 'utf8'))
    raws[raw.record] = raw
  }
  return raws
}

export function generate(dir, { lenient = false } = {}) {
  const errors = []
  const kindFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.kind.toml')).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  const kinds = {}
  for (const file of kindFiles) {
    let raw
    try { raw = parseToml(fs.readFileSync(path.join(dir, file), 'utf8')) } catch (e) { errors.push(`${file}: not valid TOML: ${e.message}`); continue }
    const local = []
    checkTable(SPEC, raw, '', local)
    errors.push(...local.map((m) => `${file}: ${m}`))
    if (local.length) continue
    const mine = []
    const built = buildKind(raw, file, mine, lenient)
    errors.push(...mine)
    if (built) kinds[built.kind] = built
  }
  const records = {}
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.record.toml')).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) {
    let raw
    try { raw = parseToml(fs.readFileSync(path.join(dir, file), 'utf8')) } catch (e) { errors.push(`${file}: not valid TOML: ${e.message}`); continue }
    const local = []
    checkTable(RECORD_SPEC, raw, '', local)
    for (const key of ['record', 'labelSingular', 'labelPlural', 'lucideIcon', 'sfSymbol', 'directory', 'idPrefix', 'extensions', 'panelIdKey']) if (raw[key] === undefined) local.push(`${key} is required.`)
    if (raw.record && file !== `${raw.record}.record.toml`) local.push(`file name must be ${raw.record}.record.toml.`)
    errors.push(...local.map((m) => `${file}: ${m}`))
    const { row: _row, ...described } = raw
    if (!local.length) records[raw.record] = strip({ ...described, navigation: recordNavigation(raw), actions: raw.actions && { contextMenu: raw.actions.contextMenu ?? [] }, readModel: recordReadModel(raw), conflictLabels: raw.conflictLabels })
  }
  errors.push(...hookProblems(kinds, repoRoot))
  if (errors.length) return { errors }
  const swift = swiftSlice(kinds)
  const orderedKinds = Object.fromEntries(Object.keys(kinds).sort(byKindOrder).map((k) => [k, kinds[k]]))
  return { errors, json: { version: 1, mergeFallback: { bodyField: null, fields: sortKeys(mergeAllKinds), defaults: {}, clockGroups: [], rows: {} }, mergeFiles: {}, kinds: orderedKinds, records, swift } }
}

/** A record's navigation with the generator's defaults filled in (the same ones a kind gets). */
function recordNavigation(raw) {
  const n = raw.navigation ?? {}
  const sidebarOrder = n.sidebarOrder ?? 79
  const commandOrder = n.commandOrder ?? sidebarOrder
  const pluralId = `${raw.record}s`
  return {
    display: { label: raw.labelPlural, icon: raw.lucideIcon, listSymbol: n.listSfSymbol ?? raw.sfSymbol, newIcon: 'plus' },
    navigation: { showInSidebar: n.showInSidebar === true, sidebarOrder, listAction: `navigate.${pluralId}`, newAction: `new.${raw.record}`, advancedOnly: n.advancedOnly === true, commandOrder, newCommandOrder: n.newCommandOrder ?? commandOrder },
  }
}

/** A record's read model, shaped like readModelKindConfig's (same key order: the parity test compares JSON text). */
function recordReadModel(raw) {
  const R = raw.readModel
  if (!R) return undefined
  return strip({
    kind: raw.record,
    fields: R.columns,
    joins: [],
    indexOverrides: (R.indexes ?? []).map((i) => ({ columns: i.columns })),
    listRow: { relatedPreviewRows: R.relatedPreviewRows ?? [] },
    alias: R.alias,
    title: R.title && strip({ fields: R.title.fields }),
    searchColumns: R.searchColumns,
    globalSearch: R.globalSearch && { meta: { field: R.globalSearch.metaField } },
  })
}

export function literalType(value, pad = '') {
  const inner = `${pad}  `
  // Arrays are `readonly (A | B)[]`, not tuples: JSON's inferred arrays can't be cast to a tuple (TS2352, "Target requires 3 element(s)").
  if (Array.isArray(value)) return value.length ? `readonly (${[...new Set(value.map((v) => literalType(v, inner)))].join(' | ')})[]` : 'readonly never[]'
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    return keys.length ? `{\n${keys.map((k) => `${inner}readonly ${JSON.stringify(k)}: ${literalType(value[k], inner)}`).join('\n')}\n${pad}}` : '{}'
  }
  return JSON.stringify(value)
}

/** Swift's kind facts: folders, id prefixes, extensions, as one JSON document the PoutineRegistry package decodes (R5). */
export function kindRegistrySwiftSource(json) {
  const swiftDocument = JSON.stringify({ order: Object.keys(json.kinds), kinds: json.swift, extraFolders: Object.values(json.records).map((record) => record.directory) })
  return `// Generated by scripts/generate-kinds.mjs from kinds/*.kind.toml. Do not edit: run npm run config:generate.\n\nextension KindRegistry {\n  static let generatedJSON = #\"\"\"\n${swiftDocument}\n\"\"\"#\n}\n`
}

/** The kinds' two types files: types only, so a kind name is in code once (kindTypes.generated.ts, kindReadModelTypes.generated.ts). */
export function kindTypesSource(kinds, rawKinds, rawRecords = {}) {
  const rendered = renderKindTypes(rawKinds, rawRecords)
  return { domain: `${rendered.domain}\n${kindLiteralTypes(kinds)}`, readModel: rendered.readModel }
}

function kindLiteralTypes(kinds) {
  const names = Object.keys(kinds).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  const union = (list) => (list.length ? list.map((k) => `'${k}'`).join(' | ') : 'never')
  const group = (name) => Object.fromEntries(Object.values(kinds).filter((entry) => entry[name]).map((entry) => [entry.kind, entry[name]]))
  return `export type PoutineViewKind = ${union(names.filter((k) => kinds[k].poutineView))}
/** Which kinds have each capability the TOML can declare. */
export type KindCapability = {
${Object.entries(CAPABILITIES).map(([name, c]) => `  ${name}: ${union(names.filter((k) => c.has(kinds[k])))}`).join('\n')}
}
/** The hooks each kind's code must supply: its capabilities' and its \`[code] hooks\`. */
export type KindDeclaredHooks = {
${names.map((k) => `  ${k}: ${union(declaredHooks(kinds[k]))}`).join('\n')}
}
export type ObjectListKindConfigs = ${literalType(group('list'))}
export type PoutineViewConfigs = ${literalType(group('poutineView'))}
export type ObjectListSection = ${Object.values(kinds).map((entry) => JSON.stringify(entry.pluralId)).join(' | ')}
`
}

/** A kind's panel fields beyond its id. No kind has one now. */
const PANEL_EXTRA_FIELDS = {}

/** src/platform/objectPanelShapes.generated.ts: each kind's open tab and list section as the saved tab layout check (ipcChannels.ts) reads them. */
export function objectPanelShapesSource(kinds) {
  const list = Object.values(kinds).sort((a, b) => (a.kind < b.kind ? -1 : 1))
  const shape = (d) => {
    const extras = Object.entries(PANEL_EXTRA_FIELDS[d.kind] ?? {}).map(([key, validator]) => `\n    ${key}: ${validator},`).join('')
    return `  v.shape<Extract<Panel, { type: '${d.kind}' }>>()({\n    id: v.string,\n    vaultId: v.string,\n    type: v.oneOf('${d.kind}'),\n    ${d.kind}Id: v.string,${extras}\n  }),`
  }
  return `${HOOK_HEADER}import { v } from './ipcContract'
import type { SaveWindowTabLayoutRequest } from './windowSessionTypes'

type Panel = SaveWindowTabLayoutRequest['layout']['workspacePanels'][number]

/** Each kind's open tab, as the layout save checks it. */
export const objectPanelShapes = [
${list.map(shape).join('\n')}
] as const

/** Each kind's list section. */
export const kindListSections = {
${list.map((d) => `  ${d.pluralId}: true,`).join('\n')}
} as const
`
}

/** The part Swift reads (VaultObjectDirectories, CaptureRecordSchemas): directory, format, id prefix, extension, display field, label. */
function swiftSlice(kinds) {
  return Object.fromEntries(Object.values(kinds).map((k) => [k.kind, strip({ d: k.schema.vaultDirectory, p: k.storageConfig.idPrefix, e: k.schema.fileExtension, t: k.schema.displayField, l: k.labelSingular, a: k.schema.assetDirectory })]))
}

/**
 * shared/contracts/sandbox-agent-tools.json (N5): the template with its `$kinds:`, `$labels:` and `$sorts:` tokens
 * replaced by the kind files' sandbox policy, label and sort registries. TypeScript and the Python sidecar read the result.
 */
export function sandboxToolsSource(kinds, templateText) {
  const entries = Object.values(kinds)
  const sandbox = (entry) => entry.kindPolicy?.sandbox ?? {}
  const sets = {
    all: entries,
    sandboxWritable: entries.filter((entry) => sandbox(entry).writable === true),
    sandboxDeletable: entries.filter((entry) => sandbox(entry).writable === true || sandbox(entry).deletable === true),
  }
  const names = (set) => sets[set].map((entry) => entry.kind)
  const registrySorts = [...new Set(entries.flatMap((entry) => entry.poutineView?.sorts ?? []))]
  const replaceLabels = (text) => text.replace(/\$labels:(\w+)/gu, (_, set) => sets[set].map((entry) => entry.labelPlural.toLowerCase()).join(', '))
  const walk = (value) => {
    if (typeof value === 'string') {
      const kindsToken = /^\$kinds:(\w+)$/u.exec(value)
      if (kindsToken) return names(kindsToken[1])
      return value === '$sorts:registry' ? registrySorts : replaceLabels(value)
    }
    if (Array.isArray(value)) return value.map(walk)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]))
    return value
  }
  const template = JSON.parse(templateText)
  const result = walk(template)
  result.$comment = `GENERATED from shared/contracts/sandbox-agent-tools.template.json by scripts/generate-kinds.mjs (npm run config:generate); edit the template. ${template.$comment}`
  return `${JSON.stringify(result, null, 2)}\n`
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
  const dir = path.resolve(arg('--dir', path.join(repoRoot, 'kinds')))
  const custom = args.includes('--dir')
  const out = path.resolve(arg('--out', path.join(dir, 'kinds.generated.json')))
  const typesOut = path.join(repoRoot, 'src/domain/kindTypes.generated.ts')
  const readModelTypesOut = path.join(repoRoot, 'src/services/readModel/kindReadModelTypes.generated.ts')
  const { errors, json } = generate(dir, { lenient: args.includes('--lenient') })
  if (errors.length) {
    console.error(`kinds: ${errors.length} error(s), nothing written:\n- ${errors.join('\n- ')}`)
    process.exit(1)
  }
  const outputs = []
  if (args.includes('--out') || !custom) outputs.push([out, `${JSON.stringify(json, null, 1)}\n`])
  if (!custom) {
    const typeTexts = kindTypesSource(json.kinds, readRawKinds(dir), readRawRecords(dir))
    outputs.push([typesOut, typeTexts.domain], [readModelTypesOut, typeTexts.readModel])
    outputs.push([path.join(repoRoot, 'swift/PoutineRegistry/Sources/PoutineRegistry/KindRegistry.generated.swift'), kindRegistrySwiftSource(json)])
    outputs.push([path.join(repoRoot, 'shared/contracts/sandbox-agent-tools.json'), sandboxToolsSource(json.kinds, fs.readFileSync(path.join(repoRoot, 'shared/contracts/sandbox-agent-tools.template.json'), 'utf8'))])
    outputs.push([path.join(repoRoot, 'src/platform/objectPanelShapes.generated.ts'), objectPanelShapesSource(json.kinds)])
    outputs.push([path.join(repoRoot, 'src/domain/recordHooks.generated.ts'), recordHooksSource(json.kinds)])
    outputs.push([path.join(repoRoot, 'src/services/readModel/kindListSql.generated.ts'), kindListSqlSource(json.kinds)])
    outputs.push([path.join(repoRoot, 'src/services/readModel/kindIndexExtras.generated.ts'), kindIndexExtrasSource(json.kinds)])
    outputs.push([path.join(repoRoot, 'src/app/kindPanels.generated.ts'), kindPanelsSource(json.kinds, repoRoot)])
    for (const [name, text] of Object.entries(kindHookSources(json.kinds))) outputs.push([path.join(repoRoot, 'src/app/kindHooks', name), text])
  }
  writeOrCheckGenerated(repoRoot, outputs, { check: args.includes('--check'), command: 'config:generate', source: 'kinds/*.kind.toml' })
  if (!args.includes('--check') && !custom) console.log(`kinds ${Object.keys(json.kinds).length}; declared ${Object.values(json.kinds).flatMap(declaredHooks).length}`)
}
