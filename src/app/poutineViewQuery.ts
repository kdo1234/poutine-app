/**
 * Query execution for poutine-view blocks at the read-model boundary. Runs a
 * validated block spec through the existing SQLite list-query API for the
 * displayed page, and through the SQL aggregate API (COUNT/SUM/GROUP BY,
 * queryAggregateRollup) for every rollup — AGENTS.md forbids computing an
 * aggregate by fetching every matching row into JS. See
 * docs/object-table-block-design.md.
 */
import type { ListQueryInput, ReadModelAggregateGroup, ReadModelAggregateOp, ReadModelAggregateResult, ReadModelListKind } from '../services/readModel'
import { queryReadModelRows, type ReadModelListQuerySource } from './readModelListRows'
import { viewGroupLabel, viewReferenceKind } from '../domain/viewCellLink'
import { readModelListBodyField } from '../services/readModel/schema'
import { markdownPlainExcerpt } from '../domain/references'
import { poutineViewSpecToListQueryInput, type PoutineViewQueryContext, type PoutineViewRollup, type PoutineViewSpec } from '../domain/poutineViewBlock'
import { POUTINE_VIEW_CHART_MAX_SERIES, POUTINE_VIEW_CHART_OTHER_LABEL, POUTINE_VIEW_EMPTY_GROUP_LABEL, type PoutineViewChartPoint, type PoutineViewRollupResult, type PoutineViewRow } from '../domain/poutineViewRollups'

export type PoutineViewQueryResult = {
  rows: PoutineViewRow[]
  totalCount: number
  rollups: PoutineViewRollupResult[]
  chartSeries: PoutineViewChartPoint[] | null
  error: string
  /** The list has not answered yet. Empty rows are not "no matching objects". */
  loading?: boolean
}

function zeroedAggregateResult(op: ReadModelAggregateOp): ReadModelAggregateResult {
  if (op.op === 'count') return { ...op, value: 0 }
  if (op.op === 'sum') return { ...op, value: 0, skipped: 0 }
  return { ...op, groups: [], otherCount: 0, otherValue: 0 }
}

/**
 * COUNT/SUM/GROUP BY computed in SQL over the full filtered result (same
 * filters/search as `queryReadModelRows` above) — never a broad row fetch.
 * See queryAggregateRollup in services/readModel/queries.ts. Kept here
 * (rather than the shared, eagerly-bundled readModelListRows.ts) because
 * this whole module is the only caller and is itself lazy-loaded.
 */
function queryReadModelAggregateRollup<K extends ReadModelListKind>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ListQueryInput<K>,
  op: ReadModelAggregateOp,
  groupLimit?: number,
): { result: ReadModelAggregateResult; error?: string } {
  // Not answered yet: zeroed, like an empty page. A failed rollup says so; it is not an empty vault.
  if (!readModel) return { result: zeroedAggregateResult(op) }
  const args = { input: input as ListQueryInput<ReadModelListKind>, op, ...(groupLimit === undefined ? {} : { groupLimit }) }
  const snapshot = readModel.state('aggregateRollup', args)
  if (snapshot.status === 'error') {
    const message = snapshot.error instanceof Error && snapshot.error.message ? snapshot.error.message : 'The rollup could not be read.'
    return { result: zeroedAggregateResult(op), error: message }
  }
  return { result: snapshot.status === 'success' && snapshot.data ? snapshot.data : zeroedAggregateResult(op) }
}

/** PoutineViewRollup and ReadModelAggregateOp are the same {op, field, sum} shape by design — no mapping needed. */
function toAggregateOp(rollup: PoutineViewRollup): ReadModelAggregateOp {
  return rollup
}

function withEmptyLabel(group: ReadModelAggregateGroup): ReadModelAggregateGroup {
  return group.key ? group : { ...group, key: POUTINE_VIEW_EMPTY_GROUP_LABEL }
}

/** The titles of a reference group-by's objects, by id, through the read model (A5: group rows show labels, not ids). */
function groupTitles(readModel: ReadModelListQuerySource | null | undefined, kind: string, field: string, keys: readonly string[]): ReadonlyMap<string, string> | undefined {
  const target = viewReferenceKind(kind, field)
  const ids = keys.filter((key) => key !== POUTINE_VIEW_EMPTY_GROUP_LABEL && key !== POUTINE_VIEW_CHART_OTHER_LABEL)
  if (!target || !readModel || ids.length === 0) return undefined
  const answer = readModel.state('globalSearchRowsByIds', { kind: target, ids })
  if (answer.status !== 'success' || !Array.isArray(answer.data)) return undefined
  return new Map(answer.data.map((row) => [row.id, row.title]))
}

/** Maps the read-model's aggregate result onto the domain's rollup-result shape, folding a capped overflow into one "Other" group. */
function toRollupResult(result: ReadModelAggregateResult, kind: string, readModel: ReadModelListQuerySource | null | undefined): PoutineViewRollupResult {
  if (result.op !== 'group-by') return result
  const keyed = result.groups.map(withEmptyLabel)
  if (result.otherCount > 0 || result.otherValue > 0) {
    keyed.push({ key: POUTINE_VIEW_CHART_OTHER_LABEL, count: result.otherCount, value: result.otherValue })
  }
  const titles = groupTitles(readModel, kind, result.field, keyed.map((group) => group.key))
  const groups = keyed.map((group) => ({ ...group, label: viewGroupLabel(kind, result.field, group.key, titles) }))
  return { op: 'group-by', field: result.field, ...(result.sum ? { sum: result.sum } : {}), groups }
}

function chartSeriesFromRollups(rollups: readonly PoutineViewRollupResult[]): PoutineViewChartPoint[] | null {
  const groupBy = rollups.find((rollup): rollup is Extract<PoutineViewRollupResult, { op: 'group-by' }> => rollup.op === 'group-by')
  return groupBy ? groupBy.groups.map((group) => ({ label: group.label, value: group.value })) : null
}

/**
 * A row carries a body field as its stored excerpt, never the body itself (PF2), so a block
 * column naming the kind's body field (a note's `body`) shows that excerpt, as plain text (N13), instead of a blank cell.
 */
function withBodyColumnExcerpt(rows: readonly PoutineViewRow[], spec: PoutineViewSpec): PoutineViewRow[] {
  const bodyField = readModelListBodyField(spec.kind)
  if (!bodyField || !spec.columns.includes(bodyField)) return rows as PoutineViewRow[]
  return rows.map((row) => ({ ...row, [bodyField]: typeof row.excerpt === 'string' ? markdownPlainExcerpt(row.excerpt) : '' }))
}

export function queryPoutineViewResult(
  readModel: ReadModelListQuerySource | null | undefined,
  spec: PoutineViewSpec,
  context: PoutineViewQueryContext,
): PoutineViewQueryResult {
  const input = poutineViewSpecToListQueryInput(spec, context) as ListQueryInput<ReadModelListKind>
  const result = queryReadModelRows(readModel, input)
  const answers = spec.rollups.map((rollup) => queryReadModelAggregateRollup(readModel, input, toAggregateOp(rollup), POUTINE_VIEW_CHART_MAX_SERIES))
  const rollups = answers.map((answer) => toRollupResult(answer.result, spec.kind, readModel))
  const rollupError = [...new Set(answers.flatMap((answer) => answer.error ? [answer.error] : []))].join('\n')
  return {
    rows: withBodyColumnExcerpt(result.rows as PoutineViewRow[], spec),
    totalCount: result.totalCount,
    rollups,
    chartSeries: chartSeriesFromRollups(rollups),
    error: [result.error, rollupError].filter(Boolean).join('\n'),
    ...(result.loading ? { loading: true } : {}),
  }
}
