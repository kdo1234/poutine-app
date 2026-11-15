import { describe, expect, it } from 'vitest'
import { createNote } from '../../domain/markdown'
import { projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, recordingConnection, testReadModelDb } from '../../test/readModelTestDb'
import { queryListRows } from './queries'

describe('search SQL keeps FTS matches in SQL (no IN (?, …) per match)', () => {
  it('binds a fixed number of variables however many objects match, and finds them all', () => {
    const recorder = recordingConnection()
    const index = nodeTestIndex({ conn: recorder.conn })
    const matching = 1500
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        projectRecordFixture({ id: 'project_harbor', name: 'Harbor' }),
        ...Array.from({ length: matching }, (_, position) => taskRecordFixture({ id: `task_h${position}`, name: `Harbor task ${position}`, projectId: 'project_harbor' })),
        taskRecordFixture({ id: 'task_other', name: 'Unrelated' }),
        { ...createNote('Harbor note', 'Harbor note body'), id: 'note_harbor' },
      ],
    })
    let total = 0
    const statements = recorder.during(() => {
      total = queryListRows(testReadModelDb(index), { kind: 'task', search: 'harbor', filters: { archive: 'withArchived', status: 'all' }, page: { limit: 10, offset: 0 } }).totalCount
    })
    expect(total).toBe(matching)
    expect(Math.max(...statements.map((statement) => (statement.sql.match(/\?/gu) ?? []).length))).toBeLessThan(50)
  })
})
