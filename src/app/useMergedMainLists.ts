import { useMemo } from 'react'
import type { ObjectListFiltersByKind } from '../domain/objectListConfig'
import { objectListSearchValuesByKind } from '../domain/objectListConfig'
import { poutineRuntimeLogger } from '../services/logger'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelView } from '../services/readModel/client/types'
import type { DockListMore } from './types'
import { bundledReadModelObjectListKinds } from '../domain/objectListConfig'
import type { ListVaultControls } from './listVaultControls'
import { bundledObjectReadModelListFilters, bundledObjectReadModelListRows, pagedObjectReadModelListRows, type BundledObjectReadModelListRows } from './objectReadModelListBundles'
import { queryMergedReadModelGlobalSearchRows, queryReadModelGlobalSearchRows, READ_MODEL_GLOBAL_SEARCH_LIMIT, readModelGlobalSearchKindsFromFilters, type ReadModelGlobalSearchResult } from './readModelGlobalSearchRows'
import { READ_MODEL_MAIN_LIST_LIMIT, readModelAnswerAvailability, type ReadModelListAvailability } from './readModelListRows'
import type { MergedListPaging } from './useMergedListPaging'
import { primaryListVaultFilterId } from './listPanelInstances'

export type MergedMainLists = {
  rows?: Partial<BundledObjectReadModelListRows>
  globalSearchRows?: WorkspaceIndexSearchRow[]
  /** Set with `globalSearchRows` when this hook re-queried search. Absent on the first single-vault page, which keeps the derived search's availability. */
  globalSearchAvailability?: ReadModelListAvailability
  /** The view the main lists read: session-scoped (merged) while several vaults are mounted. */
  sessionView: ReadModelView
  /** "Load more" of each object list (by kind) and of search: merged (M2 step 7) or single-vault. */
  mergedListMore?: Partial<Record<string, DockListMore>>
  mergedSearchMore?: DockListMore
}

/** A view that records the total of the last list answer read through it (the bundles keep only rows). */
function totalRecordingView(view: ReadModelView, totals: Map<string, number>): ReadModelView {
  const recording: ReadModelView = {
    scope: view.scope,
    state: (op, args, scope) => {
      const answer = view.state(op, args, scope)
      if (op === 'listRows' && answer.status === 'success' && answer.data) {
        totals.set((args as { input: { kind: string } }).input.kind, (answer.data as { totalCount: number }).totalCount)
      }
      return answer
    },
    read: (op, args, scope) => {
      const answer = recording.state(op, args, scope)
      return answer.status === 'success' ? answer.data : undefined
    },
    withScope: (next) => totalRecordingView(view.withScope(next), totals),
  }
  return recording
}

/**
 * The main object lists and global search over every mounted vault (M2).
 *
 * `useDerivedFilteredLists` keeps reading the primary vault — its rows also
 * feed pickers and reference helpers, which stay primary-scoped. While more
 * than one vault is mounted (`sessionView` has a multi-vault scope: the client
 * merges across vaults) this hook re-runs only the list-panel queries: each
 * list on its own view (its vault filter) with its paged limit — "load more"
 * asks for one more session cursor page — and reports what is left. The
 * composite spreads these rows over the derived ones.
 *
 * One mounted vault: the derived rows are each list's first read-model page, so
 * no extra query runs; a list (or search) whose "load more" asked for more than
 * that page is re-queried alone on the primary vault with the larger limit.
 */
export function useMergedMainLists(input: {
  sessionView: ReadModelView
  /** The primary vault's view. */
  primaryView: ReadModelView
  workspaceSearch: Record<string, string>
  objectListFiltersByKind: ObjectListFiltersByKind
  taskListToday: string
  globalSearchQuery: string
  globalSearchFilters: { kinds?: unknown; archive?: 'active' | 'withArchived' | 'archived'; sort?: unknown; direction?: unknown }
  currentUserId?: string
  listVaults?: ListVaultControls
  /** "Load more" paging while one vault is mounted (merged lists page through listVaults.paging). */
  paging?: MergedListPaging
}): MergedMainLists {
  const { sessionView, primaryView, workspaceSearch, objectListFiltersByKind, taskListToday, globalSearchQuery, globalSearchFilters, currentUserId = '', listVaults, paging } = input
  const merged = Array.isArray(sessionView.scope)
  const singleVaultPaging = !merged ? paging : undefined
  const objectLists = useMemo(() => {
    if (!merged) return singleVaultPaging ? singleVaultObjectLists(primaryView, singleVaultPaging, { workspaceSearch, objectListFiltersByKind, taskListToday }) : null
    const searchValuesByKind = objectListSearchValuesByKind(workspaceSearch)
    const filtersByKind = bundledObjectReadModelListFilters(objectListFiltersByKind)
    const totals = new Map<string, number>()
    const queryKeys = new Map<string, string>()
    const rows = bundledObjectReadModelListRows(sessionView, {
      searchValuesByKind,
      filtersByKind,
      today: taskListToday,
      perKind: (kind) => {
        // The section's primary list panel's own vault filter (APP-2: keyed by panel id).
        const listId = primaryListVaultFilterId(kind)
        const queryKey = JSON.stringify({ search: searchValuesByKind[kind], filters: filtersByKind[kind], vault: listVaults?.filterFor(listId) ?? '' })
        queryKeys.set(kind, queryKey)
        return {
          index: totalRecordingView(listVaults?.viewFor(listId) ?? sessionView, totals),
          limit: listVaults?.paging.limitFor(kind, queryKey) ?? READ_MODEL_MAIN_LIST_LIMIT,
        }
      },
    })
    const more: Partial<Record<string, DockListMore>> = {}
    for (const [kind, queryKey] of queryKeys) {
      more[kind] = {
        key: `merged:${kind}:${queryKey}`,
        totalCount: totals.get(kind) ?? 0,
        onLoadMore: () => listVaults?.paging.loadMore(kind, queryKey),
      }
    }
    return { rows, more }
  }, [listVaults, merged, objectListFiltersByKind, primaryView, sessionView, singleVaultPaging, taskListToday, workspaceSearch])
  const search = useMemo(() => {
    const searchPaging = merged ? listVaults?.paging : singleVaultPaging
    if (!merged && !searchPaging) return null
    const queryKey = JSON.stringify({ globalSearchQuery, globalSearchFilters })
    const limit = searchPaging?.limitFor('search', queryKey) ?? READ_MODEL_MAIN_LIST_LIMIT
    const key = `${merged ? 'merged' : 'list'}:search:${queryKey}`
    const onLoadMore = () => searchPaging?.loadMore('search', queryKey)
    // One vault, first page: the derived search rows and their availability are that page.
    if (!merged && limit <= READ_MODEL_GLOBAL_SEARCH_LIMIT) return { rows: undefined, availability: undefined, more: { key, pageLimit: READ_MODEL_GLOBAL_SEARCH_LIMIT, onLoadMore } satisfies DockListMore }
    const result = listGlobalSearchRows({ sessionView, primaryView, listVaults, query: globalSearchQuery, filters: globalSearchFilters, today: taskListToday, currentUserId, limit })
    // Search knows only that a full page may have more behind it.
    const more: DockListMore = { key, hasMore: result.rows.length >= limit, onLoadMore }
    return { rows: result.rows, availability: readModelAnswerAvailability(result), more }
  }, [currentUserId, globalSearchFilters, globalSearchQuery, listVaults, merged, primaryView, sessionView, singleVaultPaging, taskListToday])
  return useMemo(() => ({
    sessionView,
    ...(objectLists ? { rows: objectLists.rows, mergedListMore: objectLists.more } : {}),
    ...(search ? {
      // An empty merged page is a real answer and replaces the derived rows (READ-5: [] is not "still loading").
      ...(search.rows !== undefined ? { globalSearchRows: search.rows, ...(search.availability ? { globalSearchAvailability: search.availability } : {}) } : {}),
      ...(search.more ? { mergedSearchMore: search.more } : {}),
    } : {}),
  }), [objectLists, search, sessionView])
}

type ListGlobalSearchFilters = { kinds?: unknown; archive?: 'active' | 'withArchived' | 'archived'; sort?: unknown; direction?: unknown }

/**
 * One page of search rows for a query and its filters: merged across the mounted vaults while
 * several are (each row's natural-language people resolve in its own vault), else the primary's.
 * The section's search list and each search list panel instance (APP-2) read through it.
 */
export function listGlobalSearchRows(input: {
  sessionView: ReadModelView
  primaryView: ReadModelView
  listVaults?: ListVaultControls
  query: string
  filters: ListGlobalSearchFilters
  today: string
  currentUserId?: string
  limit: number
}): ReadModelGlobalSearchResult {
  const merged = Array.isArray(input.sessionView.scope)
  const searchInput = {
    query: input.query,
    kinds: readModelGlobalSearchKindsFromFilters(input.filters.kinds),
    archive: input.filters.archive ?? 'active',
    sort: input.filters.sort as never,
    direction: input.filters.direction as never,
    today: input.today,
    currentUserId: input.currentUserId ?? '',
    limit: input.limit,
  }
  try {
    return merged && input.listVaults
      ? queryMergedReadModelGlobalSearchRows(input.sessionView, input.listVaults.searchVaults(), searchInput)
      : queryReadModelGlobalSearchRows({ ...searchInput, readModel: merged ? input.sessionView : input.primaryView })
  } catch (error) {
    poutineRuntimeLogger.exception('vault_search.session_failed', error)
    return { rows: [], handledKinds: [], recognizedNaturalSearch: false, error: readModelUnavailableMessage }
  }
}

/**
 * One mounted vault: every list pages through its read-model cursor. Lists
 * still on their first page keep the derived rows (no query here); a list that
 * asked for more pages is re-queried alone with the larger limit and reports
 * its total.
 */
function singleVaultObjectLists(
  primaryView: ReadModelView,
  paging: MergedListPaging,
  input: { workspaceSearch: Record<string, string>; objectListFiltersByKind: ObjectListFiltersByKind; taskListToday: string },
): { rows: Partial<BundledObjectReadModelListRows>; more: Partial<Record<string, DockListMore>> } {
  const searchValuesByKind = objectListSearchValuesByKind(input.workspaceSearch)
  const filtersByKind = bundledObjectReadModelListFilters(input.objectListFiltersByKind)
  const more: Partial<Record<string, DockListMore>> = {}
  const paged: { kind: (typeof bundledReadModelObjectListKinds)[number]; limit: number; queryKey: string }[] = []
  for (const kind of bundledReadModelObjectListKinds) {
    const queryKey = JSON.stringify({ search: searchValuesByKind[kind], filters: filtersByKind[kind], vault: '' })
    const limit = paging.limitFor(kind, queryKey)
    const onLoadMore = () => paging.loadMore(kind, queryKey)
    if (limit > READ_MODEL_MAIN_LIST_LIMIT) paged.push({ kind, limit, queryKey })
    else more[kind] = { key: `list:${kind}:${queryKey}`, pageLimit: READ_MODEL_MAIN_LIST_LIMIT, onLoadMore }
  }
  if (paged.length === 0) return { rows: {}, more }
  const totals = new Map<string, number>()
  const rows = pagedObjectReadModelListRows(totalRecordingView(primaryView, totals), { searchValuesByKind, filtersByKind, today: input.taskListToday }, paged)
  for (const { kind, queryKey } of paged) {
    more[kind] = { key: `list:${kind}:${queryKey}`, totalCount: totals.get(kind) ?? 0, onLoadMore: () => paging.loadMore(kind, queryKey) }
  }
  return { rows, more }
}

/** Merged lists override one kind at a time: the other kinds keep their derived rows. */
export function mergedListRows(derived: BundledObjectReadModelListRows, merged: Partial<BundledObjectReadModelListRows> | undefined): BundledObjectReadModelListRows {
  return { ...derived, ...merged }
}
