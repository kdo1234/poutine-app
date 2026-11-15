import { fnv1a32Hex } from '../domain/fnv1a'
import { foldNameForComparison } from '../domain/nameFolding'
import { searchNormalForm } from '../domain/textFold'
import { normalizeWorkspaceObject, objectSchemas, vaultPathForObject, type ObjectFieldSchema, type ObjectSchema } from '../domain/objectSchemas'
import { objectKindForId } from '../domain/objectKindConfig'
import type { ObjectKind, SessionDocument, UsageRecord, WorkspaceObject } from '../domain/types'
import { unknownScalarText } from '../domain/unknownText'
import type { VaultChatMetadata } from './chatVault'
import { addExternalFtsRow, deleteReadModelRows, isObjectReadModelKind, removeExternalFtsRow, searchWordsText, upsertReadModelRows } from './readModel/indexer'
import { deleteSearchWords, upsertSearchWords } from './readModel/searchWords'
import { readModelTitleText } from './readModel/listSql'
import { embeddingSourceHash, embeddingSourceHashColumn, embeddingSourceText } from './readModel/embeddingSource'
import { deleteObjectRefRows, upsertObjectRefRows } from './readModel/objectRefs'
import { clearObjectEmbeddings, ensureObjectEmbeddingSchema, pruneStaleObjectEmbeddings, upsertObjectEmbeddings, type ObjectEmbeddingUpsert } from './readModel/embeddings'
import { deriveKindSchema, deriveReadModelSchemaSql, installReadModelSchema, optimizeReadModelFtsTables, ownerTableColumnNames, ownerTableName, readModelEmbeddingSourceColumns, readModelFieldsWithMetadataDefaults, readModelFullTextField, titleFoldColumn } from './readModel/schema'
import { sqlIdentifier, tableColumnNames, type SqlConnection } from './readModel/sqlConnection'
import { readModelDb, vaultIdColumn, vaultScopeSql, type VaultWriteDb } from './readModel/vaultScope'
import { vaultRelativeIndexPath } from './readModel/indexPaths'
import { indexedCommitKey, indexedVaultCommitFromDb } from './readModel/indexState'
import { placeholders, sqlInList } from './readModel/sqlInList'
import { untitledChatTitle } from '../domain/chatSearch'
import { logRuntimeError } from './logger'
import { uniqueSorted } from '../domain/uniqueSorted'

export type { WorkspaceIndexSearchRow } from './readModel/types'

export type WorkspaceSearchKind = ObjectKind | 'chat'
export type WorkspaceSearchSort = 'relevance' | 'created' | 'updated'
export type WorkspaceSearchDirection = 'asc' | 'desc'

type IndexedTableDescriptor = {
  table: string
  source: 'vault-file' | 'chat-file'
  kind: ObjectKind | 'chat'
  columns: readonly string[]
}

export interface IndexLogEntry extends Record<string, unknown> {
  event: 'sqlite.insert' | 'sqlite.update' | 'sqlite.delete' | 'sqlite.write' | 'sqlite.audit'
  action: 'insert' | 'update' | 'delete' | 'write' | 'audit'
  source: 'vault-file' | 'chat-file' | 'derived-index'
  table?: string
  kind?: ObjectKind | 'chat'
  id?: string
  path?: string
  count?: number
}

type IndexedRowLogAction = 'insert' | 'update' | 'delete'

function indexedRowLog(action: IndexedRowLogAction, source: 'vault-file' | 'chat-file', table: string, kind: ObjectKind | 'chat', id: string, path?: string): IndexLogEntry {
  return {
    event: `sqlite.${action}`,
    action,
    source,
    table,
    kind,
    id,
    path,
  }
}

export interface WorkspaceIndexDelta {
  root?: string
  objects?: WorkspaceObject[]
  chats?: VaultChatMetadata[]
  /** Removed files: vault-relative, or absolute under `root` (converted at this boundary). */
  deletedPaths?: string[]
}

/** The connection a `PoutineIndex` owns: any `SqlConnection`. */
export type IndexConnection = SqlConnection

export interface IndexRebuild {
  add(objects: readonly WorkspaceObject[], chats: readonly VaultChatMetadata[]): void
  finish(options: { pruneMissing: boolean }): IndexLogEntry[]
  /** Objects and chats added so far. */
  readonly read: number
}

export interface PoutineIndex {
  db: IndexConnection
  /**
   * The vault whose rows this index writes and reads (the vault key, `vaultSettingsKeyFor`).
   * Every row is keyed by it; every read is scoped to it.
   */
  vaultId: string
  schemaStale: boolean
  schemaVersion: number
  indexWorkspace: (sessions: SessionDocument[], chats?: VaultChatMetadata[], objects?: WorkspaceObject[], root?: string) => IndexLogEntry[]
  indexWorkspaceDelta: (delta: WorkspaceIndexDelta) => IndexLogEntry[]
  /**
   * A full rebuild of the vault from `root`, fed in parts (the device index writer's chunked
   * rebuild): each `add` upserts its objects and chats in one transaction (a savepoint inside
   * an outer one), and `finish` deletes, in one more, every row of an object or chat no `add`
   * named (`pruneMissing`; off after read errors), and returns every write's log.
   */
  startRebuild: (root: string) => IndexRebuild
  // Local semantic-search vector store writes (see src/services/readModel/embeddings.ts).
  // Reads (lists, search, lookups, embedding stats) go through the read-model client
  // (src/services/readModel/client/ops.ts), never through the index (READ-7).
  upsertObjectEmbeddings: (model: string, rows: readonly ObjectEmbeddingUpsert[]) => void
  pruneStaleObjectEmbeddings: () => number
  clearObjectEmbeddings: () => void
}

function sqliteType(field: ObjectFieldSchema) {
  if (field.type === 'boolean') return 'integer'
  if (field.type === 'number') return 'integer'
  return 'text'
}

// Raw mirror tables, one per object schema (`objectSchemas[kind].tableName`:
// `tasks`, `people`, …, `studies`): every schema field of every object plus its
// vault, its vault-relative `path` and its `source_hash`. They are not a second
// read model — no list, picker, search or count reads them (those use the
// read-model owner tables from readModel/schema.ts). They are kept because:
//  - `indexObjectRow` compares `source_hash` here to skip unchanged objects;
//  - `deleteMissingRows` / `deleteRowsByPaths` find stale ids by `path` here
//    and drive the read-model row deletes from them;
//  - the SQL utility panel browses them for full-field inspection (fields the
//    read model excludes, e.g. card `reviewLog`, are only here).
// The chat read-model owner table (`chats`, readModel/schema.ts) doubles as the
// chat mirror. Dropping the object mirrors means moving the hash/path
// bookkeeping onto the read-model owner tables.
// A full free-text field the read model stores (a note body, a transcript, a readable
// text) is NOT mirrored: the owner table (or, for an `fts-only` field, the FTS table) owns
// it, so a body is stored once (the source hash still covers it). Fields the read model
// excludes stay here, their only copy in the index.
function rawMirrorFields(schema: ObjectSchema) {
  return schema.fields.filter((field) => !readModelOwnsFullText(schema.kind, field.key))
}

function readModelOwnsFullText(kind: ObjectKind, key: string) {
  if (!isObjectReadModelKind(kind) || !readModelFullTextField(kind, key)) return false
  const field = readModelFieldsWithMetadataDefaults(kind).find((candidate) => candidate.key === key)
  return Boolean(field) && field?.storage !== 'excluded'
}

/**
 * Every table and index the workspace index file holds, as DDL: the raw mirror tables and the
 * read model. Its hash is pinned beside `workspaceIndexSchemaVersion`
 * (src/services/indexSchemaVersionGuard.test.ts): a DDL change needs a new file version, or an
 * existing index is reused with tables that lack the new columns.
 */
/** Rows in one delta from which its FTS tables are merged (S21). */
const ftsOptimizeDeltaRowThreshold = 200

export function workspaceIndexSchemaSql(): string[] {
  return [schemaTableSql(), indexStateTableSql, vaultsTableSql, ...deriveReadModelSchemaSql()]
}

function schemaTableSql() {
  return Object.values(objectSchemas).map((schema) => {
    const columns = [
      `${sqlIdentifier(vaultIdColumn)} text not null`,
      ...rawMirrorFields(schema).map((field) => `${sqlIdentifier(field.key)} ${sqliteType(field)}${field.required || field.key === 'id' ? ' not null' : ''}`),
      '"path" text',
      '"source_hash" text not null default ""',
      `primary key (${sqlIdentifier(vaultIdColumn)}, "id")`,
    ]
    return [
      `create table if not exists ${sqlIdentifier(schema.tableName)} (${columns.join(', ')});`,
      `create index if not exists ${sqlIdentifier(`idx_${schema.tableName}_path`)} on ${sqlIdentifier(schema.tableName)} (${sqlIdentifier(vaultIdColumn)}, "path");`,
    ].join('\n')
  }).join('\n')
}

const usageLogColumns = [
  ['id', 'text primary key'],
  ['source', 'text'],
  ['provider', 'text'],
  ['model', 'text'],
  ['base_url', 'text'],
  ['input_tokens', 'integer'],
  ['output_tokens', 'integer'],
  ['cached_tokens', 'integer'],
  ['latency_ms', 'integer'],
  ['duration_ms', 'integer'],
  ['load_duration_ms', 'integer'],
  ['prompt_eval_duration_ms', 'integer'],
  ['eval_duration_ms', 'integer'],
  ['prompt_characters', 'integer'],
  ['response_characters', 'integer'],
  ['status', 'text'],
  ['error', 'text'],
  ['started_at', 'text'],
  ['completed_at', 'text'],
  ['open_parallel_requests_at_start', 'integer'],
  ['open_parallel_requests_peak', 'integer'],
  ['open_parallel_requests_at_end', 'integer'],
  ['request_options', 'text'],
  ['session_id', 'text'],
  ['task_id', 'text'],
  ['created_at', 'text'],
] as const

// Device-local model usage telemetry (not vault data, so not keyed by vault).
const usageLogsTableSql = `create table if not exists usage_logs (${usageLogColumns.map(([name, type]) => `${sqlIdentifier(name)} ${type}`).join(', ')});`
// The vaults whose rows the index holds, and the root each was indexed from.
const vaultsTableSql = 'CREATE TABLE IF NOT EXISTS vaults (vault_id TEXT PRIMARY KEY, root_path TEXT NOT NULL);'
// v5: object_links backlink table added to the read model; bump forces persisted
// indexes to rebuild so existing note/report bodies are link-indexed.
// v6: parallel roadmap branches each bumped "to 5" (recurrence, backlinks,
// cards) and the merge kept 5, so devices that rebuilt mid-stream missed the
// later tables. When two branches touch the schema, the MERGE must re-bump.
// v7: v6 indexes could be poisoned — rebuilds over stale persisted bytes kept
// old table shapes while stamping the new version (see createWorkspaceIndex).
// v8: person_tracker_accounts (tracker mirror J2).
// v9: object_refs (generic reverse references; merges read every referrer
// from it, so a persisted index without its rows must rebuild).
// v10: every table keyed by `vault_id` (one index can hold several vaults),
// vault-relative row paths, the stored `title_fold` column (no SQL functions),
// per-vault `index_state` and the `vaults` table.
// v11: trigram FTS5 tables, external-content over the owner table where every FTS
// column is an owner column; full-text fields stored once (no raw-mirror copy, no
// B-tree index on whole bodies); the schema installs once per database (no DDL per write).
// v12: the device index file holds no usage_logs or object_embeddings (the service keeps
// them in its app-local usage and embeddings stores, attached to its connections).
// v13: person `name_sort` (the People list's stored sort key) and the list-order indexes of
// every offered sort and of the `withArchived` list.
// v14: the person resolver's folded name keys (`person_name_keys`), the fuzzy tokens' trigram
// FTS (`person_fuzzy_tokens`, `person_fuzzy_fts`) and a covering person-email index: name
// matching runs as bounded SQL instead of over the whole person table.
// v15: object_refs rows for the attachment ids every chat holds (from_kind 'chat', D5): a
// persisted index without them would let a chat delete miss another chat's use.
// v16: a note's stored `title` (its first line, at most 200 chars) and every markdown body's
// stored `excerpt` (at most 300 chars), which list and search rows carry instead of the body
// (PF1/PF2), and the chunked embeddings table (AI6/PF6). Rebuilt, never migrated.
// v17: the trigram tables use `remove_diacritics 1` and hold NFC text, and the cross-kind word
// index `search_words` (+ `search_words_key`) ranks keyword search by bm25 (SQ1/SQ2 D1, D11).
// v18: chats have a trigram table (`chat_fts`) as notes do, kept by the chat indexer (35d).
// v19: report approvalNote (status needs-approval) and schedule writeApproval.
// object_links is gone. Body links and field references share object_refs.
// v20: object_refs.body_line, the first markdown line of a body or description
// link (J11-1/D6). Rebuilt, never migrated (STORE-7).
// v21: tasks and notes have a tags field: the raw mirror tables gain a tags column and the
// task_tags / note_tags joins are new (quick add unit 4).
// 22: notes lost the two import columns from the removed vault import.
// 23: cards gain lastWrongAnswer and lastWrongAt (LEARN-VAULT).
// 24: cards lost easeFactor and scheduler (FSRS is the only scheduler, CFG-B1d).
// 25: card tags is a tags field, no longer text (CFG-B1d).
// 26: cards have a card_tags join, as tasks and notes have theirs (CFG-fix-2).
// 27: list indexes for the new sort fields of source, routine, report, attachment, card, study and team (CFG-C1b-2).
// 28: object_refs.counts, whether a link blocks a delete (plan 59), and a chat's projectId row. Rebuilt, never migrated (STORE-7).
// 29: card front, the study's required field, team name, learnday date and learnpack packId are required: their columns are not null (CFG-REQ).
// 30: a chat's startedOnDeviceId and startedOnDeviceName, the device that started it: menus know before opening (CFG-C8b-2).
// 32: a source's extraction status, reason, extractor, time and overflow path are raw mirror columns (102c).
// 33: a source's byteSize, taskId and chatId columns, its people join and indexes (sources replace attachments).
// 35: the attachment table, its people join and its list indexes are gone (the attachment kind is removed).
// 36: the file_links table, the markdown file links per object field (path-link index, PL-3).
// 37: a source's pages raw mirror column (image sources are pages, CAM-1).
// Rebuilt, never migrated (STORE-7).
export const workspaceIndexSchemaVersion = 37

/**
 * The vault an index binds to when nothing names one: an empty database opened with no
 * vault id (tests, fixtures). The device index names every vault it opens.
 */
export const unnamedIndexVaultId = 'vault_unnamed'

function objectTableColumns(schema: ObjectSchema) {
  return [vaultIdColumn, ...rawMirrorFields(schema).map((field) => field.key), 'path', 'source_hash']
}

function indexedTableDescriptors(): IndexedTableDescriptor[] {
  return [
    ...Object.values(objectSchemas).map((schema) => ({
      table: schema.tableName,
      source: 'vault-file' as const,
      kind: schema.kind,
      columns: objectTableColumns(schema),
    })),
    {
      table: ownerTableName('chat'),
      source: 'chat-file' as const,
      kind: 'chat' as const,
      columns: ownerTableColumnNames(deriveKindSchema('chat')),
    },
  ]
}

function indexedTableDescriptorForTable(table: string) {
  return indexedTableDescriptors().find((descriptor) => descriptor.table === table)
}

function indexedTableDescriptorForKind(kind: ObjectKind | 'chat') {
  return indexedTableDescriptors().find((descriptor) => descriptor.kind === kind)
}

function indexedTableName(kind: ObjectKind | 'chat') {
  return indexedTableDescriptorForKind(kind)?.table ?? objectSchemas.task.tableName
}

function indexedTableSource(kind: ObjectKind | 'chat') {
  return indexedTableDescriptorForKind(kind)?.source ?? (kind === 'chat' ? 'chat-file' : 'vault-file')
}

function sameColumns(actual: readonly string[], expected: readonly string[]) {
  return actual.length === expected.length && expected.every((column, index) => actual[index] === column)
}

function recreateDerivedTables(conn: SqlConnection) {
  for (const { table } of indexedTableDescriptors()) {
    conn.exec(`drop table if exists ${sqlIdentifier(table)}`)
  }
  conn.exec(schemaTableSql())
  installReadModelSchema(conn)
}

/**
 * Installs the whole index schema on a new database once and stamps its version (the device
 * index owner's file: every vault's index then opens on it with `schemaInstalled`). Returns
 * false, changing nothing, when the database already holds another schema version — such a
 * file is never migrated in place (STORE-7): its owner builds a new versioned file instead.
 */
export function installPoutineIndexSchema(conn: SqlConnection): boolean {
  const version = readUserVersion(conn)
  if (version !== 0 && version !== workspaceIndexSchemaVersion) return false
  if (version === workspaceIndexSchemaVersion) return true
  conn.transaction(() => {
    ensureDerivedSchema(conn, { deviceIndex: true })
    writeUserVersion(conn, workspaceIndexSchemaVersion)
  })
  return true
}

/** The index schema version a database holds (0: none yet). */
export function poutineIndexSchemaVersion(conn: SqlConnection) {
  return readUserVersion(conn)
}

function readUserVersion(conn: SqlConnection) {
  const row = conn.get('pragma user_version')
  return Number(row ? Object.values(row)[0] : 0)
}

function writeUserVersion(conn: SqlConnection, version: number) {
  conn.exec(`pragma user_version = ${version}`)
}

// The index's own state per vault, not vault data: the vault commit every change up to
// which it holds (the boot's git catch-up, src/app/indexCatchUp.ts, STORE-9). Kept across a
// rebuild over the persisted bytes, which can only make it older than the rows (a redundant
// catch-up), never newer.
const indexStateTableSql = 'CREATE TABLE IF NOT EXISTS index_state (vault_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (vault_id, key));'
/**
 * The vault commit the index holds every change of its vault up to, or null when it records
 * none. Owner-side (the boot's git catch-up on the index it loaded, src/app/indexCatchUp.ts);
 * windows read it through the client's `indexedVaultCommit` operation.
 */
export function indexedVaultCommit(index: Pick<PoutineIndex, 'db' | 'vaultId'> | null | undefined): string | null {
  if (!index) return null
  return indexedVaultCommitFromDb(readModelDb(index.db, index.vaultId))
}

/** Records the commit the index now holds every change of its vault up to (null clears it). */
export function recordIndexedVaultCommit(index: Pick<PoutineIndex, 'db' | 'vaultId'>, commit: string | null) {
  if (commit) index.db.run('insert or replace into index_state (vault_id, key, value) values (?, ?, ?)', [index.vaultId, indexedCommitKey, commit])
  else index.db.run('delete from index_state where vault_id = ? and key = ?', [index.vaultId, indexedCommitKey])
}

/** The vaults whose rows `conn` holds ([] for an empty or unreadable index). */
function indexedVaultIds(conn: SqlConnection): string[] {
  try {
    return conn.all('select vault_id from vaults order by vault_id').map((row) => String(row.vault_id))
  } catch (error) {
    logRuntimeError('index.vault_ids_read_failed', error)
    return []
  }
}

/**
 * `deviceIndex`: the device index service's file, which keeps usage and embeddings in its own
 * app-local stores (attached), so the file holds only what vault files derive.
 */
function ensureDerivedSchema(conn: SqlConnection, options: { deviceIndex?: boolean } = {}) {
  conn.exec(`${schemaTableSql()}\n${options.deviceIndex ? '' : usageLogsTableSql}\n${indexStateTableSql}\n${vaultsTableSql}`)
  installReadModelSchema(conn)
  if (!options.deviceIndex) ensureObjectEmbeddingSchema(conn)

  if (indexedTableDescriptors().some(({ table, columns }) => !sameColumns(tableColumnNames(conn, table), columns))) {
    recreateDerivedTables(conn)
    return true
  }
  return false
}

/** Inserts one model usage record into `usage_logs` of `conn` (the in-window index, or the device service's usage store). */
export function insertUsageRecord(conn: SqlConnection, record: UsageRecord) {
  conn.run(
    `insert or replace into usage_logs (${usageLogColumns.map(([name]) => sqlIdentifier(name)).join(', ')}) values (${placeholders(usageLogColumns)})`,
    [
      record.id,
      record.source ?? null,
      record.provider,
      record.model,
      record.baseUrl ?? null,
      record.inputTokens,
      record.outputTokens,
      record.cachedTokens ?? null,
      record.latencyMs,
      record.durationMs ?? null,
      record.loadDurationMs ?? null,
      record.promptEvalDurationMs ?? null,
      record.evalDurationMs ?? null,
      record.promptCharacters ?? record.prompt.length,
      record.responseCharacters ?? record.response.length,
      record.status,
      record.error ?? null,
      record.startedAt ?? null,
      record.completedAt ?? null,
      record.openParallelRequestsAtStart ?? null,
      record.openParallelRequestsPeak ?? null,
      record.openParallelRequestsAtEnd ?? null,
      record.requestOptions ? JSON.stringify(record.requestOptions) : null,
      record.sessionId ?? null,
      record.taskId ?? null,
      record.createdAt,
    ],
  )
}

/**
 * Usage-store schema (STORE-7). A later change bumps this and opens a new file from
 * `usageFileName`; the main index stays at `workspaceIndexSchemaVersion`.
 */
export const usageStoreSchemaVersion = 1

/**
 * Creates `usage_logs` on a new database and stamps `user_version`. A database that already
 * holds another version, or a `usage_logs` table at version 0, is left unchanged (STORE-7).
 */
export function installUsageStoreSchema(conn: SqlConnection): boolean {
  const version = readUserVersion(conn)
  if (version === usageStoreSchemaVersion) return true
  if (version !== 0) return false
  if (tableColumnNames(conn, 'usage_logs').length > 0) return false
  conn.transaction(() => {
    conn.exec(usageLogsTableSql)
    writeUserVersion(conn, usageStoreSchemaVersion)
  })
  return true
}

function normalizeDbValue(value: unknown) {
  if (Array.isArray(value)) return JSON.stringify(value)
  if (value && typeof value === 'object') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return value
  return unknownScalarText(value)
}

function existingSourceHash({ conn, vaultId }: VaultWriteDb, table: string, id: string) {
  const vaults = vaultScopeSql(vaultId)
  const row = conn.get(`select source_hash from ${sqlIdentifier(table)} where ${vaults.sql} and id = ?`, [...vaults.params, id])
  return row ? unknownScalarText(row.source_hash) : null
}

function existingColumnValue({ conn, vaultId }: VaultWriteDb, table: string, column: string, id: string) {
  const vaults = vaultScopeSql(vaultId)
  const row = conn.get(`select ${sqlIdentifier(column)} from ${sqlIdentifier(table)} where ${vaults.sql} and id = ?`, [...vaults.params, id])
  return row ? unknownScalarText(row[column]) : null
}

function rememberDesiredId(desiredIdsByTable: Map<string, Set<string>>, table: string, id: string) {
  const current = desiredIdsByTable.get(table) ?? new Set<string>()
  current.add(id)
  desiredIdsByTable.set(table, current)
}

function deleteReadModelRowsForIndexedKind(target: VaultWriteDb, kind: ObjectKind | 'chat', input: { id?: string; path?: string }) {
  // A chat's only read-model rows beside its owner row are the attachment ids it references (D5), its word index entry and its trigram entry (read from the owner row, which is still there).
  if (kind === 'chat') {
    if (input.id) {
      const fts = deriveKindSchema('chat').fts
      if (fts) removeExternalFtsRow(target, indexedTableName('chat'), fts, input.id)
      deleteObjectRefRows(target, input.id)
      deleteSearchWords(target, 'chat', input.id)
    }
    return
  }
  deleteReadModelRows(target, kind, input)
}

function deleteIndexedRow(target: VaultWriteDb, table: string, id: string) {
  target.conn.run(`delete from ${sqlIdentifier(table)} where "vault_id" = ? and id = ?`, [target.vaultId, id])
}

function deleteMissingRows(target: VaultWriteDb, table: string, desiredIds: Set<string>, source: 'vault-file' | 'chat-file', kind?: ObjectKind | 'chat'): IndexLogEntry[] {
  const logs: IndexLogEntry[] = []
  const resolvedKind = kind ?? kindFromTable(table)
  // An unknown table is not a task: do not delete its rows as task read-model rows.
  if (!resolvedKind) return []
  const stale: Array<{ id: string; path: string }> = []
  const vaults = vaultScopeSql(target.vaultId)
  for (const row of target.conn.all(`select id, path from ${sqlIdentifier(table)} where ${vaults.sql}`, vaults.params)) {
    const id = unknownScalarText(row.id)
    if (!desiredIds.has(id)) stale.push({ id, path: unknownScalarText(row.path) })
  }
  if (stale.length >= 5 || (desiredIds.size === 0 && stale.length > 0)) {
    logs.push({
      event: 'sqlite.audit',
      action: 'audit',
      source: 'derived-index',
      reason: 'delete-missing-rows',
      table,
      tableSource: source,
      kind: resolvedKind,
      desiredCount: desiredIds.size,
      staleCount: stale.length,
      sampleIds: stale.slice(0, 8).map((row) => row.id),
      samplePaths: stale.slice(0, 8).map((row) => row.path),
    })
  }
  for (const row of stale) {
    deleteReadModelRowsForIndexedKind(target, resolvedKind, { id: row.id })
    deleteIndexedRow(target, table, row.id)
    logs.push(indexedRowLog('delete', source, table, resolvedKind, row.id, row.path))
  }
  return logs
}

/** Rows of `table` in the target's vault whose `path` is one of `paths` (vault-relative). */
function rowsAtPaths({ conn, vaultId }: VaultWriteDb, table: string, paths: readonly string[]) {
  const rows: Array<{ id: string; path: string }> = []
  const vaults = vaultScopeSql(vaultId)
  for (const row of sqlInList(conn, `select id, path from ${sqlIdentifier(table)} where ${vaults.sql} and path`, paths, { params: vaults.params })) {
    rows.push({ id: unknownScalarText(row.id), path: unknownScalarText(row.path) })
  }
  return rows
}

function deleteRowsByPaths(target: VaultWriteDb, root: string, paths: readonly string[]): IndexLogEntry[] {
  const wantedPaths = [...new Set(paths.map((path) => vaultRelativeIndexPath(root, path)).filter(Boolean))]
  if (wantedPaths.length === 0) return []
  const logs: IndexLogEntry[] = []
  for (const { table, source, kind } of indexedTableDescriptors()) {
    const stale = rowsAtPaths(target, table, wantedPaths)
    if (stale.length >= 5 || wantedPaths.length >= 10) {
      logs.push({
        event: 'sqlite.audit',
        action: 'audit',
        source: 'derived-index',
        reason: 'delete-by-paths',
        table,
        tableSource: source,
        kind,
        requestedPathCount: wantedPaths.length,
        matchedCount: stale.length,
        sampleRequestedPaths: wantedPaths.slice(0, 8),
        sampleMatchedPaths: stale.slice(0, 8).map((row) => row.path),
        sampleMatchedIds: stale.slice(0, 8).map((row) => row.id),
      })
    }
    for (const row of stale) {
      deleteReadModelRowsForIndexedKind(target, kind, { id: row.id })
      deleteIndexedRow(target, table, row.id)
      logs.push(indexedRowLog('delete', source, table, kind, row.id, row.path))
    }
  }
  return logs
}

function sourceHashFor(values: unknown[]) {
  return fnv1a32Hex(JSON.stringify(values))
}

function indexObjectRow(target: VaultWriteDb, object: WorkspaceObject, desiredIdsByTable?: Map<string, Set<string>>): IndexLogEntry | null {
  const kind = objectKindFromId(object.id)
  if (!kind) return null
  // A record read with a field out of shape (FR33) indexes with what the read put there.
  const normalizedObject = normalizeWorkspaceObject(kind, object as unknown as Record<string, unknown>, undefined, { keepInvalidFields: true })
  const schema = objectSchemas[kind]
  const fieldValue = (key: string) => normalizeDbValue(normalizedObject[key as keyof typeof normalizedObject])
  // Rows store the vault-relative path; the vault root is the `vaults` row's.
  const path = vaultPathForObject(kind, normalizedObject.id)
  // The hash covers every field, mirrored or not, so any change reindexes the object.
  const sourceHash = sourceHashFor([...schema.fields.map((field) => fieldValue(field.key)), path])
  const mirrorFields = rawMirrorFields(schema)
  const table = indexedTableName(kind)
  const source = indexedTableSource(kind)
  if (desiredIdsByTable) rememberDesiredId(desiredIdsByTable, table, normalizedObject.id)
  const existingHash = existingSourceHash(target, table, normalizedObject.id)
  const hadReadModelRow = !isObjectReadModelKind(kind) || readModelRowExists(target, kind, normalizedObject.id)
  const action = existingHash === null ? 'insert' : 'update'
  if (existingHash === sourceHash && hadReadModelRow) return null
  target.conn.run(
    `insert or replace into ${sqlIdentifier(table)} ("vault_id", ${mirrorFields.map((field) => sqlIdentifier(field.key)).join(', ')}, "path", "source_hash") values (?, ${placeholders(mirrorFields)}, ?, ?)`,
    [target.vaultId, ...mirrorFields.map((field) => fieldValue(field.key)), path, sourceHash],
  )
  upsertReadModelRows(target, kind, normalizedObject, path)
  return indexedRowLog(action, source, table, kind, normalizedObject.id, path)
}

function readModelRowExists({ conn, vaultId }: VaultWriteDb, table: string, id: string) {
  try {
    const vaults = vaultScopeSql(vaultId)
    return conn.get(`SELECT 1 AS "found" FROM ${sqlIdentifier(table)} WHERE ${vaults.sql} AND "id" = ? LIMIT 1`, [...vaults.params, id]) !== undefined
  } catch (error) {
    logRuntimeError('index.row_exists_read_failed', error)
    return false
  }
}

function indexChatRow(target: VaultWriteDb, chat: VaultChatMetadata, root: string, desiredIdsByTable?: Map<string, Set<string>>): IndexLogEntry | null {
  const table = indexedTableName('chat')
  const source = indexedTableSource('chat')
  // The trigram table indexes the owner row's text, so both columns are stored NFC (FR43).
  const messageText = searchNormalForm(String(chat.messageText ?? '').toLowerCase())
  const projectId = chat.context?.projectId ?? chat.projectId ?? ''
  const messageCount = chat.messageCount ?? 0
  const startedOnDeviceId = chat.startedOnDeviceId ?? ''
  const startedOnDeviceName = chat.startedOnDeviceName ?? ''
  const archived = chat.archived ? 1 : 0
  const name = searchNormalForm(chat.title ?? untitledChatTitle)
  const path = chat.path ? vaultRelativeIndexPath(root, chat.path) : ''
  const sourceIds = uniqueSorted(chat.sourceIds ?? [])
  const sourceHash = sourceHashFor([chat.remoteId, name, chat.updatedAt ?? '', chat.pinned ? 1 : 0, archived, projectId, messageText, messageCount, startedOnDeviceId, startedOnDeviceName, sourceIds.join(' ')])
  if (desiredIdsByTable) rememberDesiredId(desiredIdsByTable, table, chat.remoteId)
  const existingHash = existingSourceHash(target, table, chat.remoteId)
  const existingMessageText = existingColumnValue(target, table, 'messageText', chat.remoteId)
  const action = existingHash === null ? 'insert' : 'update'
  if (existingHash === sourceHash && existingMessageText === messageText) return null
  const titleFold = foldNameForComparison(readModelTitleText('chat', { id: chat.remoteId, name }))
  const fts = deriveKindSchema('chat').fts
  // The trigram entry goes with the text the row holds now, before the upsert; the upsert keeps
  // the row's `index_rowid`, which keys the entry.
  if (fts) removeExternalFtsRow(target, table, fts, chat.remoteId)
  const upsertColumns = ['name', 'updatedAt', 'pinned', 'archived', 'projectId', 'path', 'messageText', 'messageCount', 'startedOnDeviceId', 'startedOnDeviceName', 'source_hash', titleFoldColumn, embeddingSourceHashColumn]
  target.conn.run(
    `insert into ${sqlIdentifier(table)} ("vault_id", id, ${upsertColumns.map(sqlIdentifier).join(', ')}) values (?, ?, ${placeholders(upsertColumns)}) on conflict ("vault_id", id) do update set ${upsertColumns.map((column) => `${sqlIdentifier(column)} = excluded.${sqlIdentifier(column)}`).join(', ')}`,
    [target.vaultId, chat.remoteId, name, chat.updatedAt ?? '', chat.pinned ? 1 : 0, archived, projectId, path, messageText, messageCount, startedOnDeviceId, startedOnDeviceName, sourceHash, titleFold, embeddingSourceHash(embeddingSourceText(readModelEmbeddingSourceColumns('chat'), { name, messageText }))],
  )
  // A chat's attachments are rows too, counts = 0: backlinks see them, and deleting one alone isn't blocked (R11). Its project counts. Its other context and its messages are not indexed.
  upsertObjectRefRows(target, 'chat', { id: chat.remoteId, sourceIds, projectId })
  if (fts) addExternalFtsRow(target, table, fts, chat.remoteId)
  // The word index ranks the chat's name and messages; the trigram table finds a fragment of a word.
  upsertSearchWords(target, 'chat', chat.remoteId, searchWordsText('chat', name, { name, messageText }))
  return indexedRowLog(action, source, table, 'chat', chat.remoteId, path)
}

/** Records the vault (and the root it is indexed from) whose rows the target writes. */
function recordIndexedVault({ conn, vaultId }: VaultWriteDb, root: string) {
  conn.run('insert or replace into vaults (vault_id, root_path) values (?, ?)', [vaultId, root])
}

export type SqliteIndexOptions = {
  /** The vault the index writes and reads; default: the one vault the database holds, else `defaultVaultId`. */
  vaultId?: string
  /** The vault of an index whose database names none (a new one). Default `unnamedIndexVaultId`. */
  defaultVaultId?: string
}

/**
 * The index over an open connection (the device index owner's native or node:sqlite
 * connection; tests pass an in-memory one). `persisted`: the connection holds a
 * current-version index to build over; otherwise it is new.
 * `schemaInstalled`: the caller installed the schema on this connection already
 * (`installPoutineIndexSchema`, the device index owner's once-per-file install), so opening
 * one more vault on it runs no DDL.
 */
export function openPoutineIndex(db: IndexConnection, options: SqliteIndexOptions & { schemaInstalled?: boolean } = {}): PoutineIndex {
  const recreatedDerivedSchema = options.schemaInstalled ? false : ensureDerivedSchema(db)
  // An index opened without the owner's once-per-file install is new to this connection: its
  // rows are not known to match the current schema until it is built.
  const schemaVersionStale = !options.schemaInstalled
  if (!options.schemaInstalled) writeUserVersion(db, workspaceIndexSchemaVersion)
  const persistedVaults = indexedVaultIds(db)
  const vaultId = options.vaultId || (persistedVaults.length === 1 ? persistedVaults[0] : '') || options.defaultVaultId || unnamedIndexVaultId
  const target: VaultWriteDb = { conn: db, vaultId }

  return {
    db,
    vaultId,
    schemaStale: schemaVersionStale || recreatedDerivedSchema,
    schemaVersion: workspaceIndexSchemaVersion,
    indexWorkspace(_sessions, chats = [], objects = [], root = '') {
      const logs: IndexLogEntry[] = []
      const desiredIdsByTable = new Map<string, Set<string>>()
      db.transaction(() => {
        recordIndexedVault(target, root)
        for (const object of objects) {
          const log = indexObjectRow(target, object, desiredIdsByTable)
          if (log) logs.push(log)
        }
        for (const chat of chats) {
          const log = indexChatRow(target, chat, root, desiredIdsByTable)
          if (log) logs.push(log)
        }

        for (const { table, source, kind } of indexedTableDescriptors()) {
          logs.push(...deleteMissingRows(target, table, desiredIdsByTable.get(table) ?? new Set(), source, kind))
        }
        optimizeReadModelFtsTables(db)
      })
      return logs
    },
    startRebuild(root) {
      const logs: IndexLogEntry[] = []
      const desiredIdsByTable = new Map<string, Set<string>>()
      let read = 0
      return {
        get read() { return read },
        add(objects, chats) {
          if (objects.length === 0 && chats.length === 0) return
          read += objects.length + chats.length
          db.transaction(() => {
            recordIndexedVault(target, root)
            for (const object of objects) {
              const log = indexObjectRow(target, object, desiredIdsByTable)
              if (log) logs.push(log)
            }
            for (const chat of chats) {
              const log = indexChatRow(target, chat, root, desiredIdsByTable)
              if (log) logs.push(log)
            }
          })
        },
        finish({ pruneMissing }) {
          db.transaction(() => {
            recordIndexedVault(target, root)
            if (pruneMissing) {
              for (const { table, source, kind } of indexedTableDescriptors()) {
                logs.push(...deleteMissingRows(target, table, desiredIdsByTable.get(table) ?? new Set(), source, kind))
              }
            }
            // The rebuild wrote the FTS tables row by row: merge their segments once (S21).
            optimizeReadModelFtsTables(db)
          })
          return logs
        },
      }
    },
    indexWorkspaceDelta(delta) {
      const root = delta.root ?? ''
      return db.transaction(() => {
        const logs = deleteRowsByPaths(target, root, delta.deletedPaths ?? [])
        if ((delta.objects ?? []).length > 0 || (delta.chats ?? []).length > 0) recordIndexedVault(target, root)
        for (const object of delta.objects ?? []) {
          const log = indexObjectRow(target, object, undefined)
          if (log) logs.push(log)
        }
        for (const chat of delta.chats ?? []) {
          const log = indexChatRow(target, chat, root)
          if (log) logs.push(log)
        }
        // A large delta fragments the FTS tables like a rebuild; a small one is left to FTS5's own merges.
        if ((delta.objects?.length ?? 0) + (delta.chats?.length ?? 0) + (delta.deletedPaths?.length ?? 0) >= ftsOptimizeDeltaRowThreshold) optimizeReadModelFtsTables(db)
        return logs
      })
    },
    upsertObjectEmbeddings(model, rows) {
      upsertObjectEmbeddings(target, model, rows)
    },
    pruneStaleObjectEmbeddings() {
      return pruneStaleObjectEmbeddings(target)
    },
    clearObjectEmbeddings() {
      clearObjectEmbeddings(target)
    },
  }
}

function objectKindFromId(id: string): ObjectKind | null {
  return objectKindForId(id)
}

/** Kind of an index table. An unknown table is null, never a task (KIND-3). */
export function kindFromTable(table: string): ObjectKind | 'chat' | null {
  return indexedTableDescriptorForTable(table)?.kind ?? null
}
