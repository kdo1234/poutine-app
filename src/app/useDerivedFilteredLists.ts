import type { ProjectListRow } from '../services/readModel'
import type { BundledObjectReadModelListRows } from './objectReadModelListBundles'
import { useMemo } from 'react'
import { queryReadModelGlobalSearchRows, readModelGlobalSearchKindsFromFilters, type ReadModelGlobalSearchResult } from './readModelGlobalSearchRows'
import { queryChatReadModelRows } from './chatReadModelRows'
import type { ObjectListFiltersByKind } from '../domain/objectListConfig'
import { READ_MODEL_MAIN_LIST_LIMIT, readModelAnswerAvailability, readModelSqlTableNames, type ReadModelListAvailability } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { objectListSearchValuesByKind } from '../domain/objectListConfig'
import { buildDerivedProjectListState } from './derivedProjectListState'
import { readModelListBundle } from './useReadModelListBundle'
import { bundledObjectReadModelListFilters, bundledObjectReadModelListRows } from './objectReadModelListBundles'
import { readModelListOptionOutputs, type ReadModelListOptionOutputs } from './readModelListOptions'
import type {
  TaskRecord,
} from '../domain/types'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelView } from '../services/readModel/client/types'
import { poutineRuntimeLogger } from '../services/logger'
import type { ShapedTreeRow } from '../domain/selfParentTree'

export interface DerivedFilteredListsDeps {
  taskListToday: string
  /** The primary vault's read-model view (READ-7). */
  readModelView: ReadModelView
  workspaceSearch: Record<string, string>
  objectListFiltersByKind: ObjectListFiltersByKind
  globalSearchQuery: string
  globalSearchFilters: { kinds?: unknown; archive?: 'active' | 'withArchived' | 'archived'; sort?: unknown; direction?: unknown }
  currentUserId?: string
  tasks: TaskRecord[]
  draftField: (key: string, field: string, fallback: unknown) => unknown
  objectFieldDrafts: Record<string, Record<string, unknown>>
}

export interface DerivedFilteredLists {
  rows: BundledObjectReadModelListRows
  filteredChatRows: WorkspaceIndexSearchRow[]
  globalSearchRows: WorkspaceIndexSearchRow[]
  /** Whether that search has answered (READ-5). Loading or unavailable is not an empty result. */
  globalSearchAvailability: ReadModelListAvailability
  taskListToday: string
  hierarchicalProjectListRows: Array<ShapedTreeRow<ProjectListRow>>
  taskListProjectOptions: string[]
  taskListAssigneeOptions: string[]
  listProjectOptions: string[]
  listPersonOptions: string[]
  listTaskOptions: string[]
  listTranscriptOptions: string[]
  sqlTableNames: string[]
  listOptionsError: string
}

function chatListBundle(readModelView: ReadModelView, search: string) {
  return readModelListBundle('chat', queryChatReadModelRows, readModelView, { search, limit: READ_MODEL_MAIN_LIST_LIMIT })
}

export function useDerivedFilteredLists(deps: DerivedFilteredListsDeps): DerivedFilteredLists {
  const {
    taskListToday,
    readModelView, workspaceSearch,
    objectListFiltersByKind, globalSearchQuery, globalSearchFilters, currentUserId = '',
    draftField, objectFieldDrafts,
  } = deps
  const objectListSearch = useMemo(() => objectListSearchValuesByKind(workspaceSearch), [workspaceSearch])

  const objectReadModelListRows = useMemo(() => {
    return bundledObjectReadModelListRows(readModelView, {
      searchValuesByKind: objectListSearch,
      filtersByKind: bundledObjectReadModelListFilters(objectListFiltersByKind),
      today: taskListToday,
    })
  }, [objectListFiltersByKind, objectListSearch, taskListToday, readModelView])
  const chatReadModelBundle = useMemo(() => chatListBundle(readModelView, workspaceSearch.chats ?? ''), [readModelView, workspaceSearch.chats])
  const filteredChatRows = chatReadModelBundle.searchRows
  const globalSearch = useMemo<ReadModelGlobalSearchResult>(() => {
    try {
      const archive = globalSearchFilters.archive ?? 'active'
      return queryReadModelGlobalSearchRows({
        readModel: readModelView,
        query: globalSearchQuery,
        kinds: readModelGlobalSearchKindsFromFilters(globalSearchFilters.kinds),
        archive,
        sort: globalSearchFilters.sort as never,
        direction: globalSearchFilters.direction as never,
        today: taskListToday,
        currentUserId,
      })
    } catch (error) {
      poutineRuntimeLogger.exception('vault_search.global_failed', error)
      return { rows: [], handledKinds: [], recognizedNaturalSearch: false, error: readModelUnavailableMessage }
    }
  }, [currentUserId, globalSearchFilters, globalSearchQuery, taskListToday, readModelView])
  const globalSearchRows = globalSearch.rows
  const globalSearchAvailability = readModelAnswerAvailability(globalSearch)
  const sqlTableNames = useMemo(() => readModelSqlTableNames(readModelView), [readModelView])
  const listOptionOutputs = useMemo<ReadModelListOptionOutputs>(() => readModelListOptionOutputs(readModelView), [readModelView])
  const projectListState = useMemo(() => buildDerivedProjectListState({
    filteredProjectReadModelRows: objectReadModelListRows.project,
    draftField,
    sort: objectListFiltersByKind.project.sort,
    direction: objectListFiltersByKind.project.direction,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [draftField, objectListFiltersByKind.project.direction, objectListFiltersByKind.project.sort, objectReadModelListRows.project, objectFieldDrafts])

  return {
    rows: objectReadModelListRows,
    filteredChatRows,
    globalSearchRows,
    globalSearchAvailability,
    taskListToday,
    ...projectListState,
    ...listOptionOutputs,
    sqlTableNames,
  }
}
