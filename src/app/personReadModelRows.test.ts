// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultPeopleListFilters } from '../domain/objectListConfig'
import { readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { queryPersonReadModelRows } from './personReadModelRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('person read-model row adapter', () => {
  it('returns empty-with-error when the person read model is unavailable', () => {
    const result = queryPersonReadModelRows(null, { today: '2026-06-27', limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates people filters, search, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    queryPersonReadModelRows(readModelQuerySource(queryListRows), {
      search: 'riley',
      filters: {
        ...defaultPeopleListFilters,
        sort: 'activity',
        direction: 'desc',
        hasOpenTasks: 'yes',
        hasNotes: 'yes',
      },
      today: '2026-06-27',
      limit: 25,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'person',
      search: 'riley',
      filters: expect.objectContaining({
        archive: 'active',
        hasOpenTasks: 'yes',
        hasNotes: 'yes',
        today: '2026-06-27',
      }),
      sort: [{ field: 'activity', direction: 'desc' }],
      page: { limit: 25, offset: 50 },
    })
  })
})
