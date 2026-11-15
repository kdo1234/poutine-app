import { describe, expect, it } from 'vitest'
import { testReadModelView } from '../test/readModelTestClient'
import { defaultPaperListFilters } from '../domain/objectListConfig'
import { readModelQueryListRowsSpy, readModelQuerySource, testVaultReadModelOf } from '../test/readModelTestUtils'
import { paperRecordFixture } from '../test/recordFixtures'
import { queryPaperReadModelRows } from './paperReadModelRows'
import { objectRecordForIdFromReadModel } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('paper read-model row adapter', () => {
  it('returns empty-with-error when the paper read model is unavailable', () => {
    const result = queryPaperReadModelRows(null, { today: '2026-06-27', limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates paper filters, search, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    queryPaperReadModelRows(readModelQuerySource(queryListRows), {
      search: 'planning',
      filters: {
        ...defaultPaperListFilters,
        sort: 'recorded',
        direction: 'asc',
        projectId: 'project_alpha',
        participantId: 'person_riley',
      },
      extraFilters: { taskId: 'task_alpha' },
      today: '2026-06-27',
      limit: 25,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'paper',
      search: 'planning',
      filters: expect.objectContaining({
        archive: 'active',
        projectId: 'project_alpha',
        participantId: 'person_riley',
        taskId: 'task_alpha',
        today: '2026-06-27',
      }),
      sort: [{ field: 'date', direction: 'asc' }],
      page: { limit: 25, offset: 50 },
    })
  })

  it('uses targeted SQL paper rows for persisted paper panel fallbacks (a real read model)', async () => {
    const index = testReadModelView(await testVaultReadModelOf([
      paperRecordFixture({ id: 'paper_current', name: 'Indexed paper', date: '2026-06-27', projectId: 'project_indexed', taskId: 'task_indexed', participants: ['person_alex'], pinned: true, archived: true }),
      paperRecordFixture({ id: 'paper_other', name: 'Other' }),
    ]))

    expect(objectRecordForIdFromReadModel(index, { kind: 'paper', id: 'paper_current', today: '2026-06-27' })).toMatchObject({
      id: 'paper_current',
      name: 'Indexed paper',
      date: '2026-06-27',
      projectId: 'project_indexed',
      taskId: 'task_indexed',
      participants: ['person_alex'],
      rows: [],
      pinned: true,
      archived: true,
    })
    expect(objectRecordForIdFromReadModel(index, { kind: 'paper', id: 'paper_missing', today: '2026-06-27' })).toBeNull()
  })
})
