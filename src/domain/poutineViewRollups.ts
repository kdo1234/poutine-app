/**
 * Pure data helpers for poutine-view blocks: cell-value extraction and
 * formatting from read-model rows (table cell rendering — operates only on
 * the already-fetched, correctly-paged rows). Rollup/chart-series
 * *computation* lives in SQL now (queryAggregateRollup,
 * services/readModel/queries.ts, wired from src/app/poutineViewQuery.ts) —
 * AGENTS.md forbids computing them by scanning every matching row in JS.
 * See docs/object-table-block-design.md.
 */
import { formatNumber } from './appLocale'

export type PoutineViewRow = Record<string, unknown> & {
  fields?: Record<string, unknown>
}

export const POUTINE_VIEW_EMPTY_GROUP_LABEL = '(none)'

function rawCellValue(row: PoutineViewRow, field: string): unknown {
  const direct = row[field]
  if (direct !== undefined) return direct
  return row.fields?.[field]
}

function referenceName(value: Record<string, unknown>): string {
  const name = value.name ?? value.title
  return typeof name === 'string' ? name : ''
}

/** Formats an arbitrary read-model row value for table cells and group keys. */
export function poutineViewCellText(row: PoutineViewRow, field: string): string {
  const value = rawCellValue(row, field)
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === 'object' && entry !== null ? referenceName(entry as Record<string, unknown>) : String(entry)))
      .filter(Boolean)
      .join(', ')
  }
  if (typeof value === 'object') return referenceName(value as Record<string, unknown>)
  return ''
}

/** Numeric interpretation of a row value for sum rollups; null when non-numeric. */
export function poutineViewNumericCellValue(row: PoutineViewRow, field: string): number | null {
  const value = rawCellValue(row, field)
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

type PoutineViewGroup = {
  key: string
  /** What the group row and the chart show (A5): a referenced object's live label, a formatted value. */
  label: string
  count: number
  value: number
}

export type PoutineViewRollupResult =
  | { op: 'count'; value: number }
  | { op: 'sum'; field: string; value: number; skipped: number }
  | { op: 'group-by'; field: string; sum?: string; groups: PoutineViewGroup[] }

export type PoutineViewChartPoint = {
  label: string
  value: number
}

/**
 * Bar charts render unreadably (bars overflow the plot, labels overlap) once
 * a group-by has more than a few dozen groups (finding 4). The SQL aggregate
 * query (queryAggregateRollup) is called with this as its groupLimit, so the
 * head groups it returns are already capped; anything past them comes back
 * as one otherCount/otherValue pair that src/app/poutineViewQuery.ts folds
 * into an "Other" point — no value is silently dropped from the total.
 */
export const POUTINE_VIEW_CHART_MAX_SERIES = 20
export const POUTINE_VIEW_CHART_OTHER_LABEL = 'Other'

export function poutineViewNumberText(value: number): string {
  return formatNumber(value, { max: Number.isInteger(value) ? 0 : 2 })
}
