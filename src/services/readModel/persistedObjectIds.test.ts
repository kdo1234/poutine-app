import { describe, expect, it, vi } from 'vitest'
import { readablePersistedObjectIdsFromDb, upsertReadModelRows } from './index'
import { readModelIdsForKindFromDb } from './persistedObjectIds'
import type { SqlConnection, SqlParam, SqlRow } from './sqlConnection'
import { readModelDb } from './vaultScope'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { taskRecord, noteRecord, projectRecord, personRecord, transcriptRecord, sourceRecord, paperRecord } from '../../test/recordFixtures'

/** `conn` with `all` replaced (a table that fails, or rows the index would not normally hold). */
function withAll(conn: SqlConnection, all: (sql: string, params?: readonly SqlParam[]) => SqlRow[]): SqlConnection {
  return { run: (sql, params) => conn.run(sql, params), all, get: (sql, params) => conn.get(sql, params), exec: (sql) => conn.exec(sql), transaction: (fn) => conn.transaction(fn), close: () => conn.close() }
}

describe('readablePersistedObjectIdsFromDb', () => {
  it('reads persisted object ids from runtime-configured read-model owner tables without hydrating objects', async () => {
    const index = nodeTestIndex()
    upsertReadModelRows(testReadModelDb(index), 'task', taskRecord({ id: 'task_1', name: 'Task', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'task/task_1.toml')
    upsertReadModelRows(testReadModelDb(index), 'note', noteRecord({ id: 'note_1', body: 'Note', people: [], createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'note/note_1.toml')
    upsertReadModelRows(testReadModelDb(index), 'project', projectRecord({ id: 'project_1', name: 'Project', description: '', members: [], createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'project/project_1.toml')
    upsertReadModelRows(testReadModelDb(index), 'person', personRecord({ id: 'person_1', firstName: 'Alex', lastName: 'Example', createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'person/person_1.toml')
    upsertReadModelRows(testReadModelDb(index), 'transcript', transcriptRecord({ id: 'transcript_1', name: 'Transcript', transcript: 'Words', taskSuggestions: [], participants: [], createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'transcript/transcript_1.toml')
    upsertReadModelRows(testReadModelDb(index), 'source', sourceRecord({ id: 'source_1', name: 'Source', mediaType: 'text', uri: 'file:///doc', pinned: false, archived: false, createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'source/source_1.toml')
    upsertReadModelRows(testReadModelDb(index), 'paper', paperRecord({ id: 'paper_1', name: 'Paper', participants: [], rows: [], createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'paper/paper_1.toml')
    index.db.run('INSERT INTO "chats" ("vault_id", "id", "name", "updatedAt", "path", "messageText", "messageCount") VALUES (\'vault_test\', ?, ?, ?, ?, ?, ?)', [
      'chat_1',
      'Chat',
      '2026-06-27T00:00:00.000Z',
      'chat/chat_1.json',
      'hello',
      1,
    ])
    const ids = readablePersistedObjectIdsFromDb(testReadModelDb(index)) ?? []

    expect([...ids].sort()).toEqual([
      'note_1',
      'paper_1',
      'person_1',
      'project_1',
      'source_1',
      'task_1',
      'transcript_1',
    ])
    expect(ids).not.toContain('chat_1')
  })

  it('returns best-effort ids when one configured table is unavailable', () => {
    const index = nodeTestIndex()
    const all = vi.fn((query: string) => {
      if (query.includes('"note"')) throw new Error('missing note table')
      return [{ id: query.includes('"task"') ? 'task_1' : 'shared_1' }]
    })

    expect(readablePersistedObjectIdsFromDb(readModelDb(withAll(index.db, all), index.vaultId))).toContain('task_1')
    expect(all).toHaveBeenCalled()
  })
})















// Mutation-testing gaps (npm run test:mutation -- --only index-guards).
describe('readablePersistedObjectIdsFromDb / readModelIdsForKindFromDb', () => {
  it('keeps only non-empty string ids from a kind table', () => {
    const index = nodeTestIndex()
    const all = vi.fn(() => [{ id: 'task_1' }, { id: '' }, { id: 7 }, { id: null }, { id: 'task_2' }])
    expect(readModelIdsForKindFromDb(readModelDb(withAll(index.db, all), index.vaultId), 'task')).toEqual(['task_1', 'task_2'])
  })

  it('throws when a kind table cannot be read, so a broken index is not an empty one', () => {
    const index = nodeTestIndex()
    const all = vi.fn(() => { throw new Error('malformed') })
    expect(() => readModelIdsForKindFromDb(readModelDb(withAll(index.db, all), index.vaultId), 'task')).toThrow('malformed')
  })

  it('tells an unreadable index (null) from an empty one (no ids)', async () => {
    const closedIndex = nodeTestIndex()
    closedIndex.db.close()
    expect(readablePersistedObjectIdsFromDb(testReadModelDb(closedIndex))).toBeNull()
    const index = nodeTestIndex()
    expect(readablePersistedObjectIdsFromDb(testReadModelDb(index))).toEqual([])
    upsertReadModelRows(testReadModelDb(index), 'task', taskRecord({ id: 'task_1', name: 'Task', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-27T00:00:00.000Z', updatedAt: '2026-06-27T00:00:00.000Z' }), 'task/task_1.toml')
    expect(readablePersistedObjectIdsFromDb(testReadModelDb(index))).toEqual(['task_1'])
    index.db.close()
  })
})
