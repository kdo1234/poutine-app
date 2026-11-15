import { describe, expect, it, vi } from 'vitest'
import { noteRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { openNodeSqliteConnection } from './nodeSqliteConnection'
import { queryGlobalSearchRowsFromDb } from './queries'
import { readModelAllFtsTableNames } from './schema'

// S21: a full rebuild writes every FTS table row by row; its finish merges each table's
// segments once (FTS5 `optimize`), and search answers the same afterwards.
describe('FTS optimize after a rebuild', () => {
  it('optimizes every FTS table once when a rebuild finishes, and search still finds the rows', () => {
    const conn = openNodeSqliteConnection()
    const index = nodeTestIndex({ conn })
    const exec = vi.spyOn(conn, 'exec')
    const rebuild = index.startRebuild('/vault')
    for (let batch = 0; batch < 3; batch += 1) {
      rebuild.add([
        taskRecordFixture({ id: `task_${batch}`, name: `Plan the offsite ${batch}` }),
        noteRecordFixture({ id: `note_${batch}`, body: `Offsite agenda ${batch}` }),
      ] as never, [])
    }
    rebuild.finish({ pruneMissing: true })
    const optimized = exec.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("VALUES('optimize')"))
    expect(optimized.map((sql) => /^INSERT INTO "([^"]+)"/u.exec(sql)?.[1]).sort()).toEqual([...readModelAllFtsTableNames()].sort())
    const rows = queryGlobalSearchRowsFromDb(testReadModelDb(index), 'offsite', { limit: 20 })
    expect(rows.map((row) => row.id).sort()).toEqual(['note_0', 'note_1', 'note_2', 'task_0', 'task_1', 'task_2'])
  })

  it('optimizes after a full indexWorkspace and after a large delta, not after a small one', () => {
    const conn = openNodeSqliteConnection()
    const index = nodeTestIndex({ conn })
    const exec = vi.spyOn(conn, 'exec')
    const optimizeCalls = () => exec.mock.calls.filter(([sql]) => sql.includes("VALUES('optimize')")).length
    const tables = [...readModelAllFtsTableNames()].length
    index.indexWorkspace([], [], [taskRecordFixture({ id: 'task_a' })] as never, '/vault')
    expect(optimizeCalls()).toBe(tables)
    index.indexWorkspaceDelta({ root: '/vault', objects: [taskRecordFixture({ id: 'task_b' })] as never })
    expect(optimizeCalls()).toBe(tables)
    const many = Array.from({ length: 200 }, (_, n) => taskRecordFixture({ id: `task_m${n}` }))
    index.indexWorkspaceDelta({ root: '/vault', objects: many as never })
    expect(optimizeCalls()).toBe(tables * 2)
  })
})
