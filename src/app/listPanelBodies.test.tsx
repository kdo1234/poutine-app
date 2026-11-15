import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeDockItemFactories, makeListBodyBuilders, makeListPanelInstanceFactories, type ListBodyBuildersDeps } from './listPanelBodies'
import type { WorkspacePanel } from './types'
import { readModelListResult, readModelQuerySource, testVaultReadModelOf } from '../test/readModelTestUtils'
import { testReadModelView } from '../test/readModelTestClient'
import type { ReadModelView } from '../services/readModel/client/types'
import type { PaperListRow, ProjectListRow } from '../services/readModel'
import { noteRecordFixture, taskRecordFixture, reportRecord } from '../test/recordFixtures'
import { chatDockItem } from '../components/dockItem'
import { bundledReadModelObjectListKinds, defaultObjectListFilters, defaultObjectListFiltersByKind, objectListCreateTemplates } from '../domain/objectListConfig'
import { paperListTitle } from '../domain/references'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { readModelListLoadingLabel } from './readModelListRows'
import { at } from '../test/at';
import { render, screen } from '@testing-library/react'
import { SemanticIndexNoticeContext } from './semanticIndexNoticeContext'

let emptyReadModel!: ReadModelView

beforeAll(async () => {
  emptyReadModel = testReadModelView(await testVaultReadModelOf([]))
})

/** No real SQL error or pending read to stage; this view only supplies that listRows answer. */
function listRowsAvailabilityView(availability: 'failed' | 'loading'): ReadModelView {
  if (availability === 'loading') {
    const view: ReadModelView = {
      scope: 'vault_test',
      read: () => undefined,
      state: () => ({ data: undefined, status: 'loading', error: undefined, isFetching: true }),
      withScope: () => view,
    }
    return view
  }
  return readModelQuerySource((input) => readModelListResult(input, [], { error: 'SQLite task read model is unavailable.' }))
}

function defaultListBodyDeps(overrides: Record<string, unknown> = {}): ListBodyBuildersDeps {
  return {
    workspaceReady: true,
    workspaceSectionMeta: {
      tasks: { title: 'Tasks', icon: null, searchLabel: 'Search tasks', searchPlaceholder: 'Search' },
      notes: { title: 'Notes', icon: null, searchLabel: 'Search notes', searchPlaceholder: 'Search' },
    },
    workspaceSearch: {},
    updateWorkspaceSearch: vi.fn(),
    renderPanelShell: (_panel: WorkspacePanel, _title: string, _icon: unknown, children: unknown) => children,
    renderDockSearch: vi.fn(() => null),
    renderListFilterButton: vi.fn(() => null),
    renderDockListControls: vi.fn(() => null),
    renderPanelExpandAction: vi.fn(() => null),
    dock: {
      renderDockList: vi.fn(() => null),
      renderDockListSelectionToggle: vi.fn(() => 'selection-toggle'),
      mainListPaginationKey: vi.fn(() => 'tasks'),
      clearSearchPagination: vi.fn(),
      saveTaskStatusById: vi.fn(),
    },
    transcription: { dictationButton: vi.fn(() => null) },
    readModel: emptyReadModel,
    taskListSearchForKey: vi.fn(() => ''),
    scopedTaskFiltersForKey: vi.fn(() => ({ archive: 'active', mode: 'list', status: 'all', due: 'all', priority: 'all', sort: 'updated', direction: 'desc', projectId: '', assigneeId: '' })),
    scopedTaskFiltersAreActiveForKey: vi.fn(() => false),
    taskListFiltersAreActive: vi.fn(() => false),
    taskListMode: 'list',
    taskListToday: '2026-06-27',
    selectedObjectIds: {},
    objectListFiltersByKind: defaultObjectListFiltersByKind(),
    openTaskPanel: vi.fn(),
    factories: { listPanelItemsForSection: vi.fn(() => []) },
    hasUnfilteredMainListItems: vi.fn(() => true),
    ...overrides,
  } as unknown as ListBodyBuildersDeps
}



describe('makeListBodyBuilders task SQL list behavior', () => {
  it('pages a single-vault task list past the first 250 rows through the read model', async () => {
    const tasks = Array.from({ length: 501 }, (_, index) => taskRecordFixture({
      id: `task_p${String(index).padStart(4, '0')}`,
      name: `Task ${index}`,
    }))
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const loadMore = vi.fn()
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      readModel: testReadModelView(await testVaultReadModelOf(tasks)),
      listPaging: { limitFor: vi.fn(() => 500), loadMore },
    }))

    builders.buildListPanelBody({ id: 'panel_tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })

    const items = renderDockList.mock.calls[0]?.[0] as Array<{ id: string }>
    const options = renderDockList.mock.calls[0]?.[1] as { more?: { totalCount?: number; onLoadMore: () => void } } | undefined
    // Each statement stays at 200 rows. A caller that asks for 500 gets that page by walking statements, and the rest stays behind load-more.
    expect(items).toHaveLength(500)
    expect(options?.more).toMatchObject({ totalCount: 501 })
    options?.more?.onLoadMore()
    expect(loadMore).toHaveBeenCalledWith('task:main:panel_tasks', expect.any(String))
  })

  it('shows task read-model query errors as the empty state instead of silently rendering no tasks', () => {
    const emptyLabels: string[] = []
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      dock: {
        renderDockList: vi.fn((_items, options) => {
          if (options?.emptyLabel) emptyLabels.push(options.emptyLabel)
          return null
        }),
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      readModel: listRowsAvailabilityView('failed'),
    }))

    builders.buildListPanelBody({ id: 'panel_tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })

    expect(emptyLabels).toContain(readModelUnavailableMessage)
  })

  it('passes current user context to task list filters', async () => {
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      // assigneeId equal to currentUserId is the my-tasks clause, which also includes unassigned tasks.
      readModel: testReadModelView(await testVaultReadModelOf([
        taskRecordFixture({ id: 'task_mine', name: 'Mine', assignees: ['person_alex'] }),
        taskRecordFixture({ id: 'task_other', name: 'Other', assignees: ['person_other'] }),
      ])),
      currentUserId: 'person_alex',
      scopedTaskFiltersForKey: vi.fn(() => ({ archive: 'active', mode: 'list', status: 'all', due: 'all', priority: 'all', sort: 'updated', direction: 'desc', projectId: '', assigneeId: 'person_alex' })),
    }))

    builders.buildListPanelBody({ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })

    const items = renderDockList.mock.calls[0]?.[0] as Array<{ id: string }>
    expect(items.map((item) => item.id)).toEqual(['task_mine'])
  })

  it('renders main-list selection toggle when task list rows are shown directly', async () => {
    const toggle = vi.fn(() => 'selection-toggle')
    const controls = vi.fn((..._args: unknown[]) => null)
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      renderDockListControls: controls,
      dock: {
        renderDockList: vi.fn(() => null),
        renderDockListSelectionToggle: toggle,
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      readModel: testReadModelView(await testVaultReadModelOf([
        taskRecordFixture({ id: 'task_1', name: 'Task 1' }),
      ])),
    }))

    builders.buildListPanelBody({ id: 'panel_tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })

    expect(toggle).toHaveBeenCalledOnce()
    expect(controls.mock.calls[0]?.[2]).toBe('selection-toggle')
  })

  it('scopes an add-task row to the task list, and each board column to its status', async () => {
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const renderAddTaskRow = vi.fn((..._args: unknown[]) => null)
    const listFilters = {
      archive: 'active', mode: 'list', status: 'open', due: 'today', priority: 'urgent',
      sort: 'updated', direction: 'desc', projectId: 'project_house', assigneeId: 'person_alex',
    }
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      dock: {
        renderDockList,
        renderAddTaskRow,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      scopedTaskFiltersForKey: vi.fn(() => listFilters),
      readModel: testReadModelView(await testVaultReadModelOf([
        taskRecordFixture({ id: 'task_1', name: 'Task 1' }),
      ])),
    }))
    builders.buildListPanelBody({ id: 'panel_tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })
    expect(renderAddTaskRow).toHaveBeenCalledWith({
      projectId: 'project_house',
      assignees: ['person_alex'],
      dueDate: '2026-06-27',
      urgent: true,
      status: 'open',
    })
    expect(renderDockList.mock.calls[0]?.[1]).not.toHaveProperty('addTask')

    renderDockList.mockClear()
    const board = makeListBodyBuilders(defaultListBodyDeps({
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      scopedTaskFiltersForKey: vi.fn(() => ({ ...listFilters, mode: 'board', status: 'all', due: 'all', priority: 'all', assigneeId: '' })),
      readModel: testReadModelView(await testVaultReadModelOf([])),
    }))
    board.buildListPanelBody({ id: 'panel_tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })
    const statuses = renderDockList.mock.calls.map((call) => (call[1] as { addTask?: { status?: string } } | undefined)?.addTask?.status)
    expect(statuses).toEqual(expect.arrayContaining(['new', 'open', 'done']))
  })

  it('does not render the main-list selection toggle when task planning groups are shown', async () => {
    const toggle = vi.fn(() => 'selection-toggle')
    const controls = vi.fn((..._args: unknown[]) => null)
    const renderDockList = vi.fn(() => null)
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      renderDockListControls: controls,
      dock: {
        renderDockList,
        renderDockListSelectionToggle: toggle,
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      readModel: testReadModelView(await testVaultReadModelOf([
        taskRecordFixture({ id: 'task_1', name: 'Task 1', dueDate: '2026-06-27' }),
      ])),
      // 'project' is a real planning mode (see taskPlanningModes); the old
      // 'planning' literal only produced groups via the pre-board `!== 'list'` check.
      scopedTaskFiltersForKey: vi.fn(() => ({ archive: 'active', mode: 'project', status: 'all', due: 'all', priority: 'all', sort: 'updated', direction: 'desc', projectId: '', assigneeId: '' })),
    }))

    builders.buildListPanelBody({ id: 'panel_tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })

    expect(toggle).not.toHaveBeenCalled()
    expect(controls.mock.calls[0]?.[2]).toBeNull()
    expect(renderDockList).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'task_1' })],
      expect.objectContaining({
        className: 'main-dock-list task-planning-list',
        paginationKey: 'panel_tasks:tasks:project:none',
      }),
    )
  })

  it('passes scoped task-panel filters to the dock pagination key', async () => {
    const scopedFilters = { archive: 'active', mode: 'list', status: 'done', due: 'all', priority: 'all', sort: 'updated', direction: 'desc', projectId: '', assigneeId: '' }
    const mainListPaginationKey = vi.fn(() => 'tasks-key')
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      dock: {
        renderDockList: vi.fn(() => null),
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey,
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      readModel: testReadModelView(await testVaultReadModelOf([
        taskRecordFixture({ id: 'task_1', name: 'Task 1', status: 'done' }),
        taskRecordFixture({ id: 'task_open', name: 'Still open', status: 'open' }),
      ])),
      scopedTaskFiltersForKey: vi.fn(() => scopedFilters),
    }))

    builders.buildListPanelBody({ id: 'panel_tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })

    expect(mainListPaginationKey).toHaveBeenCalledWith(
      'tasks',
      [expect.objectContaining({ id: 'task_1' })],
      { filters: scopedFilters },
    )
  })

  it('renders non-task main lists with the shared main list chrome', () => {
    const renderDockList = vi.fn(() => null)
    const item = { id: 'note_1', title: 'Note 1' }
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => 'selection-toggle'),
        mainListPaginationKey: vi.fn(() => 'notes-key'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      factories: { listPanelItemsForSection: vi.fn(() => [item]) },
      hasUnfilteredMainListItems: vi.fn(() => true),
    }))

    builders.buildListPanelBody({ id: 'list:notes', vaultId: 'vault_test', type: 'list', section: 'notes' })

    expect(renderDockList).toHaveBeenCalledWith([item], {
      className: 'main-dock-list',
      paginationKey: 'notes-key',
      emptyLabel: 'No notes',
      // The Notes list's "Add note…" row, scoped by its filters (none here).
      addNote: {},
    })
  })

  it('keeps two instances of the same list section on separate search, filters and selection (APP-2)', async () => {
    const searches: Record<string, string> = { 'main:list:notes:2': 'alpha', 'main:list:notes:3': 'beta' }
    const filters: Record<string, unknown> = { 'main:list:notes:2': { ...defaultObjectListFilters('note'), archive: 'archived' } }
    const selection: Record<string, string> = {}
    const setTaskListSearchForKey = vi.fn((key: string, value: string) => { searches[key] = value })
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const renderDockListControls = vi.fn((..._args: unknown[]) => null)
    const primaryItem = { id: 'note_shared', title: 'Shared', onClick: vi.fn() }
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      readModel: testReadModelView(await testVaultReadModelOf([
        noteRecordFixture({ id: 'note_alpha', body: 'alpha memo', archived: true }),
        noteRecordFixture({ id: 'note_alpha_active', body: 'alpha memo still open' }),
        noteRecordFixture({ id: 'note_beta', body: 'beta memo' }),
        noteRecordFixture({ id: 'note_beta_archived', body: 'beta memo filed', archived: true }),
      ])),
      workspaceSearch: { notes: 'shared' },
      taskListSearchForKey: (key: string) => searches[key] ?? '',
      setTaskListSearchForKey,
      scopedObjectListFiltersForKey: (kind: 'note', key: string) => filters[key] ?? defaultObjectListFilters(kind),
      scopedObjectListFiltersAreActiveForKey: (_kind: 'note', key: string) => Boolean(filters[key]),
      listSelectionForKey: (key: string) => selection[key] ?? '',
      setListSelectionForKey: (key: string, id: string) => { selection[key] = id },
      listPanelInstanceFactories: makeListPanelInstanceFactories({ selectedObjectIds: {}, openNotePanel: vi.fn(), openObjectKindPanel: vi.fn(), noteListMetaItems: () => [] } as unknown as Parameters<typeof makeDockItemFactories>[0], () => ''),
      renderDockListControls,
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn((section: string) => `${section}-key`),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      factories: { listPanelItemsForSection: vi.fn(() => [primaryItem]) },
    }))
    const build = (id: string) => builders.buildListPanelBody({ id, vaultId: 'vault_test', type: 'list', section: 'notes' })

    build('list:notes')
    build('list:notes:2')
    build('list:notes:3')

    // The primary keeps the section's shared search, filters and rows.
    expect(at(renderDockListControls.mock.calls, 0)[3]).toEqual({ listId: 'list:notes', hasUnfilteredItems: true })
    expect(at(renderDockList.mock.calls, 0)[0]).toEqual([{ ...primaryItem, selected: false, onClick: expect.any(Function) }])
    // Each instance searches, filters and pages by its own panel id.
    expect(at(renderDockListControls.mock.calls, 1)[3]).toMatchObject({ filterKey: 'main:list:notes:2', filterScoped: true, filterActive: true, searchValue: 'alpha' })
    expect(at(renderDockListControls.mock.calls, 2)[3]).toMatchObject({ filterKey: 'main:list:notes:3', filterScoped: true, filterActive: false, searchValue: 'beta' })
    const secondItems = at(renderDockList.mock.calls, 1)[0] as Array<{ id: string; selected?: boolean; onClick: () => void }>
    const thirdItems = at(renderDockList.mock.calls, 2)[0] as Array<{ id: string }>
    expect(secondItems.map((item) => item.id)).toEqual(['note_alpha'])
    expect(thirdItems.map((item) => item.id)).toEqual(['note_beta'])
    expect(at(renderDockList.mock.calls, 1)[1]).toMatchObject({ paginationKey: 'list:notes:2:notes-key' })
    expect(at(renderDockList.mock.calls, 2)[1]).toMatchObject({ paginationKey: 'list:notes:3:notes-key' })

    // Selecting a row in one instance, or typing in its search, leaves the others alone.
    at(secondItems, 0).onClick()
    expect(selection).toEqual({ 'main:list:notes:2': 'note_alpha' })
    renderDockList.mockClear()
    build('list:notes:2')
    build('list:notes:3')
    expect(at((at(renderDockList.mock.calls, 0)[0] as Array<{ selected?: boolean }>), 0).selected).toBe(true)
    expect(at((at(renderDockList.mock.calls, 1)[0] as Array<{ selected?: boolean }>), 0).selected).toBe(false)
    const secondOptions = at(renderDockListControls.mock.calls, 1)[3] as { onSearchChange: (value: string) => void }
    secondOptions.onSearchChange('alphabet')
    expect(searches).toEqual({ 'main:list:notes:2': 'alphabet', 'main:list:notes:3': 'beta' })
  })

  it('keeps every task list\'s selection its own, the primary\'s included, apart from the window-wide open task (APP-2)', async () => {
    const selection: Record<string, string> = {}
    const openTaskPanel = vi.fn()
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      readModel: testReadModelView(await testVaultReadModelOf([
        taskRecordFixture({ id: 'task_1', name: 'task_1' }),
        taskRecordFixture({ id: 'task_2', name: 'task_2' }),
      ])),
      selectedObjectIds: { task: 'task_1' },
      openTaskPanel,
      listSelectionForKey: (key: string) => selection[key] ?? '',
      setListSelectionForKey: (key: string, id: string) => { selection[key] = id },
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
    }))
    const build = (id: string) => builders.buildListPanelBody({ id, vaultId: 'vault_test', type: 'list', section: 'tasks' })
    const selectedIds = (call: number) => (at(renderDockList.mock.calls, call)[0] as Array<{ id: string; selected?: boolean }>).filter((item) => item.selected).map((item) => item.id)

    build('list:tasks')
    build('list:tasks:2')
    // The window's open task (task_1) highlights no list; neither list has selected a row yet.
    expect(selectedIds(0)).toEqual([])
    expect(selectedIds(1)).toEqual([])

    const instanceItems = at(renderDockList.mock.calls, 1)[0] as Array<{ id: string; onClick: () => void }>
    instanceItems.find((item) => item.id === 'task_2')!.onClick()
    expect(selection).toEqual({ 'main:list:tasks:2': 'task_2' })
    expect(openTaskPanel).toHaveBeenCalledWith('task_2', undefined)
    const primaryItems = at(renderDockList.mock.calls, 0)[0] as Array<{ id: string; onClick: () => void }>
    primaryItems.find((item) => item.id === 'task_1')!.onClick()
    expect(selection).toEqual({ 'main:list:tasks:2': 'task_2', 'main:list:tasks': 'task_1' })
    renderDockList.mockClear()
    build('list:tasks')
    build('list:tasks:2')
    expect(selectedIds(0)).toEqual(['task_1'])
    expect(selectedIds(1)).toEqual(['task_2'])
  })

  it('keeps a section\'s primary object list selection its own, never the window\'s open object; another vault\'s row is never selected (APP-2)', () => {
    const selection: Record<string, string> = {}
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const openNote = vi.fn()
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      // The factories mark the window's open note selected; the list overrides it with its own.
      factories: { listPanelItemsForSection: vi.fn(() => [
        { id: 'note_open', title: 'Open elsewhere', selected: true, onClick: openNote },
        { id: 'note_other', title: 'Other vault', foreignVault: true, onClick: vi.fn() },
      ]) },
      listSelectionForKey: (key: string) => selection[key] ?? '',
      setListSelectionForKey: (key: string, id: string) => { selection[key] = id },
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'notes'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
    }))
    const build = () => builders.buildListPanelBody({ id: 'list:notes', vaultId: 'vault_test', type: 'list', section: 'notes' })
    const items = () => renderDockList.mock.calls.at(-1)?.[0] as Array<{ id: string; selected?: boolean; onClick: () => void }>

    build()
    expect(items().map((item) => item.selected)).toEqual([false, false])
    at(items(), 1).onClick()
    expect(selection).toEqual({})
    at(items(), 0).onClick()
    expect(openNote).toHaveBeenCalled()
    build()
    expect(items().map((item) => item.selected)).toEqual([true, false])
  })

  it('keeps chats, calendar and search list panel instances on their own search, filters and rows (APP-2)', () => {
    const searches: Record<string, string> = { 'main:list:chats:2': 'budget', 'main:list:calendar:2': 'dentist', 'main:list:search:2': ' garden ' }
    const setTaskListSearchForKey = vi.fn((key: string, value: string) => { searches[key] = value })
    const calendarView = { mode: 'list' as const, filters: { kinds: { task: true, transcript: true, note: false, paper: true }, openTasksOnly: false }, anchor: new Date(2026, 4, 1) }
    const updateCalendarViewForKey = vi.fn()
    const calendarEntriesFor = vi.fn(() => ({ calendarEntriesByDate: {}, filteredCalendarDates: [] }))
    const searchFilters = { kinds: ['note'], archive: 'archived', sort: 'relevance', direction: 'desc' }
    const globalSearchRowsFor = vi.fn(() => ({ rows: [] }))
    const renderDockSearch = vi.fn((..._args: unknown[]) => null)
    const renderListFilterButton = vi.fn((..._args: unknown[]) => null)
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      workspaceSectionMeta: {
        chats: { title: 'Chats', icon: null, searchLabel: 'Search chats', searchPlaceholder: 'Search' },
        calendar: { title: 'Calendar', icon: null, searchLabel: 'Search calendar', searchPlaceholder: 'Search' },
        search: { title: 'Search', icon: null, searchLabel: 'Search', searchPlaceholder: 'Search' },
      },
      workspaceSearch: { chats: 'shared chats', calendar: 'shared calendar' },
      workspacePanels: [],
      calendarFilters: { kinds: { task: true, transcript: true, note: true, paper: true }, openTasksOnly: true },
      calendarAnchor: new Date(2026, 5, 1),
      calendarMode: 'calendar',
      filteredCalendarDates: [],
      calendarEntriesByDate: {},
      globalSearchDraft: 'shared query',
      globalSearchQuery: 'shared query',
      globalSearchFilters: { kinds: [], archive: 'active', sort: 'relevance', direction: 'desc' },
      globalSearchRows: [],
      taskListSearchForKey: (key: string) => searches[key] ?? '',
      setTaskListSearchForKey,
      calendarViewForKey: () => calendarView,
      updateCalendarViewForKey,
      calendarEntriesFor,
      scopedSearchFiltersForKey: () => searchFilters,
      scopedSearchFiltersAreActiveForKey: () => true,
      globalSearchRowsFor,
      renderDockSearch,
      renderListFilterButton,
      factories: { listPanelItemsForSection: vi.fn(() => []), searchResultDockItem: vi.fn() },
    }))
    const build = (id: string, section: 'chats' | 'calendar' | 'search') => builders.buildListPanelBody({ id, vaultId: 'vault_test', type: 'list', section })

    const primaryChats = build('list:chats', 'chats')
    const instanceChats = build('list:chats:2', 'chats')
    expect(findElementProp(primaryChats, 'searchValue')).toBe('shared chats')
    expect(findElementProp(primaryChats, 'readModel')).toBeDefined()
    expect(findElementProp(instanceChats, 'searchValue')).toBe('budget')
    findElementProp<(value: string) => void>(instanceChats, 'onSearchChange')?.('budget 2026')
    expect(searches['main:list:chats:2']).toBe('budget 2026')

    const instanceCalendar = build('list:calendar:2', 'calendar')
    expect(findElementProp(instanceCalendar, 'calendarMode')).toBe('list')
    expect(findElementProp(instanceCalendar, 'filters')).toEqual(calendarView.filters)
    expect(calendarEntriesFor).toHaveBeenCalledWith('dentist', calendarView.filters, calendarView.anchor)
    findElementProp<(key: string, value: boolean) => void>(instanceCalendar, 'onFilterChange')?.('note', true)
    expect(updateCalendarViewForKey).toHaveBeenCalledWith('main:list:calendar:2', { filters: { ...calendarView.filters, kinds: { ...calendarView.filters.kinds, note: true } } })
    findElementProp<() => void>(instanceCalendar, 'onNextMonth')?.()
    expect(updateCalendarViewForKey).toHaveBeenCalledWith('main:list:calendar:2', { anchor: new Date(2026, 5, 1) })
    const primaryCalendar = build('list:calendar', 'calendar')
    expect(findElementProp(primaryCalendar, 'calendarMode')).toBe('calendar')
    expect(calendarEntriesFor).toHaveBeenCalledTimes(1)

    build('list:search:2', 'search')
    expect(globalSearchRowsFor).toHaveBeenCalledWith('garden', searchFilters, 250)
    expect(renderListFilterButton).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'main:list:search:2', kind: 'search', scoped: true, active: true }))
    expect(renderDockSearch).toHaveBeenLastCalledWith(expect.objectContaining({ value: ' garden ' }))
    build('list:search', 'search')
    expect(globalSearchRowsFor).toHaveBeenCalledTimes(1)
    expect(renderListFilterButton).toHaveBeenLastCalledWith({ key: 'main:search', label: 'Search', kind: 'search', scope: 'main' })
    expect(renderDockSearch).toHaveBeenLastCalledWith(expect.objectContaining({ value: 'shared query' }))
  })

  it.each([
    ['failed', readModelUnavailableMessage],
    ['loading', readModelListLoadingLabel],
  ] as const)('READ-5: every main list shows the shared message while the read model is %s, never a false empty state', (availability, label) => {
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      readModel: listRowsAvailabilityView(availability),
      mainListAvailability: () => availability,
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'key'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
      factories: { listPanelItemsForSection: vi.fn(() => []) },
      hasUnfilteredMainListItems: vi.fn(() => false),
    }))

    builders.buildListPanelBody({ id: 'list:notes', vaultId: 'vault_test', type: 'list', section: 'notes' })
    builders.buildListPanelBody({ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })

    expect(renderDockList.mock.calls.map((call) => (call[1] as { emptyLabel?: string }).emptyLabel)).toEqual([label, label])
  })

  it('READ-5: search and calendar show the shared label while the read has not succeeded, and the empty labels once it has', () => {
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const searchMeta = { title: 'Search', icon: null, searchLabel: 'Search', searchPlaceholder: 'Search' }
    const calendarMeta = { title: 'Calendar', icon: null, searchLabel: 'Search calendar', searchPlaceholder: 'Search' }
    const dock = {
      renderDockList,
      renderDockListSelectionToggle: vi.fn(() => null),
      mainListPaginationKey: vi.fn(() => 'key'),
      clearSearchPagination: vi.fn(),
      saveTaskStatusById: vi.fn(),
    }
    const factories = { listPanelItemsForSection: vi.fn(() => []), searchResultDockItem: vi.fn(() => ({ id: 'row', title: 'Row', onClick: () => {} })) }
    const labelFor = (section: 'search' | 'calendar') => {
      buildersOf().buildListPanelBody({ id: `list:${section}`, vaultId: 'vault_test', type: 'list', section })
      return (renderDockList.mock.calls.at(-1)?.[1] as { emptyLabel?: string }).emptyLabel
    }
    let overrides: Record<string, unknown> = {}
    const buildersOf = () => makeListBodyBuilders(defaultListBodyDeps({
      workspaceSectionMeta: { search: searchMeta, calendar: calendarMeta },
      globalSearchDraft: '',
      globalSearchQuery: '',
      globalSearchFilters: {},
      globalSearchRows: [],
      setGlobalSearchDraft: vi.fn(),
      setGlobalSearchQuery: vi.fn(),
      calendarFilters: { kinds: { task: true, transcript: true, note: true, paper: true }, openTasksOnly: false },
      calendarAnchor: new Date(2026, 5, 1),
      calendarMode: 'list',
      filteredCalendarDates: [],
      calendarEntriesByDate: {},
      openDatePanel: vi.fn(),
      factories,
      dock,
      ...overrides,
    }))

    overrides = { globalSearchQuery: 'launch', globalSearchDraft: 'launch', globalSearchAvailability: 'loading' }
    expect(labelFor('search')).toBe(readModelListLoadingLabel)
    overrides = { globalSearchQuery: '', globalSearchAvailability: 'failed' }
    expect(labelFor('search')).toBe(readModelUnavailableMessage)
    overrides = { globalSearchQuery: 'launch', globalSearchDraft: 'launch', globalSearchAvailability: 'ready' }
    expect(labelFor('search')).toBe('No matches')
    overrides = { globalSearchQuery: '', globalSearchAvailability: 'ready' }
    expect(labelFor('search')).toBe('Enter a search')

    overrides = { calendarListAvailability: 'loading', calendarMode: 'list' }
    expect(labelFor('calendar')).toBe(readModelListLoadingLabel)
    overrides = { calendarListAvailability: 'failed', calendarMode: 'list' }
    expect(labelFor('calendar')).toBe(readModelUnavailableMessage)
    overrides = { calendarListAvailability: 'ready', calendarMode: 'list' }
    expect(labelFor('calendar')).toBe('No matches')

    const searches: Record<string, string> = { 'main:list:search:2': '' }
    overrides = {
      taskListSearchForKey: (key: string) => searches[key] ?? '',
      scopedSearchFiltersForKey: () => ({ kinds: ['note'], archive: 'active' }),
      globalSearchRowsFor: () => ({ rows: [], loading: true }),
    }
    buildersOf().buildListPanelBody({ id: 'list:search:2', vaultId: 'vault_test', type: 'list', section: 'search' })
    expect((renderDockList.mock.calls.at(-1)?.[1] as { emptyLabel?: string }).emptyLabel).toBe(readModelListLoadingLabel)
    searches['main:list:search:2'] = 'garden'
    overrides = {
      ...overrides,
      globalSearchRowsFor: () => ({ rows: [], error: 'closed' }),
    }
    buildersOf().buildListPanelBody({ id: 'list:search:2', vaultId: 'vault_test', type: 'list', section: 'search' })
    expect((renderDockList.mock.calls.at(-1)?.[1] as { emptyLabel?: string }).emptyLabel).toBe(readModelUnavailableMessage)
  })

  it('keys each list panel\'s vault filter by its panel id, not by its kind (APP-2)', async () => {
    const allView = testReadModelView(await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_all', name: 'All vault task' }),
      noteRecordFixture({ id: 'note_all', body: 'All vault note' }),
    ]))
    const betaView = testReadModelView(await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_beta', name: 'Beta vault task' }),
      noteRecordFixture({ id: 'note_beta', body: 'Beta vault note' }),
    ]))
    const vaultFilters: Record<string, string> = { 'list:tasks:2': 'vault_b', 'list:notes:2': 'vault_b' }
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const renderDockListControls = vi.fn((..._args: unknown[]) => null)
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      renderDockListControls,
      scopedObjectListFiltersForKey: (kind: 'note') => defaultObjectListFilters(kind),
      scopedObjectListFiltersAreActiveForKey: () => false,
      listSelectionForKey: () => '',
      setListSelectionForKey: vi.fn(),
      listPanelInstanceFactories: makeListPanelInstanceFactories({ selectedObjectIds: {}, openNotePanel: vi.fn(), openObjectKindPanel: vi.fn(), noteListMetaItems: () => [] } as unknown as Parameters<typeof makeDockItemFactories>[0], () => ''),
      listVaults: {
        vaults: [{ vaultId: 'vault_a' }, { vaultId: 'vault_b' }],
        viewFor: (listId: string) => (vaultFilters[listId] ? betaView : allView),
        filterFor: (listId: string) => vaultFilters[listId] ?? '',
        paging: { limitFor: () => 250, loadMore: vi.fn() },
      },
      dock: {
        renderDockList,
        renderDockListSelectionToggle: vi.fn(() => null),
        mainListPaginationKey: vi.fn(() => 'tasks'),
        clearSearchPagination: vi.fn(),
        saveTaskStatusById: vi.fn(),
      },
    }))
    const build = (id: string, section: 'tasks' | 'notes') => builders.buildListPanelBody({ id, vaultId: 'vault_a', type: 'list', section })
    const renderedIds = (call: number) => (at(renderDockList.mock.calls, call)[0] as Array<{ id: string }>).map((item) => item.id)

    build('list:tasks', 'tasks')
    expect(renderedIds(0)).toEqual(['task_all'])
    build('list:tasks:2', 'tasks')
    expect(renderedIds(1)).toEqual(['task_beta'])
    build('list:notes:2', 'notes')
    expect(renderedIds(2)).toEqual(['note_beta'])
    // The toolbar's vault filter and "New" default read and write the same panel's filter.
    expect(renderDockListControls.mock.calls.map((call) => (call[3] as { listId?: string }).listId)).toEqual(['list:tasks', 'list:tasks:2', 'list:notes:2'])
  })

  it('queries the task calendar through the merged view when several vaults are mounted', async () => {
    const primaryView = testReadModelView(await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_primary', name: 'Primary June', dueDate: '2026-06-15' }),
    ]))
    const mergedView = testReadModelView(await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_merged', name: 'Merged June', dueDate: '2026-06-15' }),
      taskRecordFixture({ id: 'task_later', name: 'Merged August', dueDate: '2026-08-01' }),
    ]))
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      readModel: primaryView,
      // currentUserId is on the query; with an empty assignee it does not change which rows match.
      currentUserId: 'person_alex',
      scopedTaskFiltersForKey: vi.fn(() => ({ archive: 'active', mode: 'calendar', status: 'all', due: 'all', priority: 'all', sort: 'updated', direction: 'desc', projectId: '', assigneeId: '' })),
      listVaults: {
        vaults: [{ id: 'vault_a' }, { id: 'vault_b' }],
        viewFor: () => mergedView,
        filterFor: () => '',
        paging: { limitFor: () => 250, loadMore: vi.fn() },
      },
    }))

    const body = builders.buildListPanelBody({ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })
    const queryMonth = findElementProp<(anchor: Date) => { days: Array<{ tasks: Array<{ id: string }> }> }>(body, 'queryMonth')
    const model = queryMonth?.(new Date(2026, 5, 1))

    // The merged vault's June task is the proof the merged view was read. August is outside the grid.
    expect(model?.days.flatMap((day) => day.tasks.map((task) => task.id))).toEqual(['task_merged'])
  })

  it('KIND-2: a list\'s template create commands come from its kind\'s list config, for any kind', () => {
    const createFromListTemplate = vi.fn()
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      workspaceSectionMeta: { routines: { title: 'Routines', icon: null, searchLabel: 'Search', searchPlaceholder: 'Search' }, notes: { title: 'Notes', icon: null, searchLabel: 'Search', searchPlaceholder: 'Search' } },
      createFromListTemplate,
      dock: { renderDockList: vi.fn(() => null), renderDockListSelectionToggle: vi.fn(() => null), mainListPaginationKey: vi.fn(() => 'key'), clearSearchPagination: vi.fn(), saveTaskStatusById: vi.fn() },
    }))

    const routines = builders.buildListPanelBody({ id: 'list:routines', vaultId: 'vault_test', type: 'list', section: 'routines' })
    const notes = builders.buildListPanelBody({ id: 'list:notes', vaultId: 'vault_test', type: 'list', section: 'notes' })
    const templateButtons = (node: unknown) => findElementsWithProp(node, 'data-list-template')

    expect(objectListCreateTemplates('routine')).toEqual([{ id: 'daily-briefing', label: 'New daily briefing' }])
    const [briefing] = templateButtons(routines)
    expect(briefing?.props.children).toBe('New daily briefing')
    ;(briefing?.props.onClick as () => void)()
    expect(createFromListTemplate).toHaveBeenCalledWith('routine', 'daily-briefing')
    expect(templateButtons(notes)).toEqual([])
  })

  it('K5: Routines carries "All runs" as a filter and the reports list carries the way back', () => {
    const openListSection = vi.fn()
    const meta = { title: 'T', icon: null, searchLabel: 'Search', searchPlaceholder: 'Search' }
    const builders = makeListBodyBuilders(defaultListBodyDeps({
      workspaceSectionMeta: { routines: meta, reports: meta, notes: meta } as never,
      openListSection,
      dock: { renderDockList: vi.fn(() => null), renderDockListSelectionToggle: vi.fn(() => null), mainListPaginationKey: vi.fn(() => 'key'), clearSearchPagination: vi.fn(), saveTaskStatusById: vi.fn() } as never,
    }))
    const switches = (section: 'routines' | 'reports' | 'notes') => findElementsWithProp(
      builders.buildListPanelBody({ id: `list:${section}`, vaultId: 'vault_test', type: 'list', section }), 'data-list-section-switch')

    const [allRuns] = switches('routines')
    expect(allRuns?.props.children).toBe('All runs')
    ;(allRuns?.props.onClick as () => void)()
    expect(openListSection).toHaveBeenCalledWith('reports')
    expect(switches('reports')[0]?.props.children).toBe('Routines')
    expect(switches('notes')).toEqual([])
  })

  it('uses the tab-header title logic for paper list row previews', () => {
    const factories = makeDockItemFactories({
      selectedObjectIds: {},
      openPaperPanel: vi.fn(),
    } as unknown as Parameters<typeof makeDockItemFactories>[0])
    const row = {
      id: 'paper_untitled',
      path: '/vault/paper/paper_untitled.toml',
      kind: 'paper',
      fields: {},
      title: 'stale title',
      name: '',
      date: '2026-06-12',
      participants: [],
      projectId: '',
      taskId: '',
      createdAt: '2026-06-12T10:00:00.000Z',
      updatedAt: '2026-06-12T10:00:00.000Z',
      pinned: false,
      archived: false,
    } satisfies PaperListRow

    expect(factories.rowDockItem('paper', row).title).toBe(paperListTitle(row))
  })

  it('a kind with no hook uses title and preview pills', () => {
    const factories = makeDockItemFactories({ selectedObjectIds: {}, objectListFiltersByKind: defaultObjectListFiltersByKind() } as unknown as Parameters<typeof makeDockItemFactories>[0])
    const study = { id: 'study_1', title: 'Rust', state: 'learning', known: true, pinned: false, archived: false } as never
    const item = factories.rowDockItem('study', study)
    expect(item.title).toBe('Rust')
    expect(item.metaItems?.map((meta) => meta.label)).toEqual(['State learning', 'Known'])
  })

  it('scoped() hands each row to the vault row scope with its own vault id, and leaves rows alone without a scope', () => {
    const study = (vaultId?: string) => ({ id: 'study_1', title: 'Rust', state: 'learning', known: true, pinned: false, archived: false, ...(vaultId ? { vaultId } : {}) })
    const base = { selectedObjectIds: {}, objectListFiltersByKind: defaultObjectListFiltersByKind(), workspaceSearch: {} }
    const scopeItem = vi.fn((vaultId: string | undefined, item: { title: string }) => ({ ...item, title: `${vaultId ?? 'own'}:${item.title}` }))
    const scopedFactories = makeDockItemFactories({ ...base, rows: { study: [study('vault_work'), { ...study(), id: 'study_2' }] }, vaultRowScope: { multi: true, scopeItem } } as unknown as Parameters<typeof makeDockItemFactories>[0])
    expect(scopedFactories.listPanelItemsForSection('studies').map((item) => item.title)).toEqual(['vault_work:Rust', 'own:Rust'])
    const plain = makeDockItemFactories({ ...base, rows: { study: [study('vault_work')] } } as unknown as Parameters<typeof makeDockItemFactories>[0])
    expect(plain.listPanelItemsForSection('studies').map((item) => item.title)).toEqual(['Rust'])
  })

  it('every dock row carries archived', () => {
    const factories = makeDockItemFactories({ selectedObjectIds: {}, objectListFiltersByKind: defaultObjectListFiltersByKind(), noteListMetaItems: () => [], projectListMetaItems: () => [] } as unknown as Parameters<typeof makeDockItemFactories>[0])
    const rowFor = (kind: string) => ({
      id: `${kind}_row`, path: `${kind}/${kind}_row.toml`, kind, fields: {}, title: 'Row', name: 'Row', description: '', body: '', excerpt: '', members: [], participants: [], assignees: [], tags: [],
      projectId: '', taskId: '', date: '2026-06-12', pinned: false, archived: true, favorite: false,
      createdAt: '2026-06-12T10:00:00.000Z', updatedAt: '2026-06-12T10:00:00.000Z',
    })
    expect(bundledReadModelObjectListKinds.length).toBeGreaterThan(5)
    for (const kind of bundledReadModelObjectListKinds) {
      const item = factories.rowDockItem(kind, rowFor(kind) as never)
      expect([kind, item.id, item.contextMenuState?.archived]).toEqual([kind, `${kind}_row`, true])
    }
    const chat = chatDockItem({ remoteId: 'chat_x', title: 'Chat', selected: false, metadata: { archived: true } } as never, { openChatPanel: vi.fn() })
    expect(chat.contextMenuState?.archived).toBe(true)
  })

  it('greys an archived project ancestor after row overrides while the active filter is on', () => {
    const filters = defaultObjectListFiltersByKind()
    const row = {
      id: 'project_shelf',
      path: 'project/project_shelf.toml',
      kind: 'project',
      fields: {},
      title: 'Shelf',
      name: 'Shelf',
      description: '',
      members: [],
      favorite: false,
      pinned: false,
      archived: true,
      ownerId: undefined,
      parentProjectId: undefined,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    } satisfies ProjectListRow
    const active = makeDockItemFactories({
      selectedObjectIds: {},
      openProjectPanel: vi.fn(),
      objectListFiltersByKind: filters,
    } as unknown as Parameters<typeof makeDockItemFactories>[0])
    expect(active.rowDockItem('project', row, { className: 'from-override' }).className).toBe('from-override dock-row-hierarchical is-archived-ancestor')

    const archived = makeDockItemFactories({
      selectedObjectIds: {},
      openProjectPanel: vi.fn(),
      objectListFiltersByKind: { ...filters, project: { ...filters.project, archive: 'archived' } },
    } as unknown as Parameters<typeof makeDockItemFactories>[0])
    expect(archived.rowDockItem('project', row, { className: 'from-override' }).className).toBe('from-override dock-row-hierarchical')
  })

  it('a cycle or an over-depth chain never hides a project: each affected row says so and carries Fix parent (A2)', () => {
    const project = (id: string, parentProjectId?: string): ProjectListRow => ({
      id, path: `project/${id}.toml`, kind: 'project', fields: {}, title: id, name: id, description: '', members: [],
      favorite: false, pinned: false, archived: false, ownerId: undefined, parentProjectId,
      createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
    })
    const chain = Array.from({ length: 11 }, (_, index) => project(`d${String(index + 1).padStart(2, '0')}`, index ? `d${String(index).padStart(2, '0')}` : undefined))
    const rows = [project('a', 'b'), project('b', 'a'), project('c', 'a'), ...chain]
    const openObjectKindPanel = vi.fn()
    const factories = makeDockItemFactories({
      selectedObjectIds: {},
      openObjectKindPanel,
      objectListFiltersByKind: defaultObjectListFiltersByKind(),
      projectListFilters: defaultObjectListFiltersByKind().project,
      rows: { project: rows },
      workspaceSearch: {},
    } as unknown as Parameters<typeof makeDockItemFactories>[0])
    const items = factories.listPanelItemsForSection('projects')
    expect(items.map((item) => item.id).sort()).toEqual(rows.map((row) => row.id).sort())
    const fixable = items.filter((item) => item.rowAction).map((item) => [item.id, item.rowAction?.label, item.context])
    expect(fixable).toEqual([
      ['a', 'Fix parent', 'In a parent cycle: change this project\u2019s parent'],
      ['b', 'Fix parent', 'In a parent cycle: change this project\u2019s parent'],
      ['d11', 'Fix parent', 'Nested deeper than 10: change this project\u2019s parent'],
    ])
    items.find((item) => item.id === 'b')?.rowAction?.onClick()
    expect(openObjectKindPanel).toHaveBeenCalledWith('project', 'b', undefined)
  })
})

describe('search result previews (KIND-2)', () => {
  it('previews a search result of any kind through its generated list-row dock item', async () => {
    const openReportPanel = vi.fn()
    const factories = makeDockItemFactories({
      selectedObjectIds: {},
      openReportPanel,
      readModel: testReadModelView(await testVaultReadModelOf([
        reportRecord({ id: 'report_1', title: 'Weekly status', body: 'Status body', status: 'ok', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', pinned: false, archived: false }),
        // A later updatedAt would be the first row of an unfiltered updated-desc limit-1, and withArchived would keep it.
        reportRecord({ status: 'ok', createdAt: '2026-06-01T00:00:00.000Z', pinned: false, id: 'report_other', title: 'Other report', body: 'Other', updatedAt: '2026-08-01T00:00:00.000Z', archived: true }),
      ])),
      taskListToday: '2026-06-27',
    } as unknown as Parameters<typeof makeDockItemFactories>[0])
    const item = factories.searchResultDockItem({ kind: 'report', id: 'report_1', title: 'Weekly status', meta: '', path: 'report/report_1.md', createdAt: '', updatedAt: '' } as never)
    expect(item).toMatchObject({ id: 'report_1', title: 'Weekly status', kind: 'report', contextMenuState: expect.objectContaining({ pinned: false, archived: false }) })
  })
})

describe('global search semantic index notice (FEAT-SEARCH-INDEX-STATUS)', () => {
  const searchPanel = { id: 'search-1', type: 'list', section: 'search' } as unknown as Extract<WorkspacePanel, { type: 'list' }>
  function renderSearch(notice: string | null) {
    const deps = defaultListBodyDeps({
      workspaceSectionMeta: { search: { title: 'Search', icon: null, searchLabel: 'Search all', searchPlaceholder: 'Search' } },
      globalSearchDraft: '', globalSearchQuery: '', globalSearchFilters: {}, globalSearchRows: [], setGlobalSearchDraft: vi.fn(), setGlobalSearchQuery: vi.fn(),
      factories: { searchResultDockItem: vi.fn(), listPanelItemsForSection: vi.fn(() => []) },
    })
    const body = makeListBodyBuilders(deps).buildGlobalSearchListBody(searchPanel)
    render(<SemanticIndexNoticeContext.Provider value={notice}>{body}</SemanticIndexNoticeContext.Provider>)
  }

  it.each([
    'Paused on battery power: 3 of 10 objects embedded. Embedding resumes when this device is plugged in.',
    'Waiting for your consent to send vault text to this Ollama host: 3 of 10 objects embedded.',
  ])('shows %s at the bottom of the results', (notice) => {
    renderSearch(notice)
    expect(screen.getByRole('status')).toHaveTextContent(notice)
  })

  it('shows nothing while indexing normally or ready', () => {
    renderSearch(null)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

/** The first value of `prop` on an element in a React element tree (lazy views included). */
function findElementProp<T>(node: unknown, prop: string): T | undefined {
  if (!node || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementProp<T>(child, prop)
      if (found !== undefined) return found
    }
    return undefined
  }
  const props = (node as { props?: Record<string, unknown> }).props
  if (!props) return undefined
  if (prop in props) return props[prop] as T
  return findElementProp<T>(props.children, prop)
}

/** Every element in a React element tree that has `prop`. */
function findElementsWithProp(node: unknown, prop: string): Array<{ props: Record<string, unknown> }> {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap((child) => findElementsWithProp(child, prop))
  const props = (node as { props?: Record<string, unknown> }).props
  if (!props) return []
  return [...(prop in props ? [node as { props: Record<string, unknown> }] : []), ...findElementsWithProp(props.children, prop)]
}
