// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { queryPoutineViewResult } from './poutineViewQuery'
import type { PoutineViewSpec } from '../domain/poutineViewBlock'
import { POUTINE_VIEW_CHART_MAX_SERIES, POUTINE_VIEW_CHART_OTHER_LABEL, POUTINE_VIEW_EMPTY_GROUP_LABEL } from '../domain/poutineViewRollups'
import type { ReadModelAggregateOp, ReadModelAggregateResult } from '../services/readModel'
import { fakeReadModelView } from '../test/readModelTestClient'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { at } from '../test/at';

const spec: PoutineViewSpec = {
  kind: 'task',
  search: '',
  filters: { status: 'notDone' },
  sort: [{ field: 'dueDate', direction: 'asc' }],
  columns: ['name', 'dueDate', 'status'],
  limit: 10,
  view: 'table',
  rollups: [{ op: 'count' }, { op: 'group-by', field: 'status' }],
}

function harness(options: {
  totalCount?: number
  aggregateResults?: Partial<Record<string, ReadModelAggregateResult>>
} = {}) {
  const queryListRows = vi.fn().mockReturnValue({
    rows: [{ id: 't1', name: 'Alpha', status: 'open' }],
    totalCount: options.totalCount ?? 1,
    page: { limit: 10, offset: 0 },
  })
  const aggregateCalls: Array<{ op: ReadModelAggregateOp; groupLimit?: number }> = []
  const queryAggregateRollup = vi.fn((_input: unknown, op: ReadModelAggregateOp, groupLimit?: number): ReadModelAggregateResult => {
    aggregateCalls.push({ op, groupLimit })
    const override = options.aggregateResults?.[op.op]
    if (override) return override
    if (op.op === 'count') return { op: 'count', value: 0 }
    if (op.op === 'sum') return { op: 'sum', field: op.field, value: 0, skipped: 0 }
    return { op: 'group-by', field: op.field, groups: [], otherCount: 0, otherValue: 0 }
  })
  return { queryListRows, queryAggregateRollup, aggregateCalls }
}

// A view whose listRows / aggregateRollup answers come from the spies.
function viewOf(handlers: { queryListRows: (input: unknown) => unknown; queryAggregateRollup?: (input: unknown, op: ReadModelAggregateOp, groupLimit?: number) => ReadModelAggregateResult }) {
  return fakeReadModelView({
    listRows: ({ input }) => handlers.queryListRows(input) as never,
    ...(handlers.queryAggregateRollup ? { aggregateRollup: ({ input, op, groupLimit }) => handlers.queryAggregateRollup!(input, op, groupLimit) } : {}),
  })
}

describe('queryPoutineViewResult', () => {
  it('fetches the displayed page once and computes every rollup through queryAggregateRollup, never a second row fetch (no broad scan)', () => {
    const { queryListRows, queryAggregateRollup, aggregateCalls } = harness({
      totalCount: 5_000,
      aggregateResults: {
        count: { op: 'count', value: 5_000 },
        'group-by': { op: 'group-by', field: 'status', groups: [{ key: 'open', count: 3_000, value: 3_000 }], otherCount: 2_000, otherValue: 2_000 },
      },
    })
    const result = queryPoutineViewResult(viewOf({ queryListRows, queryAggregateRollup }), spec, { today: '2026-07-07', currentUserId: 'p1' })

    // Exactly one row fetch, at the spec's own display limit — never widened.
    expect(queryListRows).toHaveBeenCalledTimes(1)
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({ page: { limit: 10, offset: 0 } }))

    // Aggregates come from the SQL aggregate API, one call per rollup spec.
    expect(queryAggregateRollup).toHaveBeenCalledTimes(2)
    expect(at(aggregateCalls, 0).op).toEqual({ op: 'count' })
    expect(at(aggregateCalls, 1).op).toEqual({ op: 'group-by', field: 'status' })
    expect(at(aggregateCalls, 1).groupLimit).toBe(POUTINE_VIEW_CHART_MAX_SERIES)

    expect(result.totalCount).toBe(5_000)
    expect(result.rollups).toEqual([
      { op: 'count', value: 5_000 },
      {
        op: 'group-by',
        field: 'status',
        groups: [
          { key: 'open', label: 'open', count: 3_000, value: 3_000 },
          { key: POUTINE_VIEW_CHART_OTHER_LABEL, label: POUTINE_VIEW_CHART_OTHER_LABEL, count: 2_000, value: 2_000 },
        ],
      },
    ])
    expect(result.chartSeries).toEqual([
      { label: 'open', value: 3_000 },
      { label: POUTINE_VIEW_CHART_OTHER_LABEL, value: 2_000 },
    ])
  })

  it('passes the sum field through to the group-by aggregate call', () => {
    const summedSpec: PoutineViewSpec = { ...spec, rollups: [{ op: 'group-by', field: 'status', sum: 'openSubtaskCount' }] }
    const { queryListRows, queryAggregateRollup, aggregateCalls } = harness()
    queryPoutineViewResult(viewOf({ queryListRows, queryAggregateRollup }), summedSpec, { today: '2026-07-07' })
    expect(at(aggregateCalls, 0).op).toEqual({ op: 'group-by', field: 'status', sum: 'openSubtaskCount' })
  })

  it('normalizes a blank group key to the shared empty-group label', () => {
    const { queryListRows, queryAggregateRollup } = harness({
      aggregateResults: {
        'group-by': { op: 'group-by', field: 'status', groups: [{ key: '', count: 1, value: 1 }], otherCount: 0, otherValue: 0 },
      },
    })
    const result = queryPoutineViewResult(viewOf({ queryListRows, queryAggregateRollup }), spec, { today: '2026-07-07' })
    const groupBy = result.rollups.find((rollup) => rollup.op === 'group-by')
    expect(groupBy).toMatchObject({ groups: [{ key: POUTINE_VIEW_EMPTY_GROUP_LABEL, count: 1, value: 1 }] })
  })

  it('does not append an "Other" bucket when nothing was capped', () => {
    const { queryListRows, queryAggregateRollup } = harness({
      aggregateResults: {
        'group-by': { op: 'group-by', field: 'status', groups: [{ key: 'open', count: 1, value: 1 }], otherCount: 0, otherValue: 0 },
      },
    })
    const result = queryPoutineViewResult(viewOf({ queryListRows, queryAggregateRollup }), spec, { today: '2026-07-07' })
    const groupBy = result.rollups.find((rollup) => rollup.op === 'group-by')
    expect(groupBy).toMatchObject({ groups: [{ key: 'open', count: 1, value: 1 }] })
  })

  it('shows a reference group-by by its objects\' live labels, Missing for a gone one, not their ids (A5)', () => {
    const { queryListRows, queryAggregateRollup } = harness({
      aggregateResults: {
        'group-by': { op: 'group-by', field: 'projectId', groups: [{ key: 'project_acme', count: 2, value: 2 }, { key: 'project_gone', count: 1, value: 1 }, { key: '', count: 1, value: 1 }], otherCount: 0, otherValue: 0 },
      },
    })
    const lookups: unknown[] = []
    const view = fakeReadModelView({
      listRows: ({ input }) => queryListRows(input) as never,
      aggregateRollup: ({ input, op, groupLimit }) => queryAggregateRollup(input, op, groupLimit),
      globalSearchRowsByIds: (args) => {
        lookups.push(args)
        return [{ kind: 'project', id: 'project_acme', title: 'Acme', updatedAt: '', path: '', meta: '' }]
      },
    })
    const result = queryPoutineViewResult(view, { ...spec, rollups: [{ op: 'group-by', field: 'projectId' }] }, { today: '2026-07-07' })
    const groupBy = result.rollups.find((rollup) => rollup.op === 'group-by')
    expect(lookups).toEqual([{ kind: 'project', ids: ['project_acme', 'project_gone'] }])
    expect(groupBy?.op === 'group-by' && groupBy.groups.map((group) => group.label)).toEqual(['Acme', missingObjectLabel, POUTINE_VIEW_EMPTY_GROUP_LABEL])
    expect(result.chartSeries?.map((point) => point.label)).toEqual(['Acme', missingObjectLabel, POUTINE_VIEW_EMPTY_GROUP_LABEL])
  })

  it('surfaces query errors from the read model result', () => {
    const queryListRows = vi.fn().mockReturnValue({ rows: [], totalCount: 0, page: { limit: 10, offset: 0 }, error: 'boom' })
    const result = queryPoutineViewResult(viewOf({ queryListRows }), spec, { today: '2026-07-07' })
    expect(result.error).toBe('boom')
    expect(result.rows).toEqual([])
  })

  it('reports a rollup that failed instead of showing it as an empty vault', () => {
    const queryListRows = vi.fn().mockReturnValue({ rows: [], totalCount: 0, page: { limit: 10, offset: 0 } })
    const queryAggregateRollup = vi.fn((): ReadModelAggregateResult => { throw new Error('index is corrupt') })
    const result = queryPoutineViewResult(viewOf({ queryListRows, queryAggregateRollup }), spec, { today: '2026-07-07' })
    expect(result.error).toBe('index is corrupt')
    expect(result.rollups).toEqual([
      { op: 'count', value: 0 },
      { op: 'group-by', field: 'status', groups: [] },
    ])
  })

  it.each([
    { columns: ['body', 'updatedAt'], body: 'Plan The first lines' },
    { columns: ['title', 'excerpt', 'updatedAt'], body: undefined },
  ])('a note block column $columns shows the stored excerpt for the body (rows never carry a body, PF2)', ({ columns, body }) => {
    const row = { id: 'n1', title: 'Plan', excerpt: '# Plan\nThe first lines', updatedAt: '2026-07-07' }
    const queryListRows = vi.fn().mockReturnValue({ rows: [row], totalCount: 1, page: { limit: 10, offset: 0 } })
    const noteSpec: PoutineViewSpec = { ...spec, kind: 'note', filters: {}, sort: [], columns, rollups: [] }
    const [shown] = queryPoutineViewResult(viewOf({ queryListRows }), noteSpec, { today: '2026-07-07' }).rows
    expect(shown?.body).toBe(body)
    expect(shown).toMatchObject(row)
  })

  it('reports an unavailable read model without throwing', () => {
    const result = queryPoutineViewResult(null, spec, { today: '2026-07-07' })
    expect(result.error).toBe(readModelUnavailableMessage)
    expect(result.rows).toEqual([])
    expect(result.rollups).toEqual([
      { op: 'count', value: 0 },
      { op: 'group-by', field: 'status', groups: [] },
    ])
  })
})
