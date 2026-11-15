import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { boundedCache } from '../../domain/boundedCache'
import { nestedTransactionRunner, sqliteBusyTimeoutMs, sqlParams, type SqlConnection } from './sqlConnection'

export type NodeSqliteConnectionOptions = {
  /** A reader: the file is opened read-only (it must already exist, in WAL). */
  readOnly?: boolean
  /**
   * Leave the WAL to SQLite's automatic checkpoints (default). The device index service's
   * writer turns them off: its dispatcher owns checkpoints (a continuous read load starves
   * the automatic ones, so the WAL never resets).
   */
  autoCheckpoint?: boolean
}

/**
 * `SqlConnection` over `node:sqlite` (`DatabaseSync`: SQLite with FTS5). A file database
 * runs in WAL with `synchronous=NORMAL`; `':memory:'` (the default) is a private in-memory
 * database. Prepared statements are cached per SQL text (the schema is installed once per
 * database, so a cached statement is never invalidated by DDL in normal operation).
 *
 * Node-only: never import this from renderer, worker or web-view code.
 */
export function openNodeSqliteConnection(path = ':memory:', options: NodeSqliteConnectionOptions = {}): SqlConnection {
  const file = path !== ':memory:' && path !== ''
  const db = new DatabaseSync(path, options.readOnly ? { readOnly: true } : {})
  // SEC-1: no schema object (a view, a trigger) may call a function with side effects.
  db.exec('PRAGMA trusted_schema = OFF')
  // CH5: the one place a Node connection's lock wait is set.
  if (file) db.exec(`PRAGMA busy_timeout = ${sqliteBusyTimeoutMs}`)
  if (file && !options.readOnly) {
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    // PV11: a deleted note's text is zeroed, not left in free pages (the index duplicates vault text).
    db.exec('PRAGMA secure_delete = ON')
    if (options.autoCheckpoint === false) db.exec('PRAGMA wal_autocheckpoint = 0')
  }
  const statements = statementCache(db)
  // `run()` reports the connection's `last_insert_rowid`, whatever the statement: after an FTS5
  // `contentless_delete` delete it is a tombstone page's `%_data` rowid (`(segment + 2^16) << 37`,
  // above 2^53), and node >= 26.8 throws ERR_OUT_OF_RANGE on it as a number (#65178). We discard
  // the result, so a write statement reads it as a BigInt: exact, and never a throw.
  const writeStatements = statementCache(db, (statement) => statement.setReadBigInts(true))
  const exec = (sql: string) => db.exec(sql)
  return {
    run(sql, params) {
      writeStatements(sql).run(...sqlParams(params))
    },
    all(sql, params) {
      return statements(sql).all(...sqlParams(params))
    },
    get(sql, params) {
      return statements(sql).get(...sqlParams(params))
    },
    exec,
    transaction: nestedTransactionRunner(exec),
    close() {
      statements.clear()
      writeStatements.clear()
      if (db.isOpen) db.close()
    },
  }
}

const maxCachedStatements = 512

/** Prepared statements cached per SQL text (least recently used past `maxCachedStatements`), each set up by `configure`. */
function statementCache(db: DatabaseSync, configure: (statement: StatementSync) => void = () => {}) {
  const statements = boundedCache<string, StatementSync>(maxCachedStatements)
  const prepared = (sql: string) => {
    const cached = statements.get(sql)
    if (cached) return cached
    const statement = db.prepare(sql)
    configure(statement)
    statements.set(sql, statement)
    return statement
  }
  return Object.assign(prepared, { clear: () => statements.clear() })
}
