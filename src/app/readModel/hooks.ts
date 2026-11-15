import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../../services/readModel/client/ops'
import type { ReadModelQueryCache, ReadModelQueryKey } from '../../services/readModel/client/queryCache'
import type { ReadModelReadState } from '../../services/readModel/client/types'
import type { VaultScope } from '../../services/readModel/vaultScope'
import type { ListFilterOptionsResult, ListQueryInput, ListQueryResult, ReadModelAggregateOp, ReadModelAggregateResult, ReadModelListFilterOptions, ReadModelListKind, ReadModelListRow } from '../../services/readModel/types'
import { useReadModel } from './useReadModel'
import { useReadModelView } from './useReadModelView'
import { queryReadModelGlobalSearchRows, type ReadModelGlobalSearchResult } from '../readModelGlobalSearchRows'
import type { ReadModelGlobalSearchInput } from '../naturalSearchRowHelpers'

/**
 * The read-model hooks (READ-7, docs/ui-component-strategy.md "Read-Model Hooks"): the only
 * way React reads the index. Every hook reads through the window's query cache
 * (src/services/readModel/client/queryCache.ts): requests are deduplicated per question,
 * answers revalidate in place when a change event invalidates them, and a superseded
 * question's request is cancelled.
 *
 * - `useListRows`, `useObjectRecord`, `useFilterOptions`, `useAggregate`, `useLookup`,
 *   `useGlobalSearch` (globalSearch.ts): one question each, `{ data, status, error }`.
 *   Lists, search, options and rollups keep showing the previous question's answer while a
 *   new one loads (`isPlaceholder`), so typing a filter never blanks the list.
 * - `useReadModelQueries`: a fixed set of questions at once (the main lists bundle).
 * - `useReadModelView`: the generic tracked view render-time helpers read through (labels,
 *   panel models, list meta) — `undefined` until an answer arrives, and the owning component
 *   re-renders when one does.
 */

export type ReadModelHookResult<T> = ReadModelReadState<T> & {
  /** `data` is the previous question's answer, shown while this one loads. */
  isPlaceholder: boolean
}

export type ReadModelHookOptions = {
  /** Defaults to the primary vault. */
  scope?: VaultScope
  /** Keep showing the previous question's answer while a new one loads. */
  keepPrevious?: boolean
}

const disabledState: ReadModelHookResult<never> = Object.freeze({ data: undefined, status: 'loading', error: undefined, isFetching: false, isPlaceholder: false })

function noopSubscribe() {
  return () => undefined
}

function useCacheEntry(cache: ReadModelQueryCache, key: ReadModelQueryKey | null) {
  const subscribe = useCallback((listener: () => void) => (key ? cache.subscribe(key, listener) : () => undefined), [cache, key])
  const getSnapshot = useCallback(() => (key ? cache.snapshot(key) : disabledState), [cache, key])
  return useSyncExternalStore(key ? subscribe : noopSubscribe, getSnapshot, getSnapshot)
}

function withPrevious<T>(state: ReadModelReadState<T>, previous: { current: T | undefined }, keepPrevious: boolean): ReadModelHookResult<T> {
  if (state.status === 'success') {
    previous.current = state.data
    return { ...state, isPlaceholder: false }
  }
  if (state.status === 'loading' && keepPrevious && previous.current !== undefined) {
    return { data: previous.current, status: 'success', error: undefined, isFetching: true, isPlaceholder: true }
  }
  if (state.status === 'error') previous.current = undefined
  return { ...state, isPlaceholder: false }
}

/** One registered read (ops.ts); `args: null` disables it (status stays `loading`, nothing is sent). */
export function useReadModelQuery<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N> | null, options: ReadModelHookOptions = {}): ReadModelHookResult<ReadModelOpResult<N>> {
  const { cache, primaryScope } = useReadModel()
  const scope = options.scope ?? primaryScope
  const key = args === null ? null : cache.key(op, args, scope)
  const state = useCacheEntry(cache, key) as ReadModelReadState<ReadModelOpResult<N>>
  const previous = useRef<ReadModelOpResult<N> | undefined>(undefined)
  return useMemo(() => withPrevious(state, previous, options.keepPrevious === true), [options.keepPrevious, state])
}

export type ReadModelQueryRequest = { [N in ReadModelOpName]: { op: N; args: ReadModelOpArgs<N>; scope?: VaultScope } }[ReadModelOpName]

/**
 * A set of reads at once (e.g. one list per kind). The answers come back in request order;
 * `keepPrevious` holds each position's previous answer while its new question loads.
 */
export function useReadModelQueries(requests: readonly ReadModelQueryRequest[], options: { keepPrevious?: boolean } = {}): Array<ReadModelHookResult<unknown>> {
  const { cache, primaryScope } = useReadModel()
  const keys = requests.map((request) => cache.key(request.op, request.args as never, request.scope ?? primaryScope))
  const keysKey = keys.join('\u0001')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keysKey is the identity of `keys`
  const stableKeys = useMemo(() => keys, [keysKey])
  const snapshotRef = useRef<{ states: ReadModelReadState<unknown>[]; keys: readonly string[] } | null>(null)
  const subscribe = useCallback((listener: () => void) => {
    const stops = stableKeys.map((key) => cache.subscribe(key, listener))
    return () => stops.forEach((stop) => stop())
  }, [cache, stableKeys])
  const getSnapshot = useCallback(() => {
    const states = stableKeys.map((key) => cache.snapshot(key))
    const last = snapshotRef.current
    if (last && last.keys === stableKeys && last.states.length === states.length && last.states.every((state, index) => state === states[index])) return last.states
    snapshotRef.current = { states, keys: stableKeys }
    return states
  }, [cache, stableKeys])
  const states = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const previous = useRef<Array<{ current: unknown }>>([])
  return useMemo(() => states.map((state, index) => {
    previous.current[index] ??= { current: undefined }
    return withPrevious(state, previous.current[index], options.keepPrevious === true)
  }), [options.keepPrevious, states])
}

/** One list page (`page.limit` rows + `totalCount`). Keeps the previous page while a new question loads. */
export function useListRows<K extends ReadModelListKind>(input: ListQueryInput<K> | null, options: ReadModelHookOptions = {}): ReadModelHookResult<ListQueryResult<ReadModelListRow<K>>> {
  return useReadModelQuery('listRows', input ? { input: input } : null, { keepPrevious: true, ...options }) as ReadModelHookResult<ListQueryResult<ReadModelListRow<K>>>
}

/** One object's list row by id (archived included), or null when it is not indexed. Never shows another object's row. */
export function useObjectRecord<K extends ReadModelListKind>(kind: K, id: string | null | undefined, options: ReadModelHookOptions & { today?: string } = {}): ReadModelHookResult<ReadModelListRow<K> | null> {
  const trimmed = id?.trim() ?? ''
  const input = trimmed ? objectRecordListInput(kind, trimmed, options.today) : null
  const result = useReadModelQuery('listRows', input ? { input } : null, { ...options, keepPrevious: false })
  return useMemo(() => {
    const row = result.data?.rows.find((item) => item.id === trimmed) as ReadModelListRow<K> | undefined
    return { ...result, data: result.data ? row ?? null : undefined }
  }, [result, trimmed])
}

/** The list query that answers one object by id (the same one `objectRecordForIdFromReadModel` runs). */
export function objectRecordListInput(kind: ReadModelListKind, id: string, today?: string): ListQueryInput<ReadModelListKind> {
  return {
    kind,
    search: '',
    filters: { id, archive: 'withArchived', ...(today ? { today } : {}) } as never,
    page: { limit: 1, offset: 0 },
  }
}

export function useFilterOptions<K extends ReadModelListKind>(kind: K | null, options: ReadModelHookOptions = {}): ReadModelHookResult<ListFilterOptionsResult<ReadModelListFilterOptions<K>>> {
  return useReadModelQuery('listFilterOptions', kind ? { kind } : null, { keepPrevious: true, ...options }) as ReadModelHookResult<ListFilterOptionsResult<ReadModelListFilterOptions<K>>>
}

export function useAggregate<K extends ReadModelListKind>(input: ListQueryInput<K> | null, op: ReadModelAggregateOp, groupLimit?: number, options: ReadModelHookOptions = {}): ReadModelHookResult<ReadModelAggregateResult> {
  return useReadModelQuery('aggregateRollup', input ? { input: input, op, ...(groupLimit === undefined ? {} : { groupLimit }) } : null, { keepPrevious: true, ...options })
}

/** A single-purpose lookup (people, teams, hierarchy, ids, titles, metadata). Never keeps another question's answer. */
export function useLookup<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N> | null, options: Omit<ReadModelHookOptions, 'keepPrevious'> = {}): ReadModelHookResult<ReadModelOpResult<N>> {
  return useReadModelQuery(op, args, options)
}


export { useReadModelView } from './useReadModelView'

/**
 * Global search with natural-language people ("tasks assigned to Riley"): the phrase's person
 * through the read model's bounded name lookups, the parsed phrase's list query or the FTS
 * search (readModelGlobalSearchRows.ts), read through a tracked view so the previous results
 * stay while a changed query loads.
 */
export function useGlobalSearch(input: Omit<ReadModelGlobalSearchInput, 'readModel'>, options: { scope?: VaultScope } = {}): ReadModelHookResult<ReadModelGlobalSearchResult> {
  const view = useReadModelView(options.scope)
  const inputKey = JSON.stringify(input)
  return useMemo(() => {
    const data = queryReadModelGlobalSearchRows({ ...input, readModel: view })
    return { data, status: 'success', error: undefined, isFetching: false, isPlaceholder: false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- inputKey is the identity of input
  }, [inputKey, view])
}
