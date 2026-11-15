// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readModelListResult, readModelQueryListRowsByKindSpy, readModelQueryListRowsSpy, readModelQuerySource } from './readModelTestUtils'

describe('readModelTestUtils', () => {
  it('builds observable list-query results with diagnostics from the input', () => {
    const input = { kind: 'note' as const, page: { limit: 10, offset: 20 } }

    expect(readModelListResult(input, [{ id: 'note_1' } as never])).toEqual({
      rows: [{ id: 'note_1' }],
      totalCount: 1,
      page: { limit: 10, offset: 20 },
      diagnostics: {
        queryName: 'note.list',
        durationMs: 0,
        rowCount: 1,
      },
    })
  })

  it('creates queryListRows spies that default to empty SQL list results', () => {
    const queryListRows = readModelQueryListRowsSpy()
    const source = readModelQuerySource(queryListRows)

    expect(source.read('listRows', { input: {
      kind: 'task',
      page: { limit: 25, offset: 0 },
    } })).toMatchObject({
      rows: [],
      totalCount: 0,
      diagnostics: { queryName: 'task.list' },
    })
    expect(queryListRows).toHaveBeenCalledOnce()
  })

  it('creates kind-routed queryListRows spies with optional per-kind errors', () => {
    const queryListRows = readModelQueryListRowsByKindSpy({
      task: [{ id: 'task_1' } as never],
    }, {
      errorForKind: { note: 'SQLite note read model is unavailable.' },
    })

    expect(queryListRows({
      kind: 'task',
      page: { limit: 25, offset: 0 },
    })).toMatchObject({
      rows: [{ id: 'task_1' }],
      totalCount: 1,
      diagnostics: { queryName: 'task.list' },
    })
    expect(queryListRows({
      kind: 'note',
      page: { limit: 25, offset: 0 },
    })).toMatchObject({
      rows: [],
      totalCount: 0,
      error: 'SQLite note read model is unavailable.',
      diagnostics: { queryName: 'note.list' },
    })
  })
})
