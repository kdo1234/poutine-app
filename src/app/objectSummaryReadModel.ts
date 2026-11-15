import type { AnyObjectSummary, ObjectKind } from '../domain/types'
import type { ReadModelListRow } from '../services/readModel'
import { queryReadModelListRows, type ReadModelListQuerySource } from './readModelListRows'

export function objectSummaryForIdFromReadModel(
  readModel: ReadModelListQuerySource | null | undefined,
  kind: ObjectKind,
  id: string,
  today: string,
): AnyObjectSummary | null {
  if (!id.trim()) return null
  const result = queryReadModelListRows(readModel, {
    kind,
    search: '',
    filters: { id, archive: 'withArchived', today },
    limit: 1,
  })
  const row = result.rows.find((item) => item.id === id)
  return row ? objectSummaryFromReadModelRow(row) : null
}

function objectSummaryFromReadModelRow(row: ReadModelListRow<ObjectKind>): AnyObjectSummary {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, relatedValueForSummary(value)]),
  ) as unknown as AnyObjectSummary
}

function relatedValueForSummary(value: unknown): unknown {
  if (!Array.isArray(value)) return value
  if (value.every((item) => item && typeof item === 'object' && 'id' in item)) {
    return value.map((item) => String((item as { id: unknown }).id))
  }
  return value
}
