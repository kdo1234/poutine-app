import { describe, expect, it } from 'vitest'
import { openNodeSqliteConnection } from './nodeSqliteConnection'
import { isSqlBlob, sqlIdentifier, sqlScalarString, tableColumnNames, tableExists, type SqlConnection } from './sqlConnection'

const backends: Array<[string, () => Promise<SqlConnection>]> = [
  ['node:sqlite', () => Promise.resolve(openNodeSqliteConnection())],
]

async function scratch(open: () => Promise<SqlConnection>) {
  const conn = await open()
  conn.exec('CREATE TABLE "scratch" ("id" TEXT PRIMARY KEY, "n" INTEGER, "blob" BLOB); CREATE INDEX "idx_scratch_n" ON "scratch" ("n");')
  conn.run('INSERT INTO "scratch" VALUES (?, ?, ?)', ['a', 1, null])
  conn.run('INSERT INTO "scratch" VALUES (?, ?, ?)', ['b', true, new Uint8Array([1, 2, 3])])
  return conn
}

describe.each(backends)('SqlConnection on %s', (_name, open) => {
  it('reads rows as column objects, binds booleans as integers and returns blobs', async () => {
    const conn = await scratch(open)
    expect(conn.all('SELECT "id", "n" FROM "scratch" ORDER BY "id"').map((row) => ({ ...row }))).toEqual([{ id: 'a', n: 1 }, { id: 'b', n: 1 }])
    expect(conn.get('SELECT "n" FROM "scratch" WHERE "id" = ?', ['missing'])).toBeUndefined()
    const blob = conn.get('SELECT "blob" FROM "scratch" WHERE "id" = ?', ['b'])?.blob
    expect(isSqlBlob(blob)).toBe(true)
    expect([...(blob as Uint8Array)]).toEqual([1, 2, 3])
    expect(sqlScalarString(blob)).toBe('[bytes:3]')
    expect(conn.get('INSERT INTO "scratch" ("id", "n") VALUES (?, ?) RETURNING "id"', ['c', 3])?.id).toBe('c')
  })

  it('trusts no schema: a view or trigger can\'t call functions with side effects (SEC-1)', async () => {
    const conn = await open()
    expect(Number(conn.get('PRAGMA trusted_schema')?.trusted_schema)).toBe(0)
  })

  it('commits a transaction, rolls back a failed one and nests as savepoints', async () => {
    const conn = await scratch(open)
    conn.transaction(() => conn.run('UPDATE "scratch" SET "n" = 10 WHERE "id" = ?', ['a']))
    expect(() => conn.transaction(() => {
      conn.run('UPDATE "scratch" SET "n" = 20 WHERE "id" = ?', ['a'])
      throw new Error('boom')
    })).toThrow('boom')
    expect(conn.get('SELECT "n" FROM "scratch" WHERE "id" = ?', ['a'])?.n).toBe(10)

    conn.transaction(() => {
      conn.run('UPDATE "scratch" SET "n" = 30 WHERE "id" = ?', ['a'])
      expect(() => conn.transaction(() => {
        conn.run('UPDATE "scratch" SET "n" = 40 WHERE "id" = ?', ['b'])
        throw new Error('inner')
      })).toThrow('inner')
      conn.transaction(() => conn.run('UPDATE "scratch" SET "n" = 50 WHERE "id" = ?', ['b']))
    })
    expect(conn.all('SELECT "id", "n" FROM "scratch" ORDER BY "id"').map((row) => ({ ...row }))).toEqual([{ id: 'a', n: 30 }, { id: 'b', n: 50 }])
  })

  it('answers schema questions', async () => {
    const conn = await scratch(open)
    expect(tableExists(conn, 'scratch')).toBe(true)
    expect(tableExists(conn, 'missing')).toBe(false)
    expect(tableColumnNames(conn, 'scratch')).toEqual(['id', 'n', 'blob'])
    expect(sqlIdentifier('we"ird')).toBe('"we""ird"')
  })
})
