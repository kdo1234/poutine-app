import type { SqlConnection } from './sqlConnection'
import { sqlIdentifier, sqlScalarString } from './sqlConnection'
import { indexedCommitKey } from './indexState'
import { readModelFtsTables } from './schema'
import { sameVaultSql, vaultIdColumn, vaultScopeSql, type ReadModelDb, type VaultWriteDb } from './vaultScope'
import { logRuntimeError } from '../logger'

/**
 * The device index file's own bookkeeping, for its one owner (the Electron index service,
 * `electron/indexService/`): which root each vault is indexed from (`vaults`), each vault's
 * index version (bumped by every write batch that changed rows, so a client can tell its
 * cached answers are stale), WAL checkpoints, and read snapshots. The SQL lives here (READ-4),
 * the policy in the service.
 */

/** The root `vault_id` is indexed from, or null when the file holds no such vault. */
export function indexedVaultRoot(read: ReadModelDb): string | null {
  const vaults = vaultScopeSql(read.scope)
  const row = read.conn.get(`SELECT root_path FROM vaults WHERE ${vaults.sql} LIMIT 1`, vaults.params)
  return row ? sqlScalarString(row.root_path) : null
}

/** Every vault the file holds and its root (the file's registry: no vault scope applies). */
export function indexedVaultRoots(conn: SqlConnection): Array<{ vaultId: string; root: string }> {
  try {
    return conn.all('SELECT vault_id, root_path FROM vaults ORDER BY vault_id').map((row) => ({ vaultId: sqlScalarString(row.vault_id), root: sqlScalarString(row.root_path) }))
  } catch (error) {
    logRuntimeError('index.vault_roots_read_failed', error)
    return []
  }
}

/** Records (or moves) the root `target`'s vault is indexed from. */
export function setIndexedVaultRoot(target: VaultWriteDb, root: string) {
  target.conn.run('INSERT INTO vaults (vault_id, root_path) VALUES (?, ?) ON CONFLICT (vault_id) DO UPDATE SET root_path = excluded.root_path', [target.vaultId, root])
}

/** Forgets a vault the file no longer indexes: its `vaults` row and its index state (its rows are deleted first). */
export function forgetIndexedVault(target: VaultWriteDb) {
  target.conn.run('DELETE FROM index_state WHERE vault_id = ?', [target.vaultId])
  target.conn.run('DELETE FROM vaults WHERE vault_id = ?', [target.vaultId])
}

type VaultKeyedTable = { database: string; table: string; virtual: boolean }

/**
 * Every table holding a `vault_id` column, in the index file and every store attached to the
 * connection (`embeddings`; `usage` keys nothing by vault): read from the schema the file
 * installed, so a table the schema adds is never missed. FTS5 virtual tables are among them
 * (their shadow tables hold no `vault_id`).
 */
function vaultKeyedTables(conn: SqlConnection): VaultKeyedTable[] {
  const databases = conn.all('SELECT name FROM pragma_database_list WHERE name <> ? ORDER BY seq', ['temp']).map((row) => sqlScalarString(row.name))
  return databases.flatMap((database) => conn.all(`SELECT name, sql FROM ${sqlIdentifier(database)}.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`)
    .map((row) => ({ database, table: sqlScalarString(row.name), virtual: /^\s*CREATE\s+VIRTUAL\s+TABLE/iu.test(sqlScalarString(row.sql)) }))
    .filter(({ table }) => conn.all('SELECT name FROM pragma_table_info(?, ?)', [table, database]).some((column) => column.name === vaultIdColumn)))
}

function qualifiedTable({ database, table }: VaultKeyedTable) {
  return `${sqlIdentifier(database)}.${sqlIdentifier(table)}`
}

/** True when any table of the file or its attached stores holds a row of `vaultId` (FTS tables follow their owner rows). */
export function vaultHoldsRows(conn: SqlConnection, vaultId: string): boolean {
  return vaultKeyedTables(conn).some((table) => !table.virtual && conn.get(`SELECT 1 AS found FROM ${qualifiedTable(table)} WHERE ${sqlIdentifier(vaultIdColumn)} = ? LIMIT 1`, [vaultId]) !== undefined)
}

/**
 * Moves every row of vault `from` to vault `to` (which holds none): owner, join and mirror
 * tables, links and references, the people and team tables, `index_state` (the recorded
 * commit, the index version, built) and the `vaults` row, and the embeddings store. An
 * external-content FTS table reads `vault_id` from its owner row (unindexed: its full-text
 * index does not change); a standalone one holds the column itself and is updated. Inside the
 * caller's transaction. Throws on a virtual table the schema does not derive (nothing is
 * guessed).
 */
export function rekeyIndexedVault(conn: SqlConnection, from: string, to: string) {
  const fts = new Map(readModelFtsTables().map((table) => [table.tableName, table]))
  for (const table of vaultKeyedTables(conn)) {
    if (table.virtual) {
      const derived = fts.get(table.table)
      if (!derived) throw new Error(`The index holds a virtual table ${table.table} the read-model schema does not derive.`)
      if (derived.contentTable) continue
    }
    conn.run(`UPDATE ${qualifiedTable(table)} SET ${sqlIdentifier(vaultIdColumn)} = ? WHERE ${sqlIdentifier(vaultIdColumn)} = ?`, [to, from])
  }
}

const indexVersionKey = 'indexVersion'
const builtKey = 'built'

/**
 * Marks the vault's index built (inside a rebuild's or catch-up's batch): from now on its
 * rows answer reads. A vault the file holds but never finished building answers unavailable.
 */
export function markVaultBuilt(target: VaultWriteDb) {
  target.conn.run('INSERT OR REPLACE INTO index_state (vault_id, key, value) VALUES (?, ?, ?)', [target.vaultId, builtKey, '1'])
}

/** Every vault the file holds, its root and whether it was built (a build finished, or a commit is recorded). */
export function indexedVaultStates(conn: SqlConnection): Array<{ vaultId: string; root: string; built: boolean }> {
  try {
    return conn.all(`SELECT v.vault_id, v.root_path, EXISTS (SELECT 1 FROM index_state s WHERE ${sameVaultSql('s', 'v')} AND s.key IN (?, ?)) AS built FROM vaults v ORDER BY v.vault_id`, [builtKey, indexedCommitKey])
      .map((row) => ({ vaultId: sqlScalarString(row.vault_id), root: sqlScalarString(row.root_path), built: Number(row.built) === 1 }))
  } catch (error) {
    logRuntimeError('index.vault_states_read_failed', error)
    return []
  }
}

/** The vault's index version (0 before its first write). */
export function vaultIndexVersion(read: ReadModelDb): number {
  const vaults = vaultScopeSql(read.scope)
  const value = read.conn.get(`SELECT value FROM index_state WHERE ${vaults.sql} AND key = ?`, [...vaults.params, indexVersionKey])?.value
  const version = Number(value ?? 0)
  return Number.isFinite(version) ? version : 0
}

/** Bumps the vault's index version (inside the write batch's transaction) and returns it. */
export function bumpVaultIndexVersion(target: VaultWriteDb): number {
  const next = vaultIndexVersion({ conn: target.conn, scope: target.vaultId }) + 1
  target.conn.run('INSERT OR REPLACE INTO index_state (vault_id, key, value) VALUES (?, ?, ?)', [target.vaultId, indexVersionKey, String(next)])
  return next
}

export type WalCheckpointMode = 'PASSIVE' | 'RESTART' | 'TRUNCATE'

/**
 * Runs a WAL checkpoint. `log`: frames in the WAL; `checkpointed`: frames copied into the
 * database; `busy`: true when a reader or writer kept it from completing (RESTART and
 * TRUNCATE then leave the WAL as it was).
 */
export function walCheckpoint(conn: SqlConnection, mode: WalCheckpointMode): { busy: boolean; log: number; checkpointed: number } {
  const row = conn.get(`PRAGMA wal_checkpoint(${mode})`)
  return { busy: Number(row?.busy ?? 0) !== 0, log: Number(row?.log ?? 0), checkpointed: Number(row?.checkpointed ?? 0) }
}

/**
 * Runs `read` in one read transaction: every statement of one read-model operation sees the
 * same snapshot (a list page and its hydration), and the snapshot ends with the operation
 * (a reader never holds the WAL open between operations).
 */
export function inReadSnapshot<T>(conn: SqlConnection, read: () => T): T {
  conn.exec('BEGIN DEFERRED')
  try {
    return read()
  } finally {
    conn.exec('COMMIT')
  }
}
