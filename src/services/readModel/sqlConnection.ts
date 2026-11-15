/**
 * The one SQL surface the index and the read model are written against.
 *
 * Every index module (schema, object → rows extraction, list/search/lookup SQL) takes a
 * `SqlConnection`, never a backend's own database type. Two backends implement it:
 * - `nodeSqliteConnection.ts`: `node:sqlite` `DatabaseSync` (FTS5, WAL for file databases),
 *   the desktop device index service's backend (Electron utility process) and the tests';
 * - `src/services/deviceIndex/jscPlatform.ts`: the iOS device index owner's connections, the
 *   system SQLite through the owner's host functions (swift/PoutineIndexCore, PoutineSQLite).
 *
 * Parameters are positional `?` only. Rows come back as column → value objects. No custom
 * SQL functions exist: anything SQL compares that needs application logic (name folding)
 * is a column computed in TypeScript at index time, so a native backend needs no callback
 * into JS.
 */

/** How long every index connection waits on a lock before SQLITE_BUSY (`busy_timeout`), set once by
 *  the connection owners (openNodeSqliteConnection, the iOS host's sqlOpen), never per caller (CH5). */
export const sqliteBusyTimeoutMs = 5_000

export type SqlValue = string | number | bigint | Uint8Array | null
/** A bound parameter; booleans bind as 1/0. */
export type SqlParam = SqlValue | boolean
export type SqlRow = Record<string, SqlValue>

export interface SqlConnection {
  /** Runs one statement (no result rows). */
  run(sql: string, params?: readonly SqlParam[]): void
  /** Every result row of one statement. */
  all(sql: string, params?: readonly SqlParam[]): SqlRow[]
  /** The first result row of one statement, or undefined. */
  get(sql: string, params?: readonly SqlParam[]): SqlRow | undefined
  /** Runs a multi-statement script (DDL), no parameters. */
  exec(sql: string): void
  /**
   * Runs `fn` in a transaction and commits, or rolls back and rethrows. Nested calls run
   * as savepoints inside the outer transaction, so an inner failure rolls back only its own
   * writes when the caller catches it.
   */
  transaction<T>(fn: () => T): T
  close(): void
}

/** Binds booleans as SQLite integers (neither backend binds a JS boolean the same way). */
export function sqlParams(params: readonly SqlParam[] | undefined): SqlValue[] {
  if (!params) return []
  return params.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value === undefined ? null : value))
}

/**
 * The nested-safe `transaction` of a connection over its `exec`: depth 0 is
 * `BEGIN IMMEDIATE … COMMIT`, deeper calls are `SAVEPOINT … RELEASE`.
 */
export function nestedTransactionRunner(exec: (sql: string) => void): SqlConnection['transaction'] {
  let depth = 0
  return <T>(fn: () => T): T => {
    const savepoint = depth > 0 ? `poutine_sp_${depth}` : null
    exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE')
    depth += 1
    try {
      const result = fn()
      depth -= 1
      exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT')
      return result
    } catch (error) {
      depth -= 1
      try {
        exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK')
      } catch {
        // best-effort: SQLite already rolled the transaction back and the original error stands
      }
      throw error
    }
  }
}

/** Quotes a table/column name as a SQLite identifier. */
export function sqlIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}

/**
 * The connection's tables and views (name → DDL), read once and cached per connection (PF13):
 * kind probes (`tableExists`, `ftsTableMode`) are map lookups, never a `sqlite_master` scan
 * each. The cache follows `PRAGMA schema_version`, so DDL on the connection (or by another
 * connection on the same file) is seen; inside `withSchemaSnapshot` it is not rechecked.
 */
type SchemaCache = { version: number; tables: ReadonlyMap<string, string>; pinned: number }
const schemaCaches = new WeakMap<SqlConnection, SchemaCache>()

function schemaVersion(conn: SqlConnection) {
  const row = conn.get('PRAGMA schema_version')
  return Number(row ? Object.values(row)[0] : 0)
}

function schemaTables(conn: SqlConnection): ReadonlyMap<string, string> {
  const cached = schemaCaches.get(conn)
  if (cached?.pinned) return cached.tables
  const version = schemaVersion(conn)
  if (cached && cached.version === version) return cached.tables
  const tables = new Map(conn.all('SELECT name, sql FROM sqlite_master WHERE type IN (\'table\', \'view\')').map((row) => [sqlScalarString(row.name), sqlScalarString(row.sql)]))
  schemaCaches.set(conn, { version, tables, pinned: 0 })
  return tables
}

/** Runs `fn` with the connection's schema read once: every probe inside it uses that one snapshot (one read's kinds, PF13). */
export function withSchemaSnapshot<T>(conn: SqlConnection, fn: () => T): T {
  schemaTables(conn)
  const cache = schemaCaches.get(conn)!
  cache.pinned += 1
  try {
    return fn()
  } finally {
    cache.pinned -= 1
  }
}

/** SQLITE_CORRUPT, the primary result code of every corrupt-database error (SQLITE_CORRUPT_VTAB is 267). */
const SQLITE_CORRUPT = 11

/**
 * The SQLite extended result code a statement failed with: `errcode`, set by node:sqlite on
 * desktop and by the iOS index host (swift/PoutineIndexCore IndexEngineContext) alike; null for
 * any other error.
 */
function sqliteErrorCode(error: unknown): number | null {
  const errcode = error instanceof Error ? (error as Error & { errcode?: unknown }).errcode : undefined
  return typeof errcode === 'number' ? errcode : null
}

/** True when `error` is SQLite's corrupt-database error in any extended form. */
export function isSqliteCorruptError(error: unknown): boolean {
  const code = sqliteErrorCode(error)
  return code !== null && (code & 0xff) === SQLITE_CORRUPT
}

/** True when a table or view named `tableName` exists. */
export function tableExists(conn: SqlConnection, tableName: string): boolean {
  return schemaTables(conn).has(tableName)
}

/**
 * How `tableName` (a kind's FTS table) is stored on this connection: `external` (FTS5 over the
 * owner table's text), `fts5` (FTS5 holding its own text), or null when it does not exist.
 */
export type FtsTableMode = 'external' | 'fts5'

export function ftsTableMode(conn: SqlConnection, tableName: string): FtsTableMode | null {
  const ddl = schemaTables(conn).get(tableName)
  if (ddl === undefined) return null
  const sql = ddl.toLowerCase()
  if (!sql.includes('using fts5')) return null
  return sql.includes('content=') ? 'external' : 'fts5'
}

/** The column names of `tableName`, in order ([] when it does not exist). */
export function tableColumnNames(conn: SqlConnection, tableName: string): string[] {
  return conn.all(`PRAGMA table_info(${sqlIdentifier(tableName)})`).map((row) => String(row.name))
}

/**
 * Whether a SQL value is a BLOB. Checked by tag, not `instanceof`: node:sqlite returns the
 * Node realm's Uint8Array, which is not the page realm's (jsdom tests, Electron renderers).
 */
export function isSqlBlob(value: unknown): value is Uint8Array {
  return Object.prototype.toString.call(value) === '[object Uint8Array]'
}

/** A SQL scalar as text: NULL → '', blobs → `[bytes:N]`. */
export function sqlScalarString(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (isSqlBlob(value)) return `[bytes:${value.byteLength}]`
  return ''
}
