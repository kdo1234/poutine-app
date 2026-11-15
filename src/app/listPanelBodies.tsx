import { Suspense, type MouseEvent, type ReactNode } from 'react'
import { isObjectKind } from '../domain/objectKindConfig'
import { CalendarPanel, TaskBoardView, TaskCalendarView } from '../components/lazyListViews'
import { ProgressIndicator } from '../components/FormAtoms'
import { ChatListPanel } from '../components/lazyChatChrome'
import { iconForObjectKind } from './sidebarRegistry'
import { TextButton } from '../components/TextButton'
import { ObjectListPanel } from '../components/ObjectList'
import { fileDropProps } from '../components/dropCaptureProps'
import { buildTaskPreviewModel } from '../domain/objectPreviewModel'
import { calendarSummary } from './calendarEntries'
import { withCalendarFilter } from './calendarKinds'
import { formatLocalDate } from '../domain/dateDisplay'
import { bundledReadModelObjectListKinds, isVisiblePreviewReference, objectListEmptyLabel, objectListFiltersByKindAreActive, objectListKindForSection, objectListSectionSwitch, objectListSearchValuesByKind, objectListSectionConfig, objectListSectionIsKind, objectListCreateTemplates, visiblePreviewIds, type BundledReadModelObjectListKind, type ObjectListCreateTemplate, type ObjectListFiltersByKind } from '../domain/objectListConfig'
import { type TaskListFilters, type TaskListMode } from '../domain/taskListFilters'
import { inlineTaskScopeFromList, type InlineTaskScope } from '../domain/inlineTaskScope'
import { groupTasksForBoard } from '../domain/taskBoardView'
import { type TaskPlanningGroup } from '../domain/taskListView'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelView } from '../services/readModel/client/types'
import { viewListRows } from '../services/readModel/client/typedReads'
import { objectRowTitle } from '../domain/objectTitles'
import { previewMetaItems } from '../domain/previewMetaItems'
import { kindHookIfDeclared, type RowDockContext } from './kindHooks/kindHooks'
import { uiHooks } from './kindHooks/uiHooks.generated'
import type { NoteListRow, ProjectListRow, ListQueryInput, ReadModelListRow } from '../services/readModel'
import type { ActionRegistry } from './actions/actionRegistry'
import { openObjectAction } from './actions/objectActions'
import { openChatAction } from './actions/chatActions'
import type { DockListMore, WorkspaceOpenMode } from './types'
import {
  noteRowDockItem as computeNoteRowDockItem,
  paperDockItem as computePaperDockItem,
  projectDockItem as computeProjectDockItem,
  taskDockItem as computeTaskDockItem,
  taskPreviewMetaItems as computeTaskPreviewMetaItems,
  transcriptDockItem as computeTranscriptDockItem,
  listRowItem,
} from '../components/dockItem'
import { chatPreviewMetaItems, noteListRowMetaItems, paperRecordPreviewMetaItems, searchResultRowMeta, searchResultRowMetaItems, searchResultRowTitle, transcriptRecordPreviewMetaItems } from './listMetaBuilders'
import { monthGridDates } from './uiText'
import { selectTaskListPanelModel } from './taskListPanelModel'
import { selectTaskCalendarPanelModel } from './taskCalendarPanelModel'
import { READ_MODEL_MAIN_LIST_LIMIT } from './readModelListRows'
import { pagedObjectReadModelListRows, type BundledObjectReadModelListRows } from './objectReadModelListBundles'
import { readModelAnswerAvailability, readModelListAvailabilityLabel, type ReadModelListAvailability, type ReadModelListQuerySource } from './readModelListRows'
import { projectListInstanceDockOverrides } from './projectPanelModel'
import { isListPanelInstance, listPanelStateKey } from './listPanelInstances'
import { rowVaultId } from './rowVaultId'
import type { VaultRowScope } from './vaultRowScope'
import type { ListVaultControls } from './listVaultControls'
import type { MergedListPaging } from './useMergedListPaging'
import type {
  CalendarEntry,
  CalendarFilterKey,
  CalendarFilters,
  CalendarMode,
  DockListItem,
  DockListItemOverrides,
  RelatedPreviewContext,
  WorkspacePanel,
  WorkspaceSection,
} from './types'
import type {
  SourceRecord,
  NoteRecord,
  ObjectKind,
  PaperRecord,
  ProjectRecord,
  TaskRecord,
  SelectedObjectIds,
  TaskStatus,
  TranscriptRecord,
} from '../domain/types'
import type { RenderPanelShell } from './renderPanelShell'
import type { CalendarViewState } from '../components/useCalendarView'
import type { GlobalSearchFilters } from '../domain/objectListConfig'
import { SemanticIndexNotice } from '../components/SemanticIndexNotice'
import { READ_MODEL_GLOBAL_SEARCH_LIMIT, type ReadModelGlobalSearchResult } from './readModelGlobalSearchRows'
import { type ShapedTreeRow } from '../domain/selfParentTree'
import { objectSchemas } from '../domain/objectSchemas'
import { inlineNoteListAddScope, type InlineNoteScope } from '../domain/inlineNoteScope'
import { untitledChatTitle } from '../domain/chatSearch'

/** Shown while a lazily loaded list view (lazyListViews.ts) loads. */
const listViewLoading = <ProgressIndicator label="Loading…" className="lazy-panel-placeholder" />

export interface DockItemFactories {
  taskDockItem: (task: TaskRecord, overrides?: DockListItemOverrides) => DockListItem
  noteRowDockItem: (row: NoteListRow, overrides?: DockListItemOverrides) => DockListItem
  projectDockItem: (project: ProjectRecord, overrides?: DockListItemOverrides) => DockListItem
  transcriptDockItem: (record: TranscriptRecord, overrides?: DockListItemOverrides) => DockListItem
  rowDockItem: <K extends BundledReadModelObjectListKind>(kind: K, row: ReadModelListRow<K>, overrides?: DockListItemOverrides) => DockListItem
  transcriptPreviewMetaItems: (record: TranscriptRecord, options?: { includeDate?: boolean; hiddenPreviewContext?: RelatedPreviewContext }) => DockListItem['metaItems']
  searchResultDockItem: (row: WorkspaceIndexSearchRow) => DockListItem
  paperDockItem: (record: PaperRecord, overrides?: DockListItemOverrides) => DockListItem
  listPanelItemsForSection: (section: WorkspaceSection) => DockListItem[]
}

export interface ListPanelBodyBuilders {
  buildListPanelBody: (panel: Extract<WorkspacePanel, { type: 'list' }>) => ReactNode
  buildCalendarListBody: (panel: Extract<WorkspacePanel, { type: 'list' }>) => ReactNode
  buildGlobalSearchListBody: (panel: Extract<WorkspacePanel, { type: 'list' }>) => ReactNode
  updateGlobalSearchDraft: (value: string) => void
}

export interface DockItemFactoriesDeps {
  tasks: TaskRecord[]
  projectRecords: ProjectRecord[]
  byId: {
    note: Map<string, NoteRecord>
    project: Map<string, ProjectRecord>
    paper: Map<string, PaperRecord>
    source: Map<string, SourceRecord>
    transcript: Map<string, TranscriptRecord>
  }
  readModel: ReadModelView | null
  rows: BundledObjectReadModelListRows
  hierarchicalProjectListRows: Array<ShapedTreeRow<ProjectListRow>>
  projectListFilters: { sort: string; direction?: 'asc' | 'desc' }
  /** The section filters. An archived project is grey only while project.archive is active (A5). */
  objectListFiltersByKind: ObjectListFiltersByKind
  /** Flat project rows only while this search is non-empty. */
  workspaceSearch?: Record<string, string>
  draftField?: (key: string, field: string, fallback: unknown) => unknown
  projectTreeCollapsed?: ReadonlySet<string>
  toggleProjectTreeCollapsed?: (id: string) => void
  currentUserId?: string
  selectedObjectIds: SelectedObjectIds
  taskListToday: string
  previewPersonRefs: (ids: readonly string[], limit?: number) => Array<{ id: string; label: string }>
  previewPersonNames: (ids: readonly string[], limit?: number) => string[]
  projectNameFor: (value: string | undefined) => string
  projectListMetaItems: (projectId: string, opts?: { hiddenPreviewContext?: RelatedPreviewContext }) => DockListItem['metaItems']

  /** Rows open through `object.open` on this registry. */
  navActions: ActionRegistry
  /** Opens a row of any kind (a kind's own row hook and the generic row call it). */
  openObjectKindPanel: (kind: ObjectKind, id: string, mode?: WorkspaceOpenMode) => void
  /** Multi-vault M2: badges merged rows and routes another vault's rows through openInVault. */
  vaultRowScope?: VaultRowScope
}

export interface ListBodyBuildersDeps {
  workspaceReady: boolean
  /** The chat list opens a thread through `chat.open` on this registry. */
  navActions: ActionRegistry
  /** This device's current user ("My tasks" / "My teams" task filters). */
  currentUserId?: string
  workspaceSectionMeta: Record<string, { title: string; icon: ReactNode; searchLabel: string; searchPlaceholder: string }>
  workspaceSearch: Record<string, string>
  updateWorkspaceSearch: (section: WorkspaceSection, value: string) => void

  calendarAnchor: Date
  calendarMode: 'calendar' | 'list'
  setCalendarMode: (mode: 'calendar' | 'list') => void
  setCalendarAnchor: (date: Date) => void
  calendarFilters: CalendarFilters
  updateCalendarFilter: (key: CalendarFilterKey, value: boolean) => void
  calendarEntriesByDate: Record<string, CalendarEntry[]>
  filteredCalendarDates: Array<[string, CalendarEntry[]]>
  /** Kinds the section calendar cut off at the per-kind cap. */
  calendarTruncatedKinds?: readonly string[]
  /** The section calendar's read (READ-5). Loading or unavailable is not an empty month. */
  calendarListAvailability?: ReadModelListAvailability
  /** A calendar list panel instance's own view (mode, filters, month) by its state key (APP-2). */
  calendarViewForKey?: (key: string) => CalendarViewState
  updateCalendarViewForKey?: (key: string, patch: Partial<CalendarViewState>) => void
  /** A calendar's entries for one search and set of item filters (a calendar list panel instance's own). */
  calendarEntriesFor?: (search: string, filters: CalendarFilters, anchor: Date) => { calendarEntriesByDate: Record<string, CalendarEntry[]>; filteredCalendarDates: Array<[string, CalendarEntry[]]>; truncatedKinds?: readonly string[]; availability?: ReadModelListAvailability }
  openDatePanel: (date: string) => void
  openCalendarDayContextMenu: (event: MouseEvent<Element>, date: string) => void

  globalSearchDraft: string
  globalSearchQuery: string
  globalSearchFilters: unknown
  setGlobalSearchDraft: (value: string) => void
  setGlobalSearchQuery: (value: string) => void
  globalSearchRows: WorkspaceIndexSearchRow[]
  /** The section search's read (READ-5). Loading or unavailable is not "No matches" or "Enter a search". */
  globalSearchAvailability?: ReadModelListAvailability
  /** A search list panel instance's own filters by its state key (APP-2). */
  scopedSearchFiltersForKey?: (key: string) => GlobalSearchFilters
  scopedSearchFiltersAreActiveForKey?: (key: string) => boolean
  /** Search rows for one query and set of filters (a search list panel instance's own), merged across mounted vaults. */
  globalSearchRowsFor?: (query: string, filters: GlobalSearchFilters, limit: number) => ReadModelGlobalSearchResult

  renderPanelShell: RenderPanelShell
  renderDockSearch: (config: { label: string; value: string; placeholder: string; onChange: (value: string) => void; className?: string }) => ReactNode
  renderListFilterButton: (config: { key: string; label: string; kind: ObjectKind | 'search'; scope: 'main' | 'related'; scoped?: boolean; active?: boolean }) => ReactNode
  renderDockListControls: (section: WorkspaceSection, expandAction: ReactNode, toggle: ReactNode, options?: { listId?: string; hasUnfilteredItems?: boolean; filterKey?: string; filterScoped?: boolean; filterActive?: boolean; searchValue?: string; onSearchChange?: (value: string) => void }) => ReactNode
  renderPanelExpandAction: (panel: Pick<WorkspacePanel, 'id'>) => ReactNode
  /** A file or link dropped on the Sources list. Other lists do not take it. */
  onSourceFilesDropped?: (files: File[], url: string) => void

  dock: {
    renderDockList: (items: DockListItem[], options?: { emptyLabel?: string; paginationKey?: string; className?: string; more?: DockListMore; addTask?: InlineTaskScope; addNote?: InlineNoteScope; onSelectTag?: (tag: string) => void }) => ReactNode
    /** Above a planning group or calendar, where the row is not inside one dock list. */
    renderAddTaskRow?: (scope: InlineTaskScope) => ReactNode
    renderDockListSelectionToggle: (key: string, items: DockListItem[]) => ReactNode
    saveTaskStatusById: (taskId: string, status: TaskStatus) => void
    mainListPaginationKey: (section: WorkspaceSection, items: DockListItem[], options?: { filters?: unknown }) => string
    clearSearchPagination: () => void
  }
  transcription: {
    dictationButton: (id: string, label: string, onTranscript: (text: string, selection: unknown, currentValue?: string) => void) => ReactNode
  }
  workspacePanels: WorkspacePanel[]
  /** Creates an object of `kind` from one of its list's create templates (`objectListCreateTemplates`). */
  createFromListTemplate: (kind: ObjectKind, templateId: ObjectListCreateTemplate['id']) => void
  /** Filters a kind's main list to one tag (a tag pill's click). Absent: tag pills are not buttons. */
  selectListTag?: (kind: ObjectKind, tag: string) => void
  /** Opens another list section (the Routines "All runs" filter and its way back). */
  openListSection: (section: WorkspaceSection) => void
  listProjectOptions: string[]

  // filter state per kind — drives kind-aware empty-state messaging
  // ("No tasks" when empty / "No tasks match" when filtered by search or a filter chip).
  objectListFiltersByKind: ObjectListFiltersByKind
  readModel: ReadModelView | null
  /** Multi-vault M2: per-list merged index (vault filter), cursor paging; the calendar view stays on the primary. */
  listVaults?: ListVaultControls
  vaultRowScope?: VaultRowScope
  /** "Load more" paging of the task list while one vault is mounted (merged lists use listVaults.paging). */
  listPaging?: MergedListPaging
  /** "Load more" of the object lists (by kind) and of search: merged (M2) or single-vault. */
  mergedListMore?: Partial<Record<string, DockListMore>>
  mergedSearchMore?: DockListMore
  /** A main list's own search by its state key: every task list, and any list panel
   *  instance beyond its section's primary (APP-2, src/app/listPanelInstances.ts). */
  taskListSearchForKey: (key: string) => string
  setTaskListSearchForKey: (key: string, value: string) => void
  scopedTaskFiltersForKey: (key: string) => TaskListFilters
  scopedTaskFiltersAreActiveForKey: (key: string) => boolean
  /** A list panel instance's own filters, and every list panel's own selected row, by its state key (APP-2). */
  scopedObjectListFiltersForKey?: <K extends ObjectKind>(kind: K, key: string) => ObjectListFiltersByKind[K]
  scopedObjectListFiltersAreActiveForKey?: (kind: ObjectKind, key: string) => boolean
  listSelectionForKey?: (key: string) => string
  setListSelectionForKey?: (key: string, id: string) => void
  /** Dock item factories over a list panel instance's own rows (makeListPanelInstanceFactories). */
  listPanelInstanceFactories?: (rows: Partial<BundledObjectReadModelListRows>, options: ListPanelInstanceFactoryOptions) => DockItemFactories
  taskListMode: TaskListMode
  taskListToday: string
  openTaskPanel: (taskId: string, mode?: WorkspaceOpenMode) => void
  /** Whether the read model answers the section's list (READ-5: loading or down shows the shared label, never "No X"). */
  mainListAvailability?: (section: WorkspaceSection) => ReadModelListAvailability
  projectNameFor: (value: string | undefined) => string
  hasUnfilteredMainListItems: (section: WorkspaceSection) => boolean

  factories: DockItemFactories
}

type ListPanelInstanceFactoryOptions = {
  kind: BundledReadModelObjectListKind
  filters: ObjectListFiltersByKind[BundledReadModelObjectListKind]
  /** The row the instance itself selected ('' for none). */
  selectedId: string
}

/** Dock item factories for a list panel instance: the shell's factories over the
 *  instance's own rows, filters and selected row instead of the section's (APP-2). */
export function makeListPanelInstanceFactories(
  base: DockItemFactoriesDeps,
  draftField: (key: string, field: string, fallback: unknown) => unknown,
): NonNullable<ListBodyBuildersDeps['listPanelInstanceFactories']> {
  return (rows, options) => makeDockItemFactories({
    ...base,
    rows: { ...base.rows, ...rows },
    ...projectListInstanceDockOverrides(rows, options, draftField, base.objectListFiltersByKind),
    selectedObjectIds: { [options.kind]: options.selectedId },
  })
}

type ObjectListInstanceContext = {
  key: string
  kind: BundledReadModelObjectListKind
  searchValue: string
  filters: ObjectListFiltersByKind[BundledReadModelObjectListKind]
  items: DockListItem[]
  filtered: boolean
  more?: DockListMore
}

function isBundledReadModelObjectListKind(kind: string | null | undefined): kind is BundledReadModelObjectListKind {
  return Boolean(kind) && (bundledReadModelObjectListKinds as readonly string[]).includes(kind as string)
}

type DockListControlOptions = NonNullable<Parameters<ListBodyBuildersDeps['renderDockListControls']>[3]>
type TaskListPanelContext =
  | {
    isTaskPanel: false
    key: undefined
    searchValue: ''
    model: null
    filtered: false
    listMode: 'list'
  }
  | {
    isTaskPanel: true
    key: string
    searchValue: string
    model: ReturnType<typeof selectTaskListPanelModel> | null
    filtered: boolean
    listMode: TaskListMode
    filters: TaskListFilters
    /** The view the task list reads: the merged view's task index while several vaults are mounted. */
    readModel: ReadModelListQuerySource | null | undefined
    /** The task list's next read-model cursor page (merged or single-vault). */
    more?: DockListMore
  }

export function makeDockItemFactories(deps: DockItemFactoriesDeps): DockItemFactories {
  function readModelContextMenuState(row: { pinned?: boolean; archived?: boolean }) {
    return {
      saved: true,
      pinned: row.pinned,
      archived: row.archived,
    }
  }

  function taskPreviewMetaItems(task: TaskRecord, hiddenPreviewContext?: RelatedPreviewContext): DockListItem['metaItems'] {
    const taskProject = task.projectId ?? ''
    const taskProjectId = taskProject
    const projectLabel = isVisiblePreviewReference(hiddenPreviewContext, 'project', taskProjectId) ? deps.projectNameFor(taskProject) : ''
    const assigneeIds = visiblePreviewIds(task.assignees, hiddenPreviewContext, 'person')
    const previewAssigneeRefs = deps.previewPersonRefs(assigneeIds, assigneeIds.length)
    const assignees = previewAssigneeRefs.slice(0, 1)
    const preview = buildTaskPreviewModel({
      task,
      projectLabel,
      assignees,
      assigneeCount: previewAssigneeRefs.length,
      openSubtaskCount: 0,
      today: deps.taskListToday,
    })
    return computeTaskPreviewMetaItems(preview)
  }

  function taskDockItem(task: TaskRecord, overrides: DockListItemOverrides = {}): DockListItem {
    return computeTaskDockItem(task, { openTaskPanel: (id, mode) => deps.openObjectKindPanel('task', id, mode) }, {
      metaItems: taskPreviewMetaItems(task, overrides.hiddenPreviewContext),
      ...overrides,
    })
  }

  function noteRowDockItem(row: NoteListRow, overrides: DockListItemOverrides = {}): DockListItem {
    return computeNoteRowDockItem(row, {
      noteListRowMetaItems,
      openNotePanel: (id, mode) => deps.openObjectKindPanel('note', id, mode),
    }, overrides)
  }

  function projectDockItem(project: ProjectRecord, overrides: DockListItemOverrides = {}): DockListItem {
    return computeProjectDockItem(project, {
      projectListMetaItems: deps.projectListMetaItems,
      openProjectPanel: (id, mode) => deps.openObjectKindPanel('project', id, mode),
    }, overrides)
  }

  function transcriptPreviewMetaItems(record: TranscriptRecord, options: { includeDate?: boolean; hiddenPreviewContext?: RelatedPreviewContext } = {}): DockListItem['metaItems'] {
    return transcriptRecordPreviewMetaItems(record, { previewPersonRefs: deps.previewPersonRefs }, options)
  }

  function transcriptDockItem(record: TranscriptRecord, overrides: DockListItemOverrides = {}): DockListItem {
    return computeTranscriptDockItem(record, {
      transcriptPreviewMetaItems,
      openTranscriptPanel: (id, mode) => deps.openObjectKindPanel('transcript', id, mode),
    }, overrides)
  }

  function paperDockItem(record: PaperRecord, overrides: DockListItemOverrides = {}): DockListItem {
    return computePaperDockItem(record, { openPaperPanel: (id, mode) => deps.openObjectKindPanel('paper', id, mode) }, {
      metaItems: paperRecordPreviewMetaItems(record),
      ...overrides,
    })
  }


  const rowDockContext: RowDockContext = {
    readModel: deps.readModel, selectedObjectIds: deps.selectedObjectIds, objectListFiltersByKind: deps.objectListFiltersByKind,
    currentUserId: deps.currentUserId ?? '', taskListToday: deps.taskListToday, workspaceSearch: deps.workspaceSearch, draftField: deps.draftField,
    projectTreeCollapsed: deps.projectTreeCollapsed, toggleProjectTreeCollapsed: deps.toggleProjectTreeCollapsed,
    openObjectKindPanel: deps.openObjectKindPanel, contextMenuState: readModelContextMenuState, scoped, rowDockItem, taskDockItem, taskPreviewMetaItems,
  }

  /** A kind's own row, else its title and `[[preview]]` pills. */
  function rowDockItem<K extends BundledReadModelObjectListKind>(kind: K, row: ReadModelListRow<K>, overrides: DockListItemOverrides = {}): DockListItem {
    const hook = kindHookIfDeclared(uiHooks, kind, 'rowDockItem')
    if (hook) return hook(row, overrides, rowDockContext)
    return listRowItem({
      id: row.id,
      title: objectRowTitle(kind, row),
      metaItems: previewMetaItems(kind, row),
      kind,
      selectedId: deps.selectedObjectIds[kind],
      contextMenuState: readModelContextMenuState(row),
      open: (id, mode) => deps.openObjectKindPanel(kind, id, mode),
    }, overrides)
  }

  function searchPreviewListRow<K extends BundledReadModelObjectListKind>(kind: K, readModel: ReadModelView, id: string, page: { limit: number; offset: number }): DockListItem | null {
    const result = viewListRows(readModel, { kind, filters: { id, archive: 'withArchived', today: deps.taskListToday }, page } as ListQueryInput<K>)
    const listRow = result?.rows[0]
    return listRow ? rowDockItem(kind, listRow) : null
  }

  function searchResultPreviewItem(row: WorkspaceIndexSearchRow): DockListItem | null {
    const readModel = deps.readModel
    if (!readModel) return null
    const page = { limit: 1, offset: 0 }
    if (isBundledReadModelObjectListKind(row.kind)) {
      return searchPreviewListRow(row.kind, readModel, row.id, page)
    }
    if (row.kind === 'chat') {
      const result = viewListRows(readModel, { kind: 'chat', filters: { id: row.id, archive: 'withArchived' }, page })
      const chat = result?.rows[0]
      if (!chat) return null
      return listRowItem({
        id: chat.id,
        title: chat.name || chat.title || untitledChatTitle,
        metaItems: chatPreviewMetaItems({
          updatedAt: chat.updatedAt,
          pinned: chat.pinned,
          projectId: chat.projectId,
          messageCount: chat.messageCount,
        }, chat.messageText, chat.projectId ? deps.projectNameFor(chat.projectId) : ''),
        kind: 'chat',
        contextMenuState: {
          saved: Boolean(chat.path),
          pinned: chat.pinned,
          archived: chat.archived,
          startedOnDeviceId: chat.startedOnDeviceId,
          startedOnDeviceName: chat.startedOnDeviceName,
        },
        open: (id, mode) => openObjectAction(deps.navActions, { kind: row.kind, id, mode }),
      })
    }
    return isObjectKind(row.kind) ? previewOfKind(row.kind, row.id) : null
  }

  /** A kind whose search result previews as its own record dock item declares `searchPreviewDockItem` (KIND-2). */
  function previewOfKind<K extends ObjectKind>(kind: K, id: string): DockListItem | null {
    return kindHookIfDeclared(uiHooks, kind, 'searchPreviewDockItem')?.(id, rowDockContext) ?? null
  }

  function scoped<Row extends object>(row: Row, item: DockListItem): DockListItem {
    return deps.vaultRowScope ? deps.vaultRowScope.scopeItem(rowVaultId(row), item) : item
  }

  function searchResultDockItem(row: WorkspaceIndexSearchRow): DockListItem {
    const previewItem = searchResultPreviewItem(row)
    return scoped(row, listRowItem({
      ...previewItem,
      id: row.id,
      title: searchResultRowTitle(row),
      meta: previewItem?.meta ?? searchResultRowMeta(row),
      metaItems: previewItem?.metaItems ?? searchResultRowMetaItems(row),
      kind: row.kind,
      open: (id, mode) => openObjectAction(deps.navActions, { kind: row.kind, id, mode }),
    }))
  }

  function listPanelItemsForSection(section: WorkspaceSection): DockListItem[] {
    const kind = objectListKindForSection(section)
    return isBundledReadModelObjectListKind(kind) ? listItemsOfKind(kind) : []
  }

  function listItemsOfKind<K extends BundledReadModelObjectListKind>(kind: K): DockListItem[] {
    const hook = kindHookIfDeclared(uiHooks, kind, 'listDockItems')
    return hook ? hook(deps.rows[kind], rowDockContext) : deps.rows[kind].map((row) => scoped(row, rowDockItem(kind, row)))
  }

  return {
    taskDockItem,
    noteRowDockItem,
    projectDockItem,
    transcriptDockItem,
    transcriptPreviewMetaItems,
    rowDockItem,
    searchResultDockItem,
    paperDockItem,
    listPanelItemsForSection,
  }
}

export function makeListBodyBuilders(deps: ListBodyBuildersDeps): ListPanelBodyBuilders {
  function updateGlobalSearchDraft(value: string) {
    deps.setGlobalSearchDraft(value)
    deps.setGlobalSearchQuery(value.trim())
    deps.dock.clearSearchPagination()
  }

  function renderMainDockList(items: DockListItem[], paginationKey: string, emptyLabel: string | undefined, more?: DockListMore, onSelectTag?: (tag: string) => void, addNote?: InlineNoteScope): ReactNode {
    return deps.dock.renderDockList(items, { className: 'main-dock-list', paginationKey, emptyLabel, ...(more ? { more } : {}), ...(onSelectTag ? { onSelectTag } : {}), ...(addNote ? { addNote } : {}) })
  }

  /** The Notes list's "Add note…" scope, from its filters (search results get no row). */
  function noteAddScopeForSection(section: Parameters<typeof objectListKindForSection>[0]): InlineNoteScope | undefined {
    return inlineNoteListAddScope(objectListKindForSection(section), deps.objectListFiltersByKind)
  }

  /** A section's main list filters by tag when its kind has a tags field (task, note). */
  function tagSelectorForSection(section: Parameters<typeof objectListKindForSection>[0]): ((tag: string) => void) | undefined {
    const kind = objectListKindForSection(section)
    const { selectListTag } = deps
    if (!kind || !selectListTag || !objectSchemas[kind].fields.some((field) => field.key === 'tags')) return undefined
    return (tag) => selectListTag(kind, tag)
  }

  /**
   * Every list panel, a section's primary included, highlights only the row it opened itself
   * (APP-2: keyed by its state key), never the window's open object of the kind. A row of
   * another mounted vault is never selected (it opens by bringing its vault forward).
   */
  function withOwnSelection(items: DockListItem[], key: string): DockListItem[] {
    const { listSelectionForKey, setListSelectionForKey } = deps
    if (!listSelectionForKey || !setListSelectionForKey) return items
    const selectedId = listSelectionForKey(key)
    const select = (item: DockListItem) => { if (!item.foreignVault) setListSelectionForKey(key, item.id) }
    return items.map((item) => ({
      ...item,
      selected: Boolean(selectedId) && !item.foreignVault && item.id === selectedId,
      onClick: () => {
        select(item)
        item.onClick()
      },
      ...(item.onOpenWithMode ? {
        onOpenWithMode: (mode: WorkspaceOpenMode) => {
          select(item)
          item.onOpenWithMode?.(mode)
        },
      } : {}),
    }))
  }

  /** A calendar list panel's view: an instance's own (APP-2), else the section's. */
  function calendarViewForPanel(panel: Extract<WorkspacePanel, { type: 'list' }>) {
    const { calendarViewForKey, updateCalendarViewForKey, calendarEntriesFor } = deps
    if (isListPanelInstance(panel) && calendarViewForKey && updateCalendarViewForKey && calendarEntriesFor) {
      const key = listPanelStateKey(panel)
      const view = calendarViewForKey(key)
      const search = deps.taskListSearchForKey(key)
      return {
        listKey: key,
        search, mode: view.mode, filters: view.filters, anchor: view.anchor,
        setSearch: (value: string) => deps.setTaskListSearchForKey(key, value),
        setMode: (mode: CalendarMode) => updateCalendarViewForKey(key, { mode }),
        setAnchor: (anchor: Date) => updateCalendarViewForKey(key, { anchor }),
        setFilter: (filter: CalendarFilterKey, value: boolean) => updateCalendarViewForKey(key, { filters: withCalendarFilter(view.filters, filter, value) }),
        ...calendarEntriesFor(search, view.filters, view.anchor),
      }
    }
    return {
      listKey: 'main:calendar',
      search: deps.workspaceSearch.calendar ?? '', mode: deps.calendarMode, filters: deps.calendarFilters, anchor: deps.calendarAnchor,
      setSearch: (value: string) => deps.updateWorkspaceSearch('calendar', value),
      setMode: deps.setCalendarMode,
      setAnchor: deps.setCalendarAnchor,
      setFilter: deps.updateCalendarFilter,
      calendarEntriesByDate: deps.calendarEntriesByDate,
      filteredCalendarDates: deps.filteredCalendarDates,
      truncatedKinds: deps.calendarTruncatedKinds,
      availability: deps.calendarListAvailability,
    }
  }

  function buildCalendarListBody(panel: Extract<WorkspacePanel, { type: 'list' }>) {
    const meta = deps.workspaceSectionMeta.calendar
    if (!meta) return null
    const view = calendarViewForPanel(panel)
    const calendarItems = view.filteredCalendarDates.map(([date, entries]) => listRowItem({
      id: date,
      title: formatLocalDate(date, 'weekdayDate'),
      meta: calendarSummary(entries),
      open: deps.openDatePanel,
      openWithMode: false,
    }))
    const calendarListKey = `${view.listKey}:${view.search}:${JSON.stringify(view.filters)}:${calendarItems.length}:${calendarItems.slice(0, 8).map((item) => item.id).join(',')}:${calendarItems.slice(-8).map((item) => item.id).join(',')}`
    return deps.renderPanelShell(panel, meta.title, meta.icon, (
      <Suspense fallback={listViewLoading}><CalendarPanel
        monthLabel={formatLocalDate(view.anchor, 'monthYear')}
        calendarMode={view.mode}
        onSetMode={view.setMode}
        onPrevMonth={() => view.setAnchor(new Date(view.anchor.getFullYear(), view.anchor.getMonth() - 1, 1))}
        onNextMonth={() => view.setAnchor(new Date(view.anchor.getFullYear(), view.anchor.getMonth() + 1, 1))}
        searchControl={deps.renderDockSearch({
          label: meta.searchLabel, value: view.search, placeholder: meta.searchPlaceholder,
          onChange: view.setSearch, className: 'calendar-filter',
        })}
        filters={view.filters}
        onFilterChange={view.setFilter}
        workspaceReady={deps.workspaceReady}
        visibleDates={monthGridDates(view.anchor)}
        currentMonth={view.anchor.getMonth()}
        calendarEntriesByDate={view.calendarEntriesByDate}
        isDateVisible={(key: string) => !view.search.trim() || view.filteredCalendarDates.some(([dateKey]) => dateKey === key)}
        onOpenDate={deps.openDatePanel}
        onDayContextMenu={deps.openCalendarDayContextMenu}
        truncatedKinds={view.truncatedKinds}
        listView={renderMainDockList(calendarItems, calendarListKey, readModelListAvailabilityLabel(view.availability) ?? 'No matches')}
      /></Suspense>
    ), undefined, undefined, undefined, undefined, true, { bodyRole: 'list' })
  }

  /** A search list panel's query, filters, rows and paging: an instance's own (APP-2), else the section's. */
  function searchViewForPanel(panel: Extract<WorkspacePanel, { type: 'list' }>) {
    const key = listPanelStateKey(panel)
    const { scopedSearchFiltersForKey, globalSearchRowsFor } = deps
    if (isListPanelInstance(panel) && scopedSearchFiltersForKey && globalSearchRowsFor) {
      const draft = deps.taskListSearchForKey(key)
      const query = draft.trim()
      const filters = scopedSearchFiltersForKey(key)
      const paging = (deps.listVaults && deps.listVaults.vaults.length > 1 ? deps.listVaults.paging : undefined) ?? deps.listPaging
      const pagingId = `search:${key}`
      const queryKey = JSON.stringify({ query, filters })
      const limit = paging?.limitFor(pagingId, queryKey) ?? READ_MODEL_GLOBAL_SEARCH_LIMIT
      // Always ask, including an empty query, so a loading or down index is not "Enter a search".
      // An empty query's rows stay hidden: that read can return rows, and this box still means "type to search".
      const result = globalSearchRowsFor(query, filters, limit)
      const rows = query ? result.rows : []
      const more: DockListMore | undefined = paging
        ? { key: `${pagingId}:${queryKey}`, hasMore: rows.length >= limit, onLoadMore: () => paging.loadMore(pagingId, queryKey) }
        : undefined
      return {
        key, listKey: key, filterKey: key, scoped: true, draft, query, filters, rows, availability: readModelAnswerAvailability(result), more,
        setDraft: (value: string) => {
          deps.setTaskListSearchForKey(key, value)
          deps.dock.clearSearchPagination()
        },
        filterActive: deps.scopedSearchFiltersAreActiveForKey?.(key) ?? false,
      }
    }
    return {
      key, listKey: 'main:search', filterKey: 'main:search', scoped: false,
      draft: deps.globalSearchDraft, query: deps.globalSearchQuery, filters: deps.globalSearchFilters, rows: deps.globalSearchRows, availability: deps.globalSearchAvailability, more: deps.mergedSearchMore,
      setDraft: updateGlobalSearchDraft,
      filterActive: undefined,
    }
  }

  function buildGlobalSearchListBody(panel: Extract<WorkspacePanel, { type: 'list' }>) {
    const meta = deps.workspaceSectionMeta.search
    if (!meta) return null
    const view = searchViewForPanel(panel)
    const items = withOwnSelection(view.rows.map(deps.factories.searchResultDockItem), view.key)
    const searchResultIds = items.map((item) => item.id)
    const searchListKey = `${view.listKey}:${view.query}:${JSON.stringify(view.filters)}:${searchResultIds.length}:${searchResultIds.slice(0, 8).join(',')}:${searchResultIds.slice(-8).join(',')}`
    return deps.renderPanelShell(panel, meta.title, meta.icon, (
      <ObjectListPanel>
        <div className="dock-list-controls">
          {deps.renderListFilterButton({
            key: view.filterKey, label: 'Search', kind: 'search', scope: 'main',
            ...(view.scoped ? { scoped: true, active: view.filterActive } : {}),
          })}
          {deps.renderDockSearch({
            label: meta.searchLabel,
            value: view.draft,
            placeholder: meta.searchPlaceholder,
            onChange: view.setDraft,
          })}
          {deps.dock.renderDockListSelectionToggle(searchListKey, items)}
          <span className="dock-list-trailing-action">{deps.renderPanelExpandAction(panel)}</span>
        </div>
        {renderMainDockList(items, searchListKey, readModelListAvailabilityLabel(view.availability) ?? (view.query ? 'No matches' : 'Enter a search'), view.more)}
        <SemanticIndexNotice />
      </ObjectListPanel>
    ), undefined, undefined, undefined, undefined, false, { bodyRole: 'list' })
  }

  function isSectionFiltered(section: WorkspaceSection): boolean {
    const searchActive = (deps.workspaceSearch[section] ?? '').trim().length > 0
    if (searchActive) return true
    const kind = objectListKindForSection(section)
    return kind ? objectListFiltersByKindAreActive(deps.objectListFiltersByKind, kind) : false
  }

  function availabilityLabelForSection(section: WorkspaceSection): string | undefined {
    return readModelListAvailabilityLabel(deps.mainListAvailability?.(section))
  }

  function emptyLabelForSection(section: WorkspaceSection): string | undefined {
    return availabilityLabelForSection(section) ?? objectListEmptyLabel(section, isSectionFiltered(section))
  }

  function taskListPanelContext(panel: Extract<WorkspacePanel, { type: 'list' }>): TaskListPanelContext {
    if (!objectListSectionIsKind(panel.section, 'task')) {
      return {
        isTaskPanel: false,
        key: undefined,
        searchValue: '',
        model: null,
        filtered: false,
        listMode: 'list',
      }
    }

    const key = `main:${panel.id}`
    const searchValue = deps.taskListSearchForKey(key)
    const filters = deps.scopedTaskFiltersForKey(key)
    const listMode = filters.mode ?? deps.taskListMode
    // Merged across vaults: the list's vault filter picks the index. Merged or not,
    // "load more" grows the request one read-model cursor page at a time.
    const merged = deps.listVaults && deps.listVaults.vaults.length > 1 ? deps.listVaults : undefined
    const paging = merged?.paging ?? deps.listPaging
    const pagingId = `task:${key}`
    // The vault filter is this panel's own (APP-2), like its search and filters.
    const queryKey = JSON.stringify({ searchValue, filters, listMode, vault: merged?.filterFor(panel.id) ?? '' })
    // Every task list keeps its own selection (APP-2), never the window's open task.
    const { listSelectionForKey, setListSelectionForKey } = deps
    const ownSelection = listSelectionForKey && setListSelectionForKey
      ? { selectedId: listSelectionForKey(key), select: (id: string) => setListSelectionForKey(key, id) }
      : null
    const readModel = merged ? merged.viewFor(panel.id) : deps.readModel
    const model = selectTaskListPanelModel({
      readModel,
      vaultRowScope: deps.vaultRowScope,
      search: searchValue,
      filters,
      today: deps.taskListToday,
      selectedTaskId: ownSelection?.selectedId ?? '',
      listMode,
      ...(deps.currentUserId ? { currentUserId: deps.currentUserId } : {}),
      openTaskPanel: ownSelection
        ? (id: string, mode?: WorkspaceOpenMode) => {
          ownSelection.select(id)
          deps.openTaskPanel(id, mode)
        }
        : deps.openTaskPanel,
      ...(paging ? { limit: paging.limitFor(pagingId, queryKey) } : {}),
    })

    return {
      isTaskPanel: true,
      key,
      searchValue,
      model,
      filtered: searchValue.trim().length > 0 || deps.scopedTaskFiltersAreActiveForKey(key),
      listMode,
      filters,
      readModel,
      ...(paging ? { more: { key: `${pagingId}:${queryKey}`, totalCount: model.result.totalCount, onLoadMore: () => paging.loadMore(pagingId, queryKey) } } : {}),
    }
  }

  /** A list panel instance's own rows, search, filters, paging and selection (APP-2);
   *  null for a section's primary list panel, which keeps the shared state. */
  function objectListInstanceContext(panel: Extract<WorkspacePanel, { type: 'list' }>): ObjectListInstanceContext | null {
    const kind = objectListKindForSection(panel.section)
    const {
      scopedObjectListFiltersForKey, scopedObjectListFiltersAreActiveForKey, listSelectionForKey, setListSelectionForKey, listPanelInstanceFactories,
    } = deps
    if (!isBundledReadModelObjectListKind(kind) || !isListPanelInstance(panel)) return null
    if (!scopedObjectListFiltersForKey || !scopedObjectListFiltersAreActiveForKey || !listSelectionForKey || !setListSelectionForKey || !listPanelInstanceFactories) return null
    const key = listPanelStateKey(panel)
    const searchValue = deps.taskListSearchForKey(key)
    const filters = scopedObjectListFiltersForKey(kind, key)
    const merged = deps.listVaults && deps.listVaults.vaults.length > 1 ? deps.listVaults : undefined
    const paging = merged?.paging ?? deps.listPaging
    const pagingId = `${kind}:${key}`
    const queryKey = JSON.stringify({ searchValue, filters, vault: merged?.filterFor(panel.id) ?? '' })
    const limit = paging ? paging.limitFor(pagingId, queryKey) : READ_MODEL_MAIN_LIST_LIMIT
    const rows = pagedObjectReadModelListRows(merged ? merged.viewFor(panel.id) : deps.readModel, {
      searchValuesByKind: objectListSearchValuesByKind({ [panel.section]: searchValue }),
      filtersByKind: { [kind]: filters } as Parameters<typeof pagedObjectReadModelListRows>[1]['filtersByKind'],
      today: deps.taskListToday,
    }, [{ kind, limit }])
    const selectedId = listSelectionForKey(key)
    const items = withOwnSelection(listPanelInstanceFactories(rows, { kind, filters, selectedId }).listPanelItemsForSection(panel.section), key)
    return {
      key,
      kind,
      searchValue,
      filters,
      items,
      filtered: searchValue.trim().length > 0 || scopedObjectListFiltersAreActiveForKey(kind, key),
      ...(paging ? { more: { key: `${pagingId}:${queryKey}`, pageLimit: limit, onLoadMore: () => paging.loadMore(pagingId, queryKey) } } : {}),
    }
  }

  function objectListInstanceControlOptions(panel: Extract<WorkspacePanel, { type: 'list' }>, context: ObjectListInstanceContext): DockListControlOptions {
    return {
      listId: panel.id,
      hasUnfilteredItems: deps.hasUnfilteredMainListItems(panel.section),
      filterKey: context.key,
      filterScoped: true,
      filterActive: deps.scopedObjectListFiltersAreActiveForKey?.(context.kind, context.key) ?? false,
      searchValue: context.searchValue,
      onSearchChange: (value) => deps.setTaskListSearchForKey(context.key, value),
    }
  }

  function taskListEmptyLabel(context: TaskListPanelContext): string | undefined {
    if (!context.isTaskPanel) return undefined
    return readModelListAvailabilityLabel(context.model?.result) ?? (context.filtered ? 'No tasks match' : 'No tasks')
  }

  function listControlOptionsForPanel(panel: Extract<WorkspacePanel, { type: 'list' }>, context: TaskListPanelContext): DockListControlOptions {
    const hasUnfilteredItems = deps.hasUnfilteredMainListItems(panel.section)
    if (!context.isTaskPanel) return { listId: panel.id, hasUnfilteredItems }
    return {
      listId: panel.id,
      hasUnfilteredItems,
      filterKey: context.key,
      filterActive: deps.scopedTaskFiltersAreActiveForKey(context.key),
      searchValue: context.searchValue,
      onSearchChange: (value) => deps.setTaskListSearchForKey(context.key, value),
    }
  }

  function mainListPaginationKeyForPanel(panel: Extract<WorkspacePanel, { type: 'list' }>, items: DockListItem[], context: TaskListPanelContext): string {
    const paginationKey = deps.dock.mainListPaginationKey(
      panel.section,
      items,
      context.isTaskPanel ? { filters: deps.scopedTaskFiltersForKey(context.key) } : undefined,
    )
    return context.isTaskPanel ? `${panel.id}:${paginationKey}` : paginationKey
  }

  function listSelectionToggleForPanel(panel: Extract<WorkspacePanel, { type: 'list' }>, key: string, items: DockListItem[], context: TaskListPanelContext): ReactNode {
    const taskPlanningGroups = context.model?.planningGroups ?? []
    if (!deps.hasUnfilteredMainListItems(panel.section) || taskPlanningGroups.length > 0) return null
    return deps.dock.renderDockListSelectionToggle(key, items)
  }

  function renderTaskPlanningGroups(groups: readonly TaskPlanningGroup[], mainListKey: string, taskItemsById: Map<string, DockListItem>, emptyLabel: string | undefined, onSelectTag?: (tag: string) => void): ReactNode {
    if (groups.length === 0) return null
    return (
      <div className="task-planning-groups" aria-label="Task planning groups">
        {groups.map((group) => {
          const groupItems = group.tasks.map((task) => taskItemsById.get(task.id) ?? deps.factories.taskDockItem(task))
          const groupKey = `${mainListKey}:${group.id}`
          return (
            <section className="task-planning-group" aria-label={group.label} key={group.id}>
              <div className="task-planning-group-header">
                <h2>{group.label}</h2>
                <span>{group.tasks.length}</span>
              </div>
              {deps.dock.renderDockList(groupItems, { className: 'main-dock-list task-planning-list', paginationKey: groupKey, emptyLabel, ...(onSelectTag ? { onSelectTag } : {}) })}
            </section>
          )
        })}
      </div>
    )
  }

  function taskListAddScope(context: TaskListPanelContext, status?: TaskStatus): InlineTaskScope | undefined {
    if (!context.isTaskPanel) return undefined
    return inlineTaskScopeFromList({
      filters: context.filters,
      today: deps.taskListToday,
      listMode: context.listMode,
      ...(status ? { status } : {}),
    })
  }

  function renderTaskListBody(
    context: TaskListPanelContext,
    items: DockListItem[],
    mainListKey: string,
    emptyLabel: string | undefined,
    taskPlanningGroups: readonly TaskPlanningGroup[],
    taskItemsById: Map<string, DockListItem>,
    more?: DockListMore,
    onSelectTag?: (tag: string) => void,
    addNote?: InlineNoteScope,
  ): ReactNode {
    const addScope = taskListAddScope(context)
    const addRow = addScope ? deps.dock.renderAddTaskRow?.(addScope) ?? null : null
    const fallback = renderMainDockList(items, mainListKey, emptyLabel, more, onSelectTag, addNote)
    if (!context.isTaskPanel) return fallback
    if (context.listMode === 'board' && context.model) {
      const columns = groupTasksForBoard(context.model.tasks).map((column) => ({
        status: column.status,
        label: column.label,
        count: column.tasks.length,
        content: deps.dock.renderDockList(
          column.tasks.map((task) => taskItemsById.get(task.id) ?? deps.factories.taskDockItem(task)),
          {
            className: 'main-dock-list task-board-list',
            paginationKey: `${mainListKey}:board:${column.status}`,
            emptyLabel: 'No tasks',
            addTask: taskListAddScope(context, column.status),
            ...(onSelectTag ? { onSelectTag } : {}),
          },
        ),
      }))
      return (
        <Suspense fallback={listViewLoading}><TaskBoardView
          columns={columns}
          workspaceReady={deps.workspaceReady}
          onMoveTask={deps.dock.saveTaskStatusById}
          fallback={(
            <>
              {addRow}
              {fallback}
            </>
          )}
        /></Suspense>
      )
    }
    if (context.listMode === 'calendar') {
      return (
        <>
        {addRow}
        <Suspense fallback={listViewLoading}><TaskCalendarView
          queryMonth={(anchor) => selectTaskCalendarPanelModel({
            readModel: context.readModel,
            search: context.searchValue,
            filters: deps.scopedTaskFiltersForKey(context.key),
            anchor,
            today: deps.taskListToday,
            ...(deps.currentUserId ? { currentUserId: deps.currentUserId } : {}),
          })}
          workspaceReady={deps.workspaceReady}
          onOpenDate={deps.openDatePanel}
          onOpenTask={(taskId, mode) => deps.openTaskPanel(taskId, mode)}
          fallback={fallback}
        /></Suspense>
        </>
      )
    }
    const groups = renderTaskPlanningGroups(taskPlanningGroups, mainListKey, taskItemsById, emptyLabel, onSelectTag)
    return (
      <>
        {addRow}
        {groups ?? fallback}
      </>
    )
  }

  /** The kind's labelled create commands (KIND-2: its list config): not a second bare "+" under the toolbar's New button. */
  function renderListCreateTemplates(kind: ObjectKind | null | undefined): ReactNode {
    if (!kind) return null
    return objectListCreateTemplates(kind).map((template) => (
      <TextButton
        key={template.id}
        data-list-template={template.id}
        className="object-list-secondary-action"
        icon={iconForObjectKind(kind, { size: 13 })}
        disabled={!deps.workspaceReady}
        onClick={() => deps.createFromListTemplate(kind, template.id)}
      >
        {template.label}
      </TextButton>
    ))
  }

  /** Routines' "All runs" filter, and the reports list's way back (`objectListSectionSwitch`): one sidebar entry, two views. */
  function renderListSectionSwitch(section: WorkspaceSection): ReactNode {
    const switchTo = objectListSectionSwitch(section)
    if (!switchTo) return null
    return (
      <TextButton
        data-list-section-switch={switchTo.target}
        className="object-list-secondary-action"
        disabled={!deps.workspaceReady}
        onClick={() => deps.openListSection(switchTo.target)}
      >
        {switchTo.label}
      </TextButton>
    )
  }

  /** A chats list panel's search: an instance's own (APP-2), else the section's. The panel queries the read model with it. */
  function chatListViewForPanel(panel: Extract<WorkspacePanel, { type: 'list' }>) {
    if (panel.section === 'chats' && isListPanelInstance(panel)) {
      const key = listPanelStateKey(panel)
      return { search: deps.taskListSearchForKey(key), setSearch: (value: string) => deps.setTaskListSearchForKey(key, value) }
    }
    return {
      search: deps.workspaceSearch.chats ?? '',
      setSearch: (value: string) => deps.updateWorkspaceSearch('chats', value),
    }
  }

  function buildListPanelBody(panel: Extract<WorkspacePanel, { type: 'list' }>) {
    if (panel.section === 'calendar') return buildCalendarListBody(panel)
    if (panel.section === 'search') return buildGlobalSearchListBody(panel)
    const sectionConfig = objectListSectionConfig(panel.section)
    const meta = deps.workspaceSectionMeta[panel.section] ?? {
      title: sectionConfig?.label ?? panel.section,
      icon: null,
      searchLabel: sectionConfig ? `Search ${sectionConfig.label.toLowerCase()}` : 'Search',
      searchPlaceholder: 'Search',
    }
    const taskContext = taskListPanelContext(panel)
    const instance = taskContext.isTaskPanel ? null : objectListInstanceContext(panel)
    const items = taskContext.isTaskPanel
      ? (taskContext.model?.items ?? [])
      : instance?.items ?? withOwnSelection(deps.factories.listPanelItemsForSection(panel.section), listPanelStateKey(panel))
    // An instance's pagination and selection-mode key is its own (APP-2).
    const mainListKey = instance
      ? `${panel.id}:${deps.dock.mainListPaginationKey(panel.section, items, { filters: instance.filters })}`
      : mainListPaginationKeyForPanel(panel, items, taskContext)
    const emptyLabel = taskListEmptyLabel(taskContext)
      ?? (instance ? availabilityLabelForSection(panel.section) ?? objectListEmptyLabel(panel.section, instance.filtered) : emptyLabelForSection(panel.section))
    const taskPlanningGroups = taskContext.model?.planningGroups ?? []
    const taskItemsById = taskContext.model?.taskItemsById ?? new Map<string, DockListItem>()
    const chats = chatListViewForPanel(panel)
    const fileDrop = panel.section === 'sources' && deps.onSourceFilesDropped ? fileDropProps(deps.onSourceFilesDropped) : {}

    return deps.renderPanelShell(panel, meta.title, meta.icon, (
      <ObjectListPanel {...fileDrop}>
        {panel.section === 'chats' ? (
          <ChatListPanel
            disabled={!deps.workspaceReady}
            renderDictationButton={deps.transcription.dictationButton}
            searchValue={chats.search}
            onSearchChange={chats.setSearch}
            onOpenThread={(chatId, mode) => openChatAction(deps.navActions, chatId, mode)}
            showSearch={deps.hasUnfilteredMainListItems('chats')}
            readModel={deps.readModel}
            projectOptions={deps.listProjectOptions}
            projectLabel={deps.projectNameFor}
            openThreads={deps.workspacePanels
              .filter((item): item is Extract<WorkspacePanel, { type: 'chat' }> => item.type === 'chat')
              .map((item) => ({ remoteId: item.chatId }))}
            trailingAction={deps.renderPanelExpandAction(panel)}
            renderDockList={deps.dock.renderDockList}
            renderSelectionToggle={deps.dock.renderDockListSelectionToggle}
          />
        ) : (
          <>
            {deps.renderDockListControls(
              panel.section,
              deps.renderPanelExpandAction(panel),
              listSelectionToggleForPanel(panel, mainListKey, items, taskContext),
              instance ? objectListInstanceControlOptions(panel, instance) : listControlOptionsForPanel(panel, taskContext),
            )}
            {renderListCreateTemplates(objectListKindForSection(panel.section))}
            {renderListSectionSwitch(panel.section)}
            {renderTaskListBody(taskContext, items, mainListKey, emptyLabel, taskPlanningGroups, taskItemsById, taskContext.isTaskPanel ? taskContext.more : instance ? instance.more : deps.mergedListMore?.[objectListKindForSection(panel.section) ?? ''], instance ? undefined : tagSelectorForSection(panel.section), instance ? undefined : noteAddScopeForSection(panel.section))}
          </>
        )}
      </ObjectListPanel>
    ), undefined, undefined, undefined, undefined, false, { bodyRole: 'list' })
  }

  return {
    buildListPanelBody,
    buildCalendarListBody,
    buildGlobalSearchListBody,
    updateGlobalSearchDraft,
  }
}
