/**
 * A session read over several vaults on the device index (READ-6, READ-7): every vault's rows
 * are in one database, so `listRows` and `globalSearchRows` over a vault set are ONE SQL query
 * (ORDER BY / LIMIT across the vaults, rows tagged with their vault) — no JavaScript merge.
 * The answers are snapshots of the rows the per-vault merge (the old in-window path) returned
 * for the same reads: the same rows in the same order, ties in the vaults' mount order, and
 * "my tasks" naming each vault's own current user (READ-1).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { noteRecordFixture, personRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { openNodeSqliteConnection } from './nodeSqliteConnection'
import { installPoutineIndexSchema, openPoutineIndex } from '../sqliteIndex'
import { runReadModelOp } from './client/ops'
import { readModelDb } from './vaultScope'
import type { ListQueryInput, ReadModelListKind } from './types'
import type { WorkspaceObject } from '../../domain/types'

const vaults = ['vault_personal', 'vault_shared'] as const

function deviceIndex(seed: Record<(typeof vaults)[number], WorkspaceObject[]>) {
  const conn = openNodeSqliteConnection()
  installPoutineIndexSchema(conn)
  for (const vaultId of vaults) openPoutineIndex(conn, { vaultId, schemaInstalled: true }).indexWorkspace([], [], seed[vaultId], `/vaults/${vaultId}`)
  return conn
}

const at = (day: number) => `2026-06-${String(day).padStart(2, '0')}T10:00:00.000Z`

function seeded() {
  return deviceIndex({
    vault_personal: [
      taskRecordFixture({ id: 'task_a', name: 'Water plants', updatedAt: at(1) }),
      taskRecordFixture({ id: 'task_b', name: 'Review sync budget', updatedAt: at(3), pinned: true }),
      // The same id in both vaults (a copied vault keeps its ids), tying on every sort term.
      taskRecordFixture({ id: 'task_same', name: 'Same task', updatedAt: at(5) }),
      taskRecordFixture({ id: 'task_mine', name: 'Mine at home', updatedAt: at(6), assignees: ['person_me_home'] }),
      noteRecordFixture({ id: 'note_home', body: 'Sync notes from home', updatedAt: at(2) }),
      personRecordFixture({ id: 'person_me_home', firstName: 'Riley', lastName: 'Sample' }),
    ],
    vault_shared: [
      taskRecordFixture({ id: 'task_c', name: 'Ship sync milestone', updatedAt: at(2) }),
      taskRecordFixture({ id: 'task_d', name: 'Draft sync report', updatedAt: at(4) }),
      taskRecordFixture({ id: 'task_same', name: 'Same task', updatedAt: at(5) }),
      taskRecordFixture({ id: 'task_mine_work', name: 'Mine at work', updatedAt: at(7), assignees: ['person_me_work'] }),
      taskRecordFixture({ id: 'task_other', name: 'Someone else', updatedAt: at(8), assignees: ['person_me_home'] }),
      personRecordFixture({ id: 'person_me_work', firstName: 'Casey', lastName: 'Sample' }),
      personRecordFixture({ id: 'person_me_home', firstName: 'Morgan', lastName: 'Example' }),
    ],
  })
}

const keys = (rows: ReadonlyArray<{ id: string; vaultId?: string }>) => rows.map((row) => `${row.vaultId}:${row.id}`)

describe('session reads over the device index are one SQL query', () => {
  // The tests that use the seeded index only read it (listRows, globalSearchRows), so one seed serves them all.
  let shared: ReturnType<typeof seeded>
  beforeAll(() => {
    shared = seeded()
  })

  const inputs: Array<ListQueryInput<ReadModelListKind>> = [
    { kind: 'task', page: { limit: 50, offset: 0 } },
    { kind: 'task', page: { limit: 3, offset: 0 } },
    { kind: 'task', page: { limit: 3, offset: 3 } },
    { kind: 'task', search: 'sync', page: { limit: 50, offset: 0 } },
    { kind: 'task', sort: [{ field: 'name', direction: 'asc' }], page: { limit: 50, offset: 0 } },
    { kind: 'note', page: { limit: 50, offset: 0 } },
  ]

  it.each(inputs.map((input) => [JSON.stringify(input), input] as const))('lists %s in the merge\'s order, rows tagged with their vault', (_label, input) => {
    const conn = shared
    const sql = runReadModelOp('listRows', readModelDb(conn, [...vaults]), { input })
    expect({ rows: keys(sql.rows), totalCount: sql.totalCount }).toMatchSnapshot()
    expect(sql.rows.every((row) => typeof (row as { vaultId?: string }).vaultId === 'string')).toBe(true)
  })

  it('keeps rows that tie on every term in mount order (the primary first)', () => {
    const conn = shared
    const ids = keys(runReadModelOp('listRows', readModelDb(conn, [...vaults]), { input: { kind: 'task', page: { limit: 50, offset: 0 } } }).rows)
    expect(ids.indexOf('vault_personal:task_same')).toBe(ids.indexOf('vault_shared:task_same') - 1)
    const reversed = keys(runReadModelOp('listRows', readModelDb(conn, [...vaults].reverse()), { input: { kind: 'task', page: { limit: 50, offset: 0 } } }).rows)
    expect(reversed.indexOf('vault_shared:task_same')).toBe(reversed.indexOf('vault_personal:task_same') - 1)
  })

  it('answers "my tasks" with each vault\'s own current user, as the merge did', () => {
    const conn = shared
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { assigneeId: 'person_me_home', currentUserId: 'person_me_home' }, page: { limit: 50, offset: 0 } }
    const sql = runReadModelOp('listRows', readModelDb(conn, [...vaults]), { input: { ...input, filters: { ...input.filters, vaultCurrentUserIds: { vault_shared: 'person_me_work' } } } })
    expect(keys(sql.rows)).toMatchSnapshot()
    expect(keys(sql.rows)).toContain('vault_shared:task_mine_work')
    expect(keys(sql.rows)).not.toContain('vault_shared:task_other')
  })

  it('answers "my tasks" with no rows from a vault that has no current user, never the primary\'s person id there', () => {
    const conn = shared
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { assigneeId: 'person_me_home', currentUserId: 'person_me_home' }, page: { limit: 50, offset: 0 } }
    const sql = runReadModelOp('listRows', readModelDb(conn, [...vaults]), { input: { ...input, filters: { ...input.filters, vaultCurrentUserIds: { vault_shared: '' } } } })
    // vault_shared holds a person under the primary's id: without a current user of its own, none of its tasks is "mine".
    expect(keys(sql.rows)).toContain('vault_personal:task_mine')
    expect(keys(sql.rows).filter((key) => key.startsWith('vault_shared:'))).toEqual([])
  })

  it('searches every vault in one query, in the merge\'s order', () => {
    const conn = shared
    for (const options of [{ limit: 50 }, { limit: 2 }, { limit: 2, offset: 2 }, { limit: 50, sort: 'created' as const, direction: 'asc' as const }]) {
      const sql = runReadModelOp('globalSearchRows', readModelDb(conn, [...vaults]), { query: 'sync', options })
      expect(keys(sql), JSON.stringify(options)).toMatchSnapshot()
    }
  })

  it('pages a multi-vault search exactly as the unbounded union would, ties cut in mount order', () => {
    const conn = shared
    let compared = 0
    for (const order of [[...vaults], [...vaults].reverse()]) {
      const db = readModelDb(conn, order)
      for (const query of ['sync', 'same', 'mine', 'task', '', 'riley']) {
        for (const options of [{ limit: 1 }, { limit: 2, offset: 1 }, { limit: 3, offset: 3 }, { limit: 1, offset: 1, kinds: ['task' as const] }, { limit: 2, sort: 'created' as const, direction: 'asc' as const, archive: 'withArchived' as const }]) {
          const everything = runReadModelOp('globalSearchRows', db, { query, options: { ...options, limit: 100000, offset: 0 } })
          const offset = options.offset ?? 0
          const expected = everything.slice(offset, offset + options.limit)
          expect(keys(runReadModelOp('globalSearchRows', db, { query, options })), `${order[0]} "${query}" ${JSON.stringify(options)}`).toEqual(keys(expected))
          compared += expected.length
        }
      }
    }
    expect(compared).toBeGreaterThan(40)
  })

  it('leaves a one-vault read untagged', () => {
    const conn = shared
    const rows = runReadModelOp('listRows', readModelDb(conn, 'vault_personal'), { input: { kind: 'task', page: { limit: 50, offset: 0 } } }).rows
    expect(rows.some((row) => 'vaultId' in row)).toBe(false)
  })

  it('fills a large first page from every vault in one query (no per-vault page cap)', () => {
    const many = (vaultTag: string, count: number) => Array.from({ length: count }, (_, index) => taskRecordFixture({ id: `task_${vaultTag}_${String(index).padStart(3, '0')}`, name: `Bulk ${vaultTag} ${index}`, updatedAt: `2026-09-10T09:${String(index % 60).padStart(2, '0')}:00.000Z` }))
    const conn = deviceIndex({ vault_personal: many('home', 5), vault_shared: many('work', 300) })
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 250, offset: 0 } }
    const sql = runReadModelOp('listRows', readModelDb(conn, [...vaults]), { input })
    expect(sql.rows).toHaveLength(250)
    expect(sql.totalCount).toBe(305)
    // Exactly the list order across both vaults (updatedAt descending, then id, then mount order).
    const expected = [...sql.rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    expect(keys(sql.rows)).toEqual(keys(expected))
    expect(new Set(keys(sql.rows)).size).toBe(250)
  })
})
