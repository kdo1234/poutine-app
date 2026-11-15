import { openNodeSqliteConnection } from '../services/readModel/nodeSqliteConnection'
import { deriveKindSchema } from '../services/readModel/schema'
import type { ReadModelListKind } from '../services/readModel/types'
import type { SqlConnection, SqlParam, SqlRow } from '../services/readModel/sqlConnection'
import type { ReadModelDb, VaultWriteDb } from '../services/readModel/vaultScope'
import type { PoutineIndex } from '../services/sqliteIndex'
import { openTestIndex } from './nodeSqliteIndex'

/** The vault a test index binds to unless the test names one. */
export const testVaultId = 'vault_test'

/**
 * A read-model test index on node:sqlite (in-memory, FTS5), the device index owners' engine:
 * what read-model tests run against (nodeSqliteIndex.ts; its writes reach the in-process
 * transport's change events).
 */
export function nodeTestIndex(options: { vaultId?: string; conn?: SqlConnection } = {}): PoutineIndex {
  return openTestIndex(options.conn ?? openNodeSqliteConnection(), { vaultId: options.vaultId ?? testVaultId })
}

/**
 * One object a test hands to read-model functions and to raw SQL alike: the index's
 * connection (run/all/get/exec) that is also its vault's read scope and write target.
 */
export type TestReadModelDb = SqlConnection & ReadModelDb & VaultWriteDb

export function testReadModelDb(index: Pick<PoutineIndex, 'db' | 'vaultId'>, vaultId: string = index.vaultId): TestReadModelDb {
  const conn = index.db
  return {
    run: (sql, params) => conn.run(sql, params),
    all: (sql, params) => conn.all(sql, params),
    get: (sql, params) => conn.get(sql, params),
    exec: (sql) => conn.exec(sql),
    transaction: (fn) => conn.transaction(fn),
    close: () => conn.close(),
    conn,
    scope: vaultId,
    vaultId,
  }
}

/**
 * Removes `id`'s entry from its kind's FTS index while its owner row stays (FTS5 'delete'
 * with the row's current text): a search that still finds it did not go through the FTS
 * table. The FTS tables are external-content over the owner rows, so hiding the owner's
 * text no longer tells the two apart.
 */
export function dropFtsIndexEntry(db: Pick<SqlConnection, 'run'>, kind: ReadModelListKind, id: string) {
  const fts = `"${kind}_fts"`
  const list = (deriveKindSchema(kind).fts?.columns ?? []).map((column) => `"${column}"`).join(', ')
  db.run(`INSERT INTO ${fts} (${fts}, rowid, "vault_id", "id", ${list}) SELECT 'delete', "index_rowid", "vault_id", "id", ${list} FROM "${kind}" WHERE "id" = ?`, [id])
  // The word index answers the same text: its entry goes too, so only the owner row is left.
  db.run(`DELETE FROM "search_words" WHERE rowid IN (SELECT "rowid" FROM "search_words_key" WHERE "kind" = ? AND "id" = ?)`, [kind, id])
}

/** A connection that records the SQL of every statement it runs (tests of what a read executes). */
export function recordingConnection(conn: SqlConnection = openNodeSqliteConnection()) {
  const statements: Array<{ sql: string; params: readonly SqlParam[] }> = []
  let recording = true
  const record = (sql: string, params: readonly SqlParam[] = []) => {
    if (recording) statements.push({ sql, params })
  }
  const recorded: SqlConnection = {
    run: (sql, params) => { record(sql, params); conn.run(sql, params) },
    all: (sql, params) => { record(sql, params); return conn.all(sql, params) },
    get: (sql, params) => { record(sql, params); return conn.get(sql, params) },
    exec: (sql) => { record(sql); conn.exec(sql) },
    transaction: (fn) => conn.transaction(fn),
    close: () => conn.close(),
  }
  return {
    conn: recorded,
    statements,
    /** Runs `fn` and returns the statements it ran. */
    during(fn: () => void) {
      const start = statements.length
      fn()
      return statements.slice(start)
    },
    pause() { recording = false },
    resume() { recording = true },
  }
}

/** Rows of a raw SQL read, as plain objects (node:sqlite rows have a null prototype). */
export function sqlRows(conn: Pick<SqlConnection, 'all'>, sql: string, params?: readonly SqlParam[]): SqlRow[] {
  return conn.all(sql, params).map((row) => ({ ...row }))
}
