import { objectBaseFieldKeys, objectSchemas, type ObjectFieldSchema, type ObjectFieldType, type ObjectSchema } from '../../domain/objectSchemas'
import { defaultObjectListFilters, objectListReadModelSortFields } from '../../domain/objectListConfig'
import type { ObjectKind } from '../../domain/types'
import { readModelConfigForKind, readModelKindConfigs } from './config'
import { fileLinksSchemaSql } from './fileLinks'
import { objectRefsSchemaSql } from './objectRefs'
import { sqlIdentifier, type SqlConnection } from './sqlConnection'
import { vaultIdColumn } from './vaultScope'
import { personFuzzyFtsTable } from './personIndex'
import { kindIndexExtras } from './kindIndexExtras.generated'
import { searchWordsSchemaSql, searchWordsTable } from './searchWords'
import type { DerivedColumn, DerivedFtsTable, DerivedIndex, DerivedJoinTable, DerivedKindSchema, ReadModelListKind, ReadModelSource, SqliteFieldConfig, SqliteReadModelKindConfig } from './types'
import { scalarText } from '../../domain/scalarText'
import { bodyTextLength, markdownBodyExcerpt, markdownBodyTitle } from '../../domain/references'
import { embeddingSourceHash, embeddingSourceHashColumn, embeddingSourceText } from './embeddingSource'
import { trimLeadingAny, trimTrailingAny } from '../../domain/trailingTrim'

const chatMetadataFields = new Map<string, ReadModelSourceField>([
  ['id', { key: 'id', type: 'id', required: true }],
  ['name', { key: 'name', type: 'string', required: true }],
  ['updatedAt', { key: 'updatedAt', type: 'datetime', required: true }],
  ['pinned', { key: 'pinned', type: 'boolean', required: true, default: false }],
  ['archived', { key: 'archived', type: 'boolean', required: true, default: false }],
  ['projectId', { key: 'projectId', type: 'id', default: '', references: 'project' }],
  ['messageText', { key: 'messageText', type: 'text', required: true, default: '' }],
  ['messageCount', { key: 'messageCount', type: 'number', required: true, default: 0 }],
  ['startedOnDeviceId', { key: 'startedOnDeviceId', type: 'string', default: '' }],
  ['startedOnDeviceName', { key: 'startedOnDeviceName', type: 'string', default: '' }],
  ['source_hash', { key: 'source_hash', type: 'string', required: true, default: '' }],
])

type ReadModelSourceField = Pick<ObjectFieldSchema, 'key' | 'type' | 'required' | 'default' | 'references'>

export function ownerTableName(kind: ReadModelListKind) {
  if (kind === 'chat') return 'chats'
  return kind
}

export function readModelSourceForKind(kind: ReadModelListKind): ReadModelSource {
  return kind === 'chat' ? 'chat-metadata' : 'vault-object'
}

export function deriveReadModelSchemaSql() {
  return [
    ...readModelKindConfigs.flatMap((config) => {
      const schema = deriveKindSchema(config.kind)
      return [
        createTableSql(schema),
        ...schema.joins.map(createJoinTableSql),
        ...(schema.fts ? [createFtsTableSql(schema.fts)] : []),
        ...schema.indexes.map(createIndexSql),
      ]
    }),
    ...objectRefsSchemaSql(),
    ...fileLinksSchemaSql(),
    ...Object.values(kindIndexExtras).flatMap((extras) => extras.schemaSql()),
    ...searchWordsSchemaSql(),
  ]
}

/** Every kind's FTS5 table (`deriveKindSchema(kind).fts`): external-content over its owner table, or standalone. */
export function readModelFtsTables(): DerivedFtsTable[] {
  return readModelKindConfigs.flatMap((config) => deriveKindSchema(config.kind).fts ?? [])
}

/** Every FTS5 table of the read model: the kinds' tables, the word index and the person fuzzy index. */
export function readModelAllFtsTableNames(): string[] {
  return [...readModelFtsTables().map((fts) => fts.tableName), searchWordsTable, personFuzzyFtsTable]
}

/**
 * Merges each FTS5 table's segment b-trees into one (FTS5 `optimize`) after a full rebuild
 * wrote the index row by row, so the first searches read one segment per table instead of
 * dozens (S21).
 */
export function optimizeReadModelFtsTables(conn: SqlConnection) {
  for (const table of readModelAllFtsTableNames()) conn.exec(`INSERT INTO ${sqlIdentifier(table)}(${sqlIdentifier(table)}) VALUES('optimize')`)
}

/** The stored fold of an owner row's display title (`foldNameForComparison`, computed at index time): exact-title lookups compare it, never a SQL function. */
export const titleFoldColumn = 'title_fold'

/**
 * The owner row's stable integer key (an `INTEGER PRIMARY KEY`, so VACUUM keeps it): the
 * kind's FTS row has this rowid, so FTS deletes and lookups are rowid point operations, never
 * a scan of the FTS table (an FTS5 UNINDEXED `id` column cannot be indexed). The owner's
 * natural key stays `UNIQUE (vault_id, id)`; upserts keep the rowid (`ON CONFLICT DO UPDATE`).
 */
export const ownerRowidColumn = 'index_rowid'

/**
 * A list sort whose order is computed from the row (a person's full name): the indexer stores
 * the value in its own column when it writes the row, as it does `title_fold`, so the list
 * orders by a column with an index instead of an expression that sorts in a temp B-tree.
 * `value` is exactly what the SQL expression it replaces computed (`lower` folds ASCII only,
 * `trim` drops spaces only), so the order is unchanged.
 */
export type StoredSortKey = { field?: string; column: string; value: (row: Readonly<Record<string, unknown>>) => string }

/**
 * A kind's body field held in its owner columns (a note's `body`, a transcript's `transcript`):
 * the list SQL never projects it, and its rows carry the stored excerpt instead (PF2).
 */
export function readModelListBodyField(kind: ReadModelListKind): string | undefined {
  if (readModelSourceForKind(kind) !== 'vault-object') return undefined
  const bodyField = (objectSchemas[kind as ObjectKind] as ObjectSchema | undefined)?.bodyField
  if (!bodyField) return undefined
  const field = readModelConfigForKind(kind)?.fields.find((item) => item.key === bodyField)
  return field && field.storage !== 'excluded' && field.storage !== 'fts-only' ? bodyField : undefined
}

/** The columns an object's embedded text is read from: its FTS columns, or a chat's name and messages. */
export function readModelEmbeddingSourceColumns(kind: ReadModelListKind): readonly string[] {
  if (kind === 'chat') return ['name', 'messageText']
  return readModelFtsColumnNames(kind)
}

/** The stored `title` column of a kind titled by its markdown body (a note: PF1). */
export const storedTitleColumn = 'title'
/** The stored `excerpt` column of a kind with a list body field: the start of the body its list and search rows carry instead of it (PF2). */
export const storedExcerptColumn = 'excerpt'
/** The stored `body_length` column of a kind with a list body field: the body's length (0 when blank), which its rows carry as `bodyLength` (a transcript's duration label reads it: PF2). */
export const storedBodyLengthColumn = 'body_length'
/**
 * The body field a kind's title is derived from when the kind is titled by its markdown body
 * (its title chain is that one field: a note). The indexer stores the derived title in
 * `storedTitleColumn`, and every title expression, search projection and title sort reads it.
 */
export function readModelStoredTitleSource(kind: ReadModelListKind): string | undefined {
  const bodyField = readModelListBodyField(kind)
  const title = readModelConfigForKind(kind)?.title
  const fields = title?.fields ?? [(objectSchemas[kind as ObjectKind] as ObjectSchema | undefined)?.displayField]
  return bodyField && title?.join === undefined && fields.length === 1 && fields[0] === bodyField ? bodyField : undefined
}


const sqliteText = (value: unknown) => scalarText(value)
/** SQLite's `lower()` without ICU: ASCII letters only. */
const sqliteLower = (text: string) => text.replace(/[A-Z]+/gu, (letters) => letters.toLowerCase())
/** SQLite's one-argument `trim()`: spaces only. */
const sqliteTrim = (text: string) => trimLeadingAny(trimTrailingAny(text, ' '), ' ')

/**
 * The stored sort keys, derived from the kind's config and schema (KIND-2):
 * - a title that joins several fields (`title.join`: a person's first and last name) is the
 *   `name` sort, lower(trim(<fields joined>)), as `name_sort`;
 * - a recorded object's day (`referenceLabelDateField`: transcripts, papers) is the `date`
 *   sort and the date range filters, coalesce(nullif(<date>, ''), substr(createdAt, 1, 10)), as
 *   `date_sort`.
 */
function deriveStoredSortKeys(kind: ReadModelListKind): StoredSortKey[] {
  const config = readModelConfigForKind(kind)
  const keys: StoredSortKey[] = []
  const title = config?.title
  const titleFields = title?.fields ?? []
  const storedColumn = (name: string) => (config?.fields ?? []).some((field) => field.key === name && field.storage !== 'excluded' && field.storage !== 'fts-only')
  if (title?.join !== undefined && titleFields.length > 1 && !storedColumn('name')) {
    const join = title.join
    keys.push({ field: 'name', column: 'name_sort', value: (row) => sqliteLower(sqliteTrim(titleFields.map((field) => sqliteText(row[field])).join(join))) })
  }
  const dateField = readModelSourceForKind(kind) === 'vault-object' ? (objectSchemas[kind as ObjectKind] as ObjectSchema | undefined)?.referenceLabelDateField : undefined
  if (dateField && !storedColumn('date_sort')) {
    keys.push({ field: 'date', column: 'date_sort', value: (row) => sqliteText(row[dateField]) || sqliteText(row.createdAt).slice(0, 10) })
  }
  // A body-titled kind's title (also its body-field sort: a note's Title sort) and a body field's excerpt.
  const titleSource = readModelStoredTitleSource(kind)
  if (titleSource) keys.push({ field: titleSource, column: storedTitleColumn, value: (row) => markdownBodyTitle(sqliteText(row[titleSource])) })
  const bodyField = readModelListBodyField(kind)
  if (bodyField) {
    keys.push({ column: storedExcerptColumn, value: (row) => markdownBodyExcerpt(sqliteText(row[bodyField])) })
    keys.push({ column: storedBodyLengthColumn, value: (row) => String(bodyTextLength(sqliteText(row[bodyField]))) })
  }
  // The sha256 of the text semantic search embeds (AI6/PF6): the embedding queue compares it in SQL.
  const embeddingColumns = readModelEmbeddingSourceColumns(kind)
  if (embeddingColumns.length) keys.push({ column: embeddingSourceHashColumn, value: (row) => embeddingSourceHash(embeddingSourceText(embeddingColumns, row)) })
  return keys
}

const storedSortKeys = new Map<ReadModelListKind, readonly StoredSortKey[]>()

/** The kind's stored sort keys (owner-table columns the indexer writes with each row). */
export function readModelStoredSortKeys(kind: ReadModelListKind): readonly StoredSortKey[] {
  let keys = storedSortKeys.get(kind)
  if (!keys) {
    keys = deriveStoredSortKeys(kind)
    storedSortKeys.set(kind, keys)
  }
  return keys
}

/** The stored column that orders `kind`'s list by `field`, when that sort is a stored sort key. */
export function readModelStoredSortColumn(kind: ReadModelListKind, field: string): string | undefined {
  return readModelStoredSortKeys(kind).find((key) => key.field !== undefined && key.field === field)?.column
}

/** Every column of `schema`'s owner table, in table order: the row key, the vault, the data columns, the folded title, the stored sort keys. */
export function ownerTableColumnNames(schema: DerivedKindSchema): string[] {
  return [ownerRowidColumn, vaultIdColumn, ...schema.columns.map((column) => column.name), titleFoldColumn, ...readModelStoredSortKeys(schema.kind).map((key) => key.column)]
}

/** Installs the read-model tables (FTS5 with the trigram and unicode61 tokenizers: every device index owner's SQLite has them). */
export function installReadModelSchema(conn: SqlConnection) {
  for (const statement of deriveReadModelSchemaSql()) conn.exec(statement)
}

export function deriveKindSchema(kind: ReadModelListKind): DerivedKindSchema {
  const config = readModelConfigForKind(kind)
  if (!config) throw new Error(`No read-model config for ${kind}.`)
  const source = readModelSourceForKind(kind)
  const objectSchema = source === 'vault-object' ? objectSchemas[kind as ObjectKind] : undefined
  if (source === 'vault-object' && !objectSchema) throw new Error(`No object schema for read-model kind ${kind}.`)

  const configuredFields = fieldsWithMetadataDefaults(config)
  const columns = [
    ...configuredFields
      .filter((field) => field.storage !== 'excluded' && field.storage !== 'fts-only')
      .map((field) => deriveColumn(sourceFieldForConfig(kind, field), field)),
  ]
  const idIndex = columns.findIndex((column) => column.name === 'id')
  if (idIndex === -1) throw new Error(`${kind} read-model config must include id.`)
  columns.splice(idIndex + 1, 0, { name: 'path', sqliteType: 'TEXT', notNull: true })

  const joins = (config.joins ?? []).map((sourceField) => deriveJoinTable(kind, sourceField))
  const fts = deriveFtsTable(kind, configuredFields)
  const indexes = deriveIndexes(kind, configuredFields, joins, config)

  return {
    kind,
    tableName: ownerTableName(kind),
    columns,
    joins,
    fts,
    indexes,
  }
}

export function readModelFieldsWithMetadataDefaults(kind: ReadModelListKind): SqliteFieldConfig[] {
  const config = readModelConfigForKind(kind)
  if (!config) throw new Error(`No read-model config for ${kind}.`)
  return fieldsWithMetadataDefaults(config)
}

export function readModelListColumnNames(kind: ReadModelListKind): string[] {
  const schema = deriveKindSchema(kind)
  const listFields = new Set(readModelFieldsWithMetadataDefaults(kind)
    .filter((field) => field.list && field.storage !== 'excluded' && field.storage !== 'fts-only')
    .map((field) => field.key))
  const bodyField = readModelListBodyField(kind)
  const stored = readModelStoredSortKeys(kind).map((key) => key.column).filter((column) => column === storedTitleColumn || column === storedExcerptColumn || column === storedBodyLengthColumn)
  return [...schema.columns
    .map((column) => column.name)
    .filter((name) => name !== bodyField && (name === 'path' || listFields.has(name))), ...stored]
}

export function readModelSortableColumnNames(kind: ReadModelListKind): Set<string> {
  return new Set(readModelFieldsWithMetadataDefaults(kind)
    .filter((field) => field.sort && field.storage !== 'excluded' && field.storage !== 'fts-only')
    .map((field) => field.key))
}

export function readModelFtsColumnNames(kind: ReadModelListKind): string[] {
  return readModelFieldsWithMetadataDefaults(kind)
    .filter((field) => field.fts || field.storage === 'fts-only')
    .map((field) => field.key)
}

const vaultIdColumnSql = `${sqlIdentifier(vaultIdColumn)} TEXT NOT NULL`

export function createTableSql(schema: DerivedKindSchema) {
  return `CREATE TABLE IF NOT EXISTS ${sqlIdentifier(schema.tableName)} (${[
    `${sqlIdentifier(ownerRowidColumn)} INTEGER PRIMARY KEY`,
    vaultIdColumnSql,
    ...schema.columns.map(columnSql),
    `${sqlIdentifier(titleFoldColumn)} TEXT NOT NULL DEFAULT ''`,
    ...readModelStoredSortKeys(schema.kind).map((key) => `${sqlIdentifier(key.column)} TEXT NOT NULL DEFAULT ''`),
    `UNIQUE (${sqlIdentifier(vaultIdColumn)}, "id")`,
  ].join(', ')});`
}

export function createJoinTableSql(join: DerivedJoinTable) {
  return `CREATE TABLE IF NOT EXISTS ${sqlIdentifier(join.tableName)} (${vaultIdColumnSql}, ${sqlIdentifier(join.ownerColumn)} TEXT NOT NULL, ${sqlIdentifier(join.targetColumn)} TEXT NOT NULL, PRIMARY KEY (${sqlIdentifier(vaultIdColumn)}, ${sqlIdentifier(join.ownerColumn)}, ${sqlIdentifier(join.targetColumn)}));`
}

/**
 * An FTS5 table whose rowid is the owner row's `index_rowid`: the vault and object id
 * (unindexed, for matches), then the searchable `fts.columns`. The `trigram remove_diacritics 1`
 * tokenizer answers a quoted `MATCH` of 3+ characters as a substring in any script, folding
 * case and diacritics ("ÉCOLE" holds "ecol"; SQ2 D1), never a LIKE. With `contentTable` it is
 * an external-content table over the owner table: the text is stored once, in the owner row
 * (`indexer.ts` keeps the index in step with the 'delete' command).
 */
export function createFtsTableSql(fts: DerivedFtsTable) {
  const options = [
    ...(fts.contentTable ? [`content=${sqlStringLiteral(fts.contentTable)}`, `content_rowid=${sqlStringLiteral(ownerRowidColumn)}`] : []),
    `tokenize=${sqlStringLiteral('trigram remove_diacritics 1')}`,
  ]
  return `CREATE VIRTUAL TABLE IF NOT EXISTS ${sqlIdentifier(fts.tableName)} USING fts5(${[`${sqlIdentifier(vaultIdColumn)} UNINDEXED`, '"id" UNINDEXED', ...fts.columns.map(sqlIdentifier), ...options].join(', ')});`
}

function sqlStringLiteral(value: string) {
  return `'${value.replaceAll("'", "''")}'`
}

export function createIndexSql(index: DerivedIndex) {
  const columns = index.columns.map((column, position) => `${sqlIdentifier(column)}${index.directions?.[position] === 'DESC' ? ' DESC' : ''}`)
  return `CREATE INDEX IF NOT EXISTS ${sqlIdentifier(index.name)} ON ${sqlIdentifier(index.tableName)} (${[sqlIdentifier(vaultIdColumn), ...columns].join(', ')});`
}

function fieldsWithMetadataDefaults(config: SqliteReadModelKindConfig) {
  if (readModelSourceForKind(config.kind) !== 'vault-object') return config.fields
  const configured = new Map(config.fields.map((field) => [field.key, field]))
  for (const key of objectBaseFieldKeys) {
    if (!configured.has(key)) configured.set(key, { key, list: true, filter: key === 'pinned' || key === 'archived', sort: key === 'createdAt' || key === 'updatedAt' })
  }
  return config.fields.map((field) => configured.get(field.key) ?? field)
}

function sourceFieldForConfig(kind: ReadModelListKind, config: SqliteFieldConfig) {
  return readModelSourceFieldForKind(kind, config.key)
}

/** The source field (object-schema field, or chat metadata field) behind read-model column `key`. */
export function readModelSourceFieldForKind(kind: ReadModelListKind, key: string): ReadModelSourceField | undefined {
  if (readModelSourceForKind(kind) === 'chat-metadata') return chatMetadataFields.get(key)
  return objectSchemas[kind as ObjectKind]?.fields.find((schemaField) => schemaField.key === key)
}

function deriveColumn(schemaField: ReadModelSourceField | undefined, config: SqliteFieldConfig): DerivedColumn {
  if (!schemaField) throw new Error(`Read-model field ${config.key} is not present in the object schema.`)
  return {
    name: schemaField.key,
    sqliteType: sqliteTypeForField(schemaField),
    primaryKey: schemaField.key === 'id' ? true : undefined,
    notNull: schemaField.required,
    defaultSql: sqliteDefaultForField(schemaField),
  }
}

function sqliteTypeForField(field: { type: ObjectFieldType }): DerivedColumn['sqliteType'] {
  if (field.type === 'number' || field.type === 'boolean') return 'INTEGER'
  return 'TEXT'
}

function sqliteDefaultForField(field: { default?: unknown }) {
  if (field.default === undefined) return undefined
  if (typeof field.default === 'boolean') return field.default ? '1' : '0'
  if (typeof field.default === 'number') return String(field.default)
  if (typeof field.default === 'string') return `'${field.default.replaceAll("'", "''")}'`
  return undefined
}

function deriveJoinTable(ownerKind: ReadModelListKind, sourceField: string): DerivedJoinTable {
  const objectSchema = objectSchemas[ownerKind as ObjectKind]
  const field = objectSchema?.fields.find((item) => item.key === sourceField)
  if (!field) throw new Error(`Cannot derive join table for missing field ${ownerKind}.${sourceField}.`)
  // A tag list is a value join: `<kind>_tags(<kind>Id, tag)`, one lower-case tag per row.
  if (field.type === 'string[]' && sourceField === 'tags') {
    return { sourceField, tableName: `${ownerKind}_${sourceField}`, ownerColumn: `${ownerKind}Id`, targetColumn: 'tag' }
  }
  if (field.type !== 'id[]' || !field.references) throw new Error(`Cannot derive join table for non-reference-list field ${ownerKind}.${sourceField}.`)
  return {
    sourceField,
    tableName: `${ownerKind}_${sourceField}`,
    ownerColumn: `${ownerKind}Id`,
    // A self-reference (team.subteams) cannot reuse the owner column name:
    // name the target after the field instead (subteams → subteamId).
    targetColumn: field.references === ownerKind ? `${sourceField.replace(/s$/u, '')}Id` : `${field.references}Id`,
    targetKind: field.references,
  }
}

function deriveFtsTable(kind: ReadModelListKind, fields: SqliteFieldConfig[]): DerivedFtsTable | undefined {
  const ftsFields = fields.filter((field) => field.fts || field.storage === 'fts-only')
  if (ftsFields.length === 0) return undefined
  // Every FTS column stored in the owner row: the FTS table indexes the owner's text, no copy.
  const external = ftsFields.every((field) => field.storage !== 'fts-only' && field.storage !== 'excluded')
  // A body-titled kind's stored title (a note's first line) is a column too (SQ14): a title-only match reads it.
  const storedTitle = external && readModelStoredTitleSource(kind) ? [storedTitleColumn] : []
  return { tableName: `${kind}_fts`, columns: [...ftsFields.map((field) => field.key), ...storedTitle], ...(external ? { contentTable: ownerTableName(kind) } : {}) }
}

/**
 * Whether `key` is a full free-text field (schema type `text`: a note body, a transcript, a
 * readable text). It gets no B-tree index (an index on whole bodies costs as much as the text
 * and serves no lookup; search goes through the FTS table), and the raw mirror leaves it to
 * the read model (`sqliteIndex.ts`), so a body is stored once.
 */
export function readModelFullTextField(kind: ReadModelListKind, key: string) {
  return readModelSourceFieldForKind(kind, key)?.type === 'text'
}

/**
 * Every index leads with `vault_id` (a lookup is always within a vault scope), so `columns`
 * here name only what follows it. Owner tables also index `path` (deletes by path) and the
 * folded title (exact-title lookups).
 */
function deriveIndexes(kind: ReadModelListKind, fields: SqliteFieldConfig[], joins: DerivedJoinTable[], config: SqliteReadModelKindConfig): DerivedIndex[] {
  const tableName = ownerTableName(kind)
  const indexes: DerivedIndex[] = [
    { name: indexName(tableName, ['path']), tableName, columns: ['path'] },
    { name: indexName(tableName, [titleFoldColumn]), tableName, columns: [titleFoldColumn] },
    ...listOrderIndexes(kind, fields, config),
  ]
  for (const field of fields) {
    if (field.storage === 'excluded' || field.storage === 'fts-only') continue
    if (field.key === 'id') continue
    // The archive and pin flags are two-valued: alone they select half the table. They lead
    // the default list-order index instead, which serves the list's WHERE and ORDER BY at once.
    if (field.key === 'archived' || field.key === 'pinned') continue
    if (readModelFullTextField(kind, field.key)) continue
    if (field.filter || field.sort || scalarReferenceField(kind, field.key)) {
      indexes.push({ name: indexName(tableName, [field.key]), tableName, columns: [field.key] })
    }
  }
  for (const join of joins) {
    indexes.push({ name: indexName(join.tableName, [join.targetColumn, join.ownerColumn]), tableName: join.tableName, columns: [join.targetColumn, join.ownerColumn] })
  }
  for (const override of config.indexOverrides ?? []) {
    const join = override.join ? joins.find((item) => item.sourceField === override.join) : undefined
    const overrideTable = join?.tableName ?? tableName
    const normalizedColumns = override.columns
    if (!indexes.some((index) => index.tableName === overrideTable && sameColumns(index.columns, normalizedColumns))) {
      indexes.push({ name: indexName(overrideTable, normalizedColumns), tableName: overrideTable, columns: normalizedColumns })
    }
  }
  return indexes
}

/**
 * The indexes of a kind's list orders (listSql.ts `genericListOrder`: `pinned DESC,
 * …priorityDesc DESC, <sort> <dir>, id`), so a list page walks an index in order and stops
 * at LIMIT — no full scan, no temp B-tree:
 * - the default sort: `idx_<table>_list_order` `(vault_id, archived, pinned DESC, …, <sort>
 *   <dir>, id)` (one vault, active or archived), and `idx_<table>_list_order_all` without
 *   `archived` (the `withArchived` list);
 * - every other sort the kind's list offers (`objectListReadModelSortFields`, when its list
 *   has a sort control), in the list's default direction: `idx_<table>_list_<field>`. The
 *   other direction, `withArchived` with a non-default sort, a computed sort (activity) and
 *   a full-text field (a note body) sort in a temp B-tree.
 * A sort computed from the row is ordered by its stored sort key column (person `name`).
 */
function listOrderIndexes(kind: ReadModelListKind, fields: SqliteFieldConfig[], config: SqliteReadModelKindConfig): DerivedIndex[] {
  const order = config.listOrder ?? {}
  const defaultSort = order.defaultSort ?? { field: 'updatedAt', direction: 'desc' as const }
  const stored = new Set(fields.filter((field) => field.storage !== 'excluded' && field.storage !== 'fts-only').map((field) => field.key))
  if (!stored.has('archived') || !stored.has('pinned')) return []
  const sortable = new Set(fields.filter((field) => field.sort && stored.has(field.key) && !readModelFullTextField(kind, field.key)).map((field) => field.key))
  const sortColumn = (field: string) => readModelStoredSortColumn(kind, field) ?? (sortable.has(field) ? field : undefined)
  const priority = (order.priorityDesc ?? []).filter((field) => stored.has(field))
  const tableName = ownerTableName(kind)
  const direction = (value: 'asc' | 'desc') => (value === 'asc' ? 'ASC' as const : 'DESC' as const)
  const orderIndex = (name: string, column: string, dir: 'ASC' | 'DESC', withArchived: boolean): DerivedIndex => ({
    name,
    tableName,
    columns: [...(withArchived ? [] : ['archived']), 'pinned', ...priority, column, 'id'],
    directions: [...(withArchived ? [] : ['ASC' as const]), 'DESC', ...priority.map(() => 'DESC' as const), dir, 'ASC'],
  })
  const indexes: DerivedIndex[] = []
  const defaultColumn = sortColumn(defaultSort.field)
  if (defaultColumn) {
    indexes.push(orderIndex(`idx_${tableName}_list_order`, defaultColumn, direction(defaultSort.direction), false))
    // Chats always list one archive state (no withArchived list).
    if (readModelSourceForKind(kind) === 'vault-object') indexes.push(orderIndex(`idx_${tableName}_list_order_all`, defaultColumn, direction(defaultSort.direction), true))
  }
  const listDefaults = readModelSourceForKind(kind) === 'vault-object' ? defaultObjectListFilters(kind as ObjectKind) as { sort?: unknown; direction?: 'asc' | 'desc' } : {}
  if (typeof listDefaults.sort !== 'string') return indexes
  const listDirection = direction(listDefaults.direction ?? 'desc')
  const offered = Object.values((objectListReadModelSortFields as Partial<Record<string, Record<string, string>>>)[kind] ?? {})
  for (const field of new Set(offered)) {
    const column = sortColumn(field)
    if (!column || (field === defaultSort.field && listDirection === direction(defaultSort.direction))) continue
    indexes.push(orderIndex(`idx_${tableName}_list_${column}`, column, listDirection, false))
  }
  return indexes
}

function scalarReferenceField(kind: ReadModelListKind, key: string) {
  if (readModelSourceForKind(kind) !== 'vault-object') return false
  const schema = objectSchemas[kind as ObjectKind]
  const field = schema?.fields.find((item) => item.key === key)
  return field?.type === 'id' && Boolean(field.references)
}

function indexName(tableName: string, columns: string[]) {
  return `idx_${tableName}_${columns.join('_')}`
}

function sameColumns(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function columnSql(column: DerivedColumn) {
  return [
    sqlIdentifier(column.name),
    column.sqliteType,
    column.notNull || column.primaryKey ? 'NOT NULL' : '',
    column.defaultSql !== undefined && !column.primaryKey ? `DEFAULT ${column.defaultSql}` : '',
  ].filter(Boolean).join(' ')
}
