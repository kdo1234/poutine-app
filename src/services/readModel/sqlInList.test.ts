import { describe, expect, it } from 'vitest'
import type { SqlConnection, SqlParam } from './sqlConnection'
import { placeholders, sqlInClause, sqlInList, sqlInListChunk, sqlInListChunks } from './sqlInList'

/** A connection that answers each statement with its bound ids as rows, and records every statement. */
function recordingConnection() {
  const statements: Array<{ sql: string; params: readonly SqlParam[] }> = []
  const conn = {
    all(sql: string, params: readonly SqlParam[] = []) {
      statements.push({ sql, params })
      return params.filter((param) => typeof param === 'string' && param.startsWith('id_')).map((id) => ({ id }))
    },
  } as unknown as SqlConnection
  return { conn, statements }
}

describe('sqlInList (PF3: the one owner of id lists)', () => {
  it('binds an id list of any length in chunks under SQLite\'s variable limit, in order, with the statement\'s own params around each chunk', () => {
    const { conn, statements } = recordingConnection()
    const ids = Array.from({ length: 40_000 }, (_, index) => `id_${String(index).padStart(5, '0')}`)
    const rows = sqlInList(conn, 'SELECT id FROM t WHERE vault_id = ? AND id', ids, { params: ['vault_a'], suffix: ' ORDER BY id LIMIT ?', suffixParams: [5] })

    expect(statements).toHaveLength(Math.ceil(40_000 / sqlInListChunk))
    for (const statement of statements) {
      expect(statement.params.length).toBeLessThanOrEqual(sqlInListChunk + 2)
      expect(statement.params[0]).toBe('vault_a')
      expect(statement.params.at(-1)).toBe(5)
      expect(statement.sql).toMatch(/^SELECT id FROM t WHERE vault_id = \? AND id IN \((?:\?, )*\?\) ORDER BY id LIMIT \?$/u)
    }
    expect(rows.map((row) => row.id)).toEqual(ids)
  })

  it('splits values in order and writes a bounded placeholder list', () => {
    expect(sqlInListChunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(sqlInListChunks([], 2)).toEqual([])
    expect(placeholders(['a', 'b', 'c'])).toBe('?, ?, ?')
  })

  it('builds one IN clause, ORs chunks past the variable cap, and matches nothing for an empty list', () => {
    expect(sqlInClause('t."projectId"', [])).toEqual({ sql: '0', params: [] })
    expect(sqlInClause('t."projectId"', ['a', 'b'])).toEqual({
      sql: 't."projectId" IN (?, ?)',
      params: ['a', 'b'],
    })
    const ids = Array.from({ length: sqlInListChunk + 1 }, (_, index) => `id_${index}`)
    const clause = sqlInClause('t."projectId"', ids)
    expect(clause.sql.startsWith('(t."projectId" IN (')).toBe(true)
    expect(clause.sql).toContain(' OR ')
    expect(clause.params).toEqual(ids)
    const placeholdersInSql = clause.sql.match(/\?/g) ?? []
    expect(placeholdersInSql).toHaveLength(ids.length)
  })
})
