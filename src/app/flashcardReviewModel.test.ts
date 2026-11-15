// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fakeReadModelView } from '../test/readModelTestClient'
import { readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { queryDueCardCount, queryDueCardRows } from './flashcardReviewModel'

// A fake view whose list read calls the spy, so the test sees exactly what the read model would be asked.
function source() {
  const queryListRows = readModelQueryListRowsSpy()
  return { view: readModelQuerySource(queryListRows), queryListRows }
}

describe('due-card queries (M7: review never runs ahead of the path)', () => {
  it('asks the read model for reached Learn cards only, for every source filter', () => {
    for (const filter of ['all', 'learn', 'other'] as const) {
      const { view, queryListRows } = source()
      queryDueCardRows(view, '2026-07-07', 50, filter)
      const input = (queryListRows.mock.calls[0] as unknown as [{ filters: Record<string, unknown> }])[0]
      expect(input.filters).toMatchObject({ reachedLearnCardsOnly: true, dueOnOrBefore: '2026-07-07', suspended: false })
    }
  })

  it('the due badge count uses the same rule', () => {
    const { view, queryListRows } = source()
    queryDueCardCount(view, '2026-07-07')
    const input = (queryListRows.mock.calls[0] as unknown as [{ filters: Record<string, unknown> }])[0]
    expect(input.filters).toMatchObject({ reachedLearnCardsOnly: true })
  })

  it('keeps a failed due-card read distinct from zero cards', () => {
    expect(queryDueCardCount(null)).toEqual({ availability: 'failed' })
    expect(queryDueCardCount(fakeReadModelView({}))).toEqual({ availability: 'loading' })
    expect(queryDueCardCount(fakeReadModelView({ listRows: () => { throw new Error('closed') } }))).toEqual({ availability: 'failed' })
    expect(queryDueCardCount(fakeReadModelView({
      listRows: () => ({ rows: [], totalCount: 0, page: { limit: 1, offset: 0 }, diagnostics: { queryName: 'card.list', durationMs: 0, rowCount: 0 } }),
    }))).toEqual({ availability: 'ready', count: 0 })
  })
})
