import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { readModelKindConfigs } from './config'
import { ownerTableName } from './schema'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { taskRecordFixture } from '../../test/recordFixtures'
import { testReadModelDb } from '../../test/readModelTestDb'
import { indexMetadataCountRowsWhereEquals, indexMetadataTableCounts, indexMetadataTableNames } from './indexMetadata'
import type { SqlConnection } from './sqlConnection'
import { readModelDb } from './vaultScope'

const closed = () => { throw new Error('closed') }
/** A connection whose every statement fails (a closed or broken index). */
const unreadable = readModelDb({ run: closed, all: closed, get: closed, exec: closed, transaction: closed, close: () => {} } as SqlConnection, 'vault_test')

describe('persisted index diagnostics', () => {
  it('counts the read-model owner table of every configured kind, not a hand-written subset', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        taskRecordFixture({ id: 'task_counted' }),
        createBlankObjectRecord('team', { id: 'team_counted', name: 'Platform' }),
        createBlankObjectRecord('card', { id: 'card_counted', front: 'Q', back: 'A' }),
        createBlankObjectRecord('study', { id: 'study_counted', slug: 'counted' }),
      ],
    })

    const counts = indexMetadataTableCounts(testReadModelDb(index))

    expect(Object.keys(counts).sort()).toEqual(readModelKindConfigs.map((config) => ownerTableName(config.kind)).sort())
    expect(counts).toMatchObject({ task: 1, team: 1, card: 1, study: 1, project: 0, chats: 0 })
  })

  it('reports -1 for every table when the index cannot be read', () => {
    const counts = indexMetadataTableCounts(unreadable)
    expect(Object.values(counts).every((count) => count === -1)).toBe(true)
    expect(counts.task).toBe(-1)
  })
})

describe('index metadata reads (READ-4)', () => {
  it('lists tables and counts rows with quoted, escaped values; unknown is null', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_counted', name: "Call O'Brien" })] })
    expect(indexMetadataTableNames(testReadModelDb(index))).toContain(ownerTableName('task'))
    expect(indexMetadataCountRowsWhereEquals(testReadModelDb(index), ownerTableName('task'), 'name', "Call O'Brien")).toBe(1)
    expect(indexMetadataCountRowsWhereEquals(testReadModelDb(index), 'no_such_table', 'projectId', 'x')).toBeNull()
    expect(indexMetadataCountRowsWhereEquals(unreadable, 'tasks', 'projectId', 'x')).toBeNull()
    expect(indexMetadataTableNames(unreadable)).toEqual([])
  })
})

