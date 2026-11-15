import { describe, expect, it } from 'vitest'
import { taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { upsertReadModelRows } from './indexer'
import { calendarRowsKindLimit, queryCalendarRows } from './queries'

describe('queryCalendarRows', () => {
  it('keeps 1,000 in-range rows of a kind and names the kind whose list was cut off', () => {
    const db = testReadModelDb(nodeTestIndex())
    for (let index = 0; index < calendarRowsKindLimit + 1; index += 1) {
      const id = `task_${String(index).padStart(4, '0')}`
      upsertReadModelRows(db, 'task', taskRecordFixture({ id, name: id, dueDate: '2026-07-01' }), `task/${id}.toml`)
    }
    upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_later', name: 'Later', dueDate: '2026-08-15' }), 'task/task_later.toml')

    const result = queryCalendarRows(db, {
      from: '2026-07-01',
      to: '2026-07-31',
      fromInstant: '2026-07-01T00:00:00.000Z',
      toInstant: '2026-08-01T00:00:00.000Z',
      kinds: [{ kind: 'task', filters: { archive: 'withArchived', status: 'all' } }],
    })

    expect(result.rows).toHaveLength(calendarRowsKindLimit)
    expect(result.truncatedKinds).toEqual(['task'])
    expect(result.rows.some((row) => row.id === 'task_later')).toBe(false)
  })
})
