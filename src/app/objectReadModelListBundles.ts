import type { ObjectListFiltersByKind, BundledReadModelObjectListKind } from '../domain/objectListConfig'
import { bundledReadModelObjectListKinds } from '../domain/objectListConfig'
import type { ObjectKind } from '../domain/types'
import type { ReadModelListRow } from '../services/readModel'
import { mainObjectListQueryInput, queryObjectReadModelListRows, type ReadModelListQuerySource } from './readModelListRows'
import { readModelListBundle } from './useReadModelListBundle'

export type BundledObjectReadModelListRows = {
  [K in BundledReadModelObjectListKind]: ReadModelListRow<K>[]
}

export type BundledObjectReadModelListFilters = Pick<ObjectListFiltersByKind, BundledReadModelObjectListKind>

export function bundledObjectReadModelListFilters(filtersByKind: ObjectListFiltersByKind): BundledObjectReadModelListFilters {
  return Object.fromEntries(
    bundledReadModelObjectListKinds.map((kind) => [kind, filtersByKind[kind]]),
  ) as BundledObjectReadModelListFilters
}

type BundledObjectListQueryInput = {
  searchValuesByKind: Record<ObjectKind, string>
  filtersByKind: BundledObjectReadModelListFilters
  today: string
}

type BundledObjectListOverride = { index?: ReadModelListQuerySource | null; limit?: number }

function bundledObjectListRowsForKind<K extends BundledReadModelObjectListKind>(
  kind: K,
  readModel: ReadModelListQuerySource | null | undefined,
  input: BundledObjectListQueryInput,
  override: BundledObjectListOverride | undefined,
): ReadModelListRow<K>[] {
  const baseInput = mainObjectListQueryInput(kind, {
    searchValuesByKind: input.searchValuesByKind,
    filters: input.filtersByKind[kind],
    today: input.today,
  })
  const queryInput = override?.limit ? { ...baseInput, limit: override.limit } : baseInput
  return readModelListBundle(kind, (source, objectQueryInput) => {
    return queryObjectReadModelListRows(source, objectQueryInput, { kind, today: input.today })
  }, override?.index !== undefined ? override.index : readModel, queryInput).listRows
}

export function bundledObjectReadModelListRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: BundledObjectListQueryInput & {
    /** Multi-vault M2: a per-kind index (the list's vault filter) and row limit ("load more"). */
    perKind?: (kind: BundledReadModelObjectListKind) => BundledObjectListOverride
  },
): BundledObjectReadModelListRows {
  return Object.fromEntries(bundledReadModelObjectListKinds.map((kind) => (
    [kind, bundledObjectListRowsForKind(kind, readModel, input, input.perKind?.(kind))]
  ))) as BundledObjectReadModelListRows
}

/**
 * The list rows of only the given kinds, each with its own row limit: a
 * single-vault list that asked for more than its first read-model page ("load
 * more"). Other kinds are absent, so they keep the rows already queried.
 */
export function pagedObjectReadModelListRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: BundledObjectListQueryInput,
  limits: ReadonlyArray<{ kind: BundledReadModelObjectListKind; limit: number }>,
): Partial<BundledObjectReadModelListRows> {
  return Object.fromEntries(limits.map(({ kind, limit }) => (
    [kind, bundledObjectListRowsForKind(kind, readModel, input, { limit })]
  )))
}
