import type { ListQueryInput, ListQueryResult, ReadModelListFilterOptions, ReadModelListKind, ReadModelListRow, ReadModelListSortField } from '../services/readModel'
import { readModelListBodyField } from '../services/readModel/schema'
import { readModelConfigForKind } from '../services/readModel/config'
import type { ReadModelView } from '../services/readModel/client/types'
import { viewListFilterOptions, viewListRows } from '../services/readModel/client/typedReads'
import { readModelFailureState, readModelUnavailableCopy, readModelUnavailableMessage } from '../services/readModel/readFailures'
import { markPartialRowRecord, markRowRecordBodyLength } from '../services/readModel/partialRowRecords'
import { objectBaseFieldKeys, objectSchemas } from '../domain/objectSchemas'
import type { ObjectKind, ObjectKindRecordMap } from '../domain/types'
import { defaultObjectListFilters, objectListReadModelFilterFields, objectListReadModelSortField, type ObjectListFiltersByKind } from '../domain/objectListConfig'

type ReadModelObjectBaseRow = {
  id: string
  createdAt: string
  updatedAt: string
  pinned: boolean
  archived: boolean
}

type ReadModelRelatedIdRow = {
  id: string
} & Record<string, unknown>

type ReadModelObjectHydrationRow = ReadModelObjectBaseRow & {
  fields?: Record<string, unknown>
}

type ReadModelObjectRecordHydrationConfig<TRecord extends object> = {
  scalarFields?: readonly (keyof TRecord & string)[]
  relatedFields?: readonly (keyof TRecord & string)[]
  emptyStringToUndefinedFields?: readonly (keyof TRecord & string)[]
  defaults?: Partial<TRecord>
  overrides?: (row: ReadModelObjectHydrationRow) => Partial<TRecord>
}


/** A list row's stored excerpt ('' when it has none). */
function rowExcerpt(row: ReadModelObjectHydrationRow): string {
  const excerpt = (row as { excerpt?: unknown }).excerpt
  return typeof excerpt === 'string' ? excerpt : ''
}

function defaultObjectRecordHydrationConfig<K extends ObjectKind>(kind: K): ReadModelObjectRecordHydrationConfig<ObjectKindRecordMap[K]> {
  const readModelConfig = readModelConfigForKind(kind)
  const schema = objectSchemas[kind]
  const joinFields = new Set(readModelConfig?.joins ?? [])
  const fields = readModelConfig?.fields ?? []
  // A body field is not a row field (PF2: rows carry its excerpt): a row-built record leaves it out (partial).
  const bodyField = readModelListBodyField(kind)
  const scalarFields = fields
    .filter((field) => field.list === true && field.key !== bodyField && !objectBaseFieldKeys.has(field.key) && !joinFields.has(field.key))
    .map((field) => field.key as keyof ObjectKindRecordMap[K] & string)
  const relatedFields = [...joinFields] as (keyof ObjectKindRecordMap[K] & string)[]
  const defaults = Object.fromEntries(schema.fields
    .filter((field) => field.default !== undefined && !objectBaseFieldKeys.has(field.key))
    .map((field) => [field.key, field.default])) as Partial<ObjectKindRecordMap[K]>
  const emptyStringToUndefinedFields = fields
    .filter((field) => field.dateKind === 'date-only')
    .map((field) => field.key as keyof ObjectKindRecordMap[K] & string)

  return {
    scalarFields,
    relatedFields,
    defaults,
    emptyStringToUndefinedFields,
    // The body shows as its stored excerpt (its first 300 chars: titles and previews read the
    // same first line); the record stays partial, so it is never saved back (STORE-4).
    ...(bodyField ? { overrides: (row: ReadModelObjectHydrationRow) => ({ [bodyField]: rowExcerpt(row) }) as Partial<ObjectKindRecordMap[K]> } : {}),
  }
}

/**
 * What render-time list helpers read through: the window's read-model view (READ-7,
 * `useReadModelView`), or one built over answers fetched for an async caller
 * (`resolveReadModelView`). Its reads answer `undefined` until the answer has arrived.
 */
export type ReadModelListQuerySource = ReadModelView
export type ReadModelListFilterOptionsSource = ReadModelView
export type ReadModelSqlMetadataSource = ReadModelView

export function readModelListFilterOptions<K extends ReadModelListKind>(
  readModel: ReadModelListFilterOptionsSource | null | undefined,
  kind: K,
  defaultOptions: ReadModelListFilterOptions<K>,
): ReadModelListFilterOptions<K> & { error: string } {
  const result = readModel ? viewListFilterOptions(readModel, kind) : undefined
  if (!result) {
    return {
      ...defaultOptions,
      error: readModel ? readModelStateMessage(readModel.state('listFilterOptions', { kind })) : readModelUnavailableMessage,
    }
  }
  return {
    ...defaultOptions,
    ...result.options,
    error: result.error ?? '',
  }
}

export const READ_MODEL_MAIN_LIST_LIMIT = 250
export const READ_MODEL_RELATED_LIST_LIMIT = 250
export const READ_MODEL_REFERENCE_LIST_LIMIT = 250

type MainObjectListQueryInput<Filters> = {
  search: string
  filters: Filters
  today: string
  currentUserId?: string
  limit: number
}

export function mainObjectListQueryInput<K extends ObjectKind, Filters>(
  kind: K,
  input: {
    searchValuesByKind: Record<ObjectKind, string>
    filters: Filters
    today: string
    currentUserId?: string
  },
): MainObjectListQueryInput<Filters> {
  return {
    search: input.searchValuesByKind[kind],
    filters: input.filters,
    today: input.today,
    ...(input.currentUserId ? { currentUserId: input.currentUserId } : {}),
    limit: READ_MODEL_MAIN_LIST_LIMIT,
  }
}

export type ReadModelListQueryInputWithoutPage<K extends ReadModelListKind> = Omit<ListQueryInput<K>, 'page'> & {
  limit: number
  offset?: number
}

export function readModelListPage(input: { limit: number; offset?: number }) {
  return { limit: input.limit, offset: input.offset ?? 0 }
}

export function queryReadModelListRows<K extends ReadModelListKind>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ReadModelListQueryInputWithoutPage<K>,
): ListQueryResult<ReadModelListRow<K>> {
  return queryReadModelRows(readModel, {
    kind: input.kind,
    search: input.search,
    filters: input.filters,
    sort: input.sort,
    includeRelatedNameMatches: input.includeRelatedNameMatches,
    explain: input.explain,
    page: readModelListPage(input),
  })
}

/**
 * What a read that did not answer says: nothing while it loads, the rebuilding copy while the
 * index is being built (a read that found no built index), the failed copy for any other
 * failure (SE8). A list being built never shows the failed copy, with its Retry and Rebuild.
 */
function readModelStateMessage(state: { status: 'loading' | 'success' | 'error'; error?: unknown } | undefined): string {
  if (state?.status === 'loading') return ''
  return readModelUnavailableCopy[state?.status === 'error' ? readModelFailureState(state.error) : 'failed']
}

export function queryReadModelRows<K extends ReadModelListKind>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ListQueryInput<K>,
): ListQueryResult<ReadModelListRow<K>> {
  const result = readModel ? viewListRows(readModel, input) : undefined
  if (result) return result
  // Not answered yet (first load): empty and marked loading, never an outage message.
  const state = readModel ? readModel.state('listRows', { input: input }) : undefined
  const loading = state?.status === 'loading'
  return {
    rows: [],
    totalCount: 0,
    page: input.page,
    diagnostics: {
      queryName: `${input.kind}.list`,
      durationMs: 0,
      rowCount: 0,
    },
    ...(loading ? { loading: true } : { error: readModelStateMessage(state) }),
  }
}

// queryReadModelAggregateRollup (the aggregate counterpart to queryReadModelRows
// above) lives in src/app/poutineViewQuery.ts instead of here: it is the only
// caller, and that module is lazy (reached only through MarkdownBodyEditor.tsx),
// while this file is eager — keeping it there instead of here saves real bytes
// off the startup bundle (tests/perf/bundleBudget.perf.test.ts).

/** Display-only count: an unavailable read model or a query error reads as 0.
 *  Counts that gate an action use `countConfiguredReadModelReferences` /
 *  `countConfiguredSqlReferences` (null when unknown) via listReferenceCounts.ts. */
export function countReadModelListRows<K extends ReadModelListKind>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: Omit<ReadModelListQueryInputWithoutPage<K>, 'limit' | 'offset'>,
): number {
  return queryReadModelListRows(readModel, {
    ...input,
    limit: 1,
  }).totalCount
}

function queryConfiguredReadModelListRows<K extends ReadModelListKind, UiFilters extends object>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: {
    search?: string
    filters?: Partial<UiFilters>
    extraFilters?: Partial<ListQueryInput<K>['filters']>
    limit: number
    offset?: number
  },
  config: {
    kind: K
    defaults: UiFilters
    toReadModelFilters: (filters: UiFilters) => ListQueryInput<K>['filters']
    sort: (filters: UiFilters) => { field: ReadModelListSortField<K>; direction: 'asc' | 'desc' }
  },
) {
  const filters = { ...config.defaults, ...input.filters }
  return queryReadModelListRows(readModel, {
    kind: config.kind,
    search: input.search ?? '',
    filters: {
      ...config.toReadModelFilters(filters),
      ...input.extraFilters,
    },
    sort: [config.sort(filters)],
    limit: input.limit,
    offset: input.offset,
  })
}

type ObjectReadModelListQueryConfig<K extends ObjectKind> = {
  kind: K
  today?: string
  currentUserId?: string
}

export function queryObjectReadModelListRows<K extends ObjectKind>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: {
    search?: string
    filters?: Partial<ObjectListFiltersByKind[K]>
    extraFilters?: Partial<ListQueryInput<K>['filters']>
    limit: number
    offset?: number
  },
  config: ObjectReadModelListQueryConfig<K>,
) {
  return queryConfiguredReadModelListRows(readModel, input, {
    kind: config.kind,
    defaults: defaultObjectListFilters(config.kind),
    toReadModelFilters: (filters) => configuredObjectListReadModelFilters(config.kind, filters, {
      ...(config.today ? { today: config.today } : {}),
      ...(config.currentUserId ? { currentUserId: config.currentUserId } : {}),
    }) as ListQueryInput<K>['filters'],
    sort: (filters) => {
      const sortFilters = filters as { sort?: string; direction?: 'asc' | 'desc' }
      return {
        field: configuredObjectListReadModelSort(config.kind, String(sortFilters.sort ?? 'updated')) as ReadModelListSortField<K>,
        direction: sortFilters.direction ?? 'desc',
      }
    },
  })
}

type ObjectReadModelTodayInput<K extends ObjectKind> = K extends 'note' | 'source'
  ? { today?: string }
  : { today: string }

export type ObjectReadModelListQueryInput<K extends ObjectKind> = {
  search?: string
  filters?: Partial<ObjectListFiltersByKind[K]>
  extraFilters?: Partial<ListQueryInput<K>['filters']>
  currentUserId?: string
  limit: number
  offset?: number
} & ObjectReadModelTodayInput<K>

export type ObjectReadModelListQueryResult<K extends ObjectKind> = ListQueryResult<ReadModelListRow<K>>

export function readModelReferenceOptionsForKinds<K extends ReadModelListKind>(
  readModel: ReadModelView | null | undefined,
  kinds: readonly K[],
): { options: Record<K, string[]>; error: string } {
  const options = {} as Record<K, string[]>
  let error = ''
  for (const kind of kinds) {
    const ids = readModel?.read('objectIdsForKind', { kind })
    // A read that cannot answer is unavailable, not an empty list (READ-2, READ-5).
    if (ids === undefined) error ||= readModel ? readModelStateMessage(readModel.state('objectIdsForKind', { kind })) : readModelUnavailableMessage
    options[kind] = ids ?? []
  }
  return { options, error }
}

export function readModelSqlTableNames(readModel: ReadModelSqlMetadataSource | null | undefined): string[] {
  return readModel?.read('indexTableNames', {}) ?? []
}

function objectListFiltersForReadModel<UiFilters extends object>(
  filters: UiFilters,
  fields: readonly (keyof UiFilters)[],
) {
  const result: Partial<UiFilters> = {}
  for (const field of fields) {
    result[field] = filters[field]
  }
  return result
}

function configuredObjectListReadModelFilters<K extends ObjectKind, UiFilters extends object>(
  kind: K,
  filters: UiFilters,
  extra?: Partial<Record<string, unknown>>,
) {
  return {
    ...objectListFiltersForReadModel(filters, objectListReadModelFilterFields[kind] as unknown as readonly (keyof UiFilters)[]),
    ...extra,
  }
}

function configuredObjectListReadModelSort<K extends ObjectKind>(
  kind: K,
  sort: string,
) {
  return objectListReadModelSortField(kind, sort)
}

export function objectRecordBaseFromReadModelRow(row: ReadModelObjectBaseRow) {
  return {
    id: row.id,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    pinned: row.pinned,
    archived: row.archived,
  }
}

export function relatedRecordIdsFromReadModelRows(rows: readonly ReadModelRelatedIdRow[]) {
  return rows.map((row) => row.id)
}

export function objectRecordFromReadModelRow<TRecord extends object>(
  row: ReadModelObjectHydrationRow,
  config: ReadModelObjectRecordHydrationConfig<TRecord>,
): TRecord {
  const rowValues = row as Record<string, unknown>
  const record: Record<string, unknown> = {
    ...objectRecordBaseFromReadModelRow(row),
    ...(config.defaults ?? {}),
  }
  const emptyStringToUndefinedFields = new Set(config.emptyStringToUndefinedFields ?? [])

  for (const field of config.scalarFields ?? []) {
    const rawValue = rowValues[field] ?? row.fields?.[field]
    const value = emptyStringToUndefinedFields.has(field) && rawValue === '' ? undefined : rawValue
    if (value !== undefined) record[field] = value
  }

  for (const field of config.relatedFields ?? []) {
    const value = rowValues[field]
    record[field] = relatedRecordIdsFromReadModelRows(Array.isArray(value) ? value as ReadModelRelatedIdRow[] : [])
  }

  return {
    ...record,
    ...(config.overrides?.(row) ?? {}),
  } as TRecord
}

const rowOmittedFieldsByKind = new Map<ObjectKind, readonly string[]>()

/**
 * The schema fields a row-built record of `kind` can't carry (no list column, no join): they
 * come back as schema defaults, so such a record is not a whole object to save
 * (`src/services/readModel/partialRowRecords.ts`).
 */
export function readModelRowOmittedFields(kind: ObjectKind): readonly string[] {
  const cached = rowOmittedFieldsByKind.get(kind)
  if (cached) return cached
  const config = defaultObjectRecordHydrationConfig(kind)
  const carried = new Set<string>([...objectBaseFieldKeys, ...(config.scalarFields ?? []), ...(config.relatedFields ?? [])])
  const omitted = objectSchemas[kind].fields.map((field) => field.key).filter((key) => !carried.has(key))
  rowOmittedFieldsByKind.set(kind, omitted)
  return omitted
}

/** A record built from a read-model row; marked partial when its kind has fields rows leave out. */
export function objectRecordFromConfiguredReadModelRow<K extends ObjectKind>(
  kind: K,
  row: ReadModelListRow<K>,
): ObjectKindRecordMap[K] {
  const record = markPartialRowRecord(objectRecordFromReadModelRow<ObjectKindRecordMap[K]>(row, defaultObjectRecordHydrationConfig(kind)), readModelRowOmittedFields(kind))
  return markRowRecordBodyLength(record, (row as { bodyLength?: unknown }).bodyLength)
}

export function objectRecordsFromConfiguredReadModelRows<K extends ObjectKind>(
  kind: K,
  rows: readonly ReadModelListRow<K>[],
): ObjectKindRecordMap[K][] {
  return rows.map((row) => objectRecordFromConfiguredReadModelRow(kind, row))
}

/**
 * Records hydrated from read-model rows overlaid with the loaded (live) records of the
 * same ids: the live record wins, since it carries edits the index has not caught up with.
 * Indexed order first, then live records the rows did not hold.
 */
export function mergeRecordsById<T extends { id: string }>(indexed: readonly T[], live: readonly T[]): T[] {
  const byId = new Map<string, T>()
  for (const record of indexed) byId.set(record.id, record)
  for (const record of live) byId.set(record.id, record)
  return [...byId.values()]
}

function objectIdQueryInput<K extends ObjectKind>(kind: K, id: string, today?: string) {
  return { kind, search: '', filters: { id, archive: 'withArchived' as const, ...(today ? { today } : {}) }, limit: 1 }
}

/**
 * Whether the read model has answered that no `kind` object with this id exists (archived ones
 * count as existing). False while it loads or cannot answer: a row that has not arrived yet is
 * never "missing" (a dead task link, TIN5).
 */
export function objectMissingFromReadModel(readModel: ReadModelListQuerySource | null | undefined, input: { kind: ObjectKind; id: string }): boolean {
  const id = input.id.trim()
  if (!id || !readModel) return false
  const result = queryReadModelListRows(readModel, objectIdQueryInput(input.kind, id))
  return !result.loading && !result.error && !result.rows.some((row) => row.id === id)
}

export function objectRecordForIdFromReadModel<K extends ObjectKind>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: {
    kind: K
    id: string
    today?: string
  },
): ObjectKindRecordMap[K] | null
export function objectRecordForIdFromReadModel<K extends ObjectKind, TRecord extends object>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: {
    kind: K
    id: string
    today?: string
    toRecord: (row: ReadModelListRow<K>) => TRecord
  },
): TRecord | null
export function objectRecordForIdFromReadModel<K extends ObjectKind, TRecord extends object>(
  readModel: ReadModelListQuerySource | null | undefined,
  input: {
    kind: K
    id: string
    today?: string
    toRecord?: (row: ReadModelListRow<K>) => TRecord
  },
): ObjectKindRecordMap[K] | TRecord | null {
  const id = input.id.trim()
  if (!id) return null
  const result = queryReadModelListRows(readModel, objectIdQueryInput(input.kind, id, input.today))
  const row = result.rows.find((item) => item.id === id)
  if (!row) return null
  const toRecord = input.toRecord ?? ((item: ReadModelListRow<K>) => objectRecordFromConfiguredReadModelRow(input.kind, item) as unknown as TRecord)
  return toRecord(row)
}

/**
 * Whether a list's read model can answer (READ-5): still loading its first answer, its index
 * being built (`rebuilding`), or down (`failed`, which comes with Retry and Rebuild Index, SE8).
 */
export type ReadModelListAvailability = 'ready' | 'loading' | 'rebuilding' | 'failed'

/** What a list shows while its read model is still loading its first answer (never "No X"). */
export const readModelListLoadingLabel = 'Loading…'

/**
 * Whether the read model answers lists of `kind` (the cheap existence query the main
 * list's controls read too): `loading` until its first answer, `rebuilding` while the
 * index is being built, `failed` when a query failed.
 */
export function readModelListAvailability(
  readModel: ReadModelListQuerySource | null | undefined,
  kind: ReadModelListKind,
  options: { today?: string } = {},
): ReadModelListAvailability {
  if (!readModel) return 'failed'
  return readModelAnswerAvailability(queryReadModelRows(readModel, existenceQueryInput(kind, options)))
}

/** The empty-list label a list shows instead of "No X" while its read model can't answer (READ-5). */
export function readModelListAvailabilityLabel(availability: ReadModelListAvailability | { error?: string; loading?: boolean } | undefined): string | undefined {
  if (!availability) return undefined
  const status = typeof availability === 'string' ? availability : readModelAnswerAvailability(availability)
  if (status === 'loading') return readModelListLoadingLabel
  return status === 'ready' ? undefined : readModelUnavailableCopy[status]
}

/** Whether one render-time read has answered (READ-5). No snapshot, or a failed one, is failed (one that found no built index is rebuilding); a success whose data is an empty list is ready. */
export function readModelSnapshotAvailability(snapshot: { status: 'loading' | 'success' | 'error'; data?: unknown; error?: unknown } | undefined): ReadModelListAvailability {
  if (snapshot?.status === 'loading') return 'loading'
  if (snapshot?.status === 'success' && snapshot.data !== undefined) return 'ready'
  return snapshot?.status === 'error' ? readModelFailureState(snapshot.error) : 'failed'
}

/** The availability of an answer that reports `loading` or `error` (READ-5): an error is the rebuilding copy while the index is built, else failed. No answer is failed. */
export function readModelAnswerAvailability(answer: { loading?: boolean; error?: string } | null | undefined): ReadModelListAvailability {
  if (answer?.loading) return 'loading'
  if (!answer) return 'failed'
  if (!answer.error) return 'ready'
  return answer.error === readModelUnavailableCopy.rebuilding ? 'rebuilding' : 'failed'
}

function existenceQueryInput<K extends ReadModelListKind>(kind: K, options: { today?: string }): ListQueryInput<K> {
  return {
    kind,
    filters: {
      archive: 'withArchived',
      ...(options.today ? { today: options.today } : {}),
    } as never,
    page: { limit: 1, offset: 0 },
  }
}

export function hasReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  kind: ReadModelListKind,
  options: { today?: string } = {},
) {
  if (!readModel) return false
  return (viewListRows(readModel, existenceQueryInput(kind, options))?.rows.length ?? 0) > 0
}
