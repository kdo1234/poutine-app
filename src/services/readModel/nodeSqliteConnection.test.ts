// @vitest-environment node
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../test/tempDirs'
import { openNodeSqliteConnection } from './nodeSqliteConnection'
import { sqliteBusyTimeoutMs } from './sqlConnection'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const tempDirs = useTempDirs('poutine-')

describe('openNodeSqliteConnection', () => {
  it('opens a writable index file in WAL with secure_delete on, so deleted text is zeroed (PV11)', () => {
    const conn = openNodeSqliteConnection(join(tempDirs.make('poutine-sqlite-'), 'index.sqlite'))
    try {
      expect(conn.all('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }])
      expect(conn.all('PRAGMA secure_delete')).toEqual([{ secure_delete: 1 }])
    } finally {
      conn.close()
    }
  })

  it('sets the lock wait on every file connection, writer and reader, with no option from the caller (CH5)', () => {
    const path = join(tempDirs.make('poutine-sqlite-'), 'index.sqlite')
    const writer = openNodeSqliteConnection(path)
    const reader = openNodeSqliteConnection(path, { readOnly: true })
    try {
      expect(writer.all('PRAGMA busy_timeout')).toEqual([{ timeout: sqliteBusyTimeoutMs }])
      expect(reader.all('PRAGMA busy_timeout')).toEqual([{ timeout: sqliteBusyTimeoutMs }])
    } finally {
      reader.close()
      writer.close()
    }
  })

  it('runs a write after an FTS5 contentless delete, whose tombstone rowid is above 2^53 (node >= 26.8 throws on it as a number)', () => {
    const conn = openNodeSqliteConnection()
    try {
      conn.exec("CREATE VIRTUAL TABLE words USING fts5(word, content='', contentless_delete=1); CREATE TABLE vaults (id TEXT PRIMARY KEY, root TEXT)")
      conn.run('INSERT INTO vaults (id, root) VALUES (?, ?)', ['vault_a', '/a'])
      // 16 one-row segments: FTS5 merges them into one, so a delete there writes a tombstone page.
      for (let rowid = 1; rowid <= 16; rowid += 1) conn.run('INSERT INTO words (rowid, word) VALUES (?, ?)', [rowid, `word${rowid}`])
      conn.transaction(() => {
        conn.run('DELETE FROM words WHERE rowid = ?', [1])
        conn.run('DELETE FROM words WHERE rowid = ?', [2])
        // The tombstone page went into words_data at ((segment + 2^16) << 37): the connection's last insert rowid.
        const lastRowid = conn.get('SELECT CAST(last_insert_rowid() AS TEXT) AS "rowid"')?.rowid
        expect(BigInt(String(lastRowid))).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER))
        conn.run('DELETE FROM words WHERE rowid = ?', [3])
        conn.run('INSERT INTO vaults (id, root) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET root = excluded.root', ['vault_a', '/b'])
      })
      expect(conn.get('SELECT COUNT(*) AS "count" FROM words WHERE words MATCH ?', ['word1 OR word2 OR word3 OR word4'])).toEqual({ count: 1 })
      expect(conn.all('SELECT id, root FROM vaults')).toEqual([{ id: 'vault_a', root: '/b' }])
    } finally {
      conn.close()
    }
  })
})
