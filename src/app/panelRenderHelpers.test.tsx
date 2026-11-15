import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { makePanelRenderHelpers, type PanelRenderDeps } from './panelRenderHelpers'
import type { TaskRecord } from '../domain/types'
import type { DockListItem } from './types'
import { defaultObjectListFiltersByKind } from '../domain/objectListConfig'
import { taskListRowFromRecord } from '../test/readModelRowFixtures'
import { taskRecord } from '../test/recordFixtures'

describe('makePanelRenderHelpers', () => {
  it('derives main list filter active state through object list config', () => {
    const helpers = makePanelRenderHelpers(basePanelRenderDeps({
      objectListFiltersByKind: {
        ...defaultObjectListFiltersByKind(),
        paper: { ...defaultObjectListFiltersByKind().paper, projectId: 'project_active' },
      },
    }))

    const { getByRole } = render(<>{helpers.renderListFilterButton({
      key: 'main:pages',
      label: 'Papers',
      kind: 'paper',
      scope: 'main',
    })}</>)

    expect(getByRole('button', { name: 'Papers filter options' })).toHaveClass('is-active')
  })

  it('derives global search filter active state through object list config', () => {
    const helpers = makePanelRenderHelpers(basePanelRenderDeps({
      globalSearchFiltersAreActive: () => true,
    }))

    const { getByRole } = render(<>{helpers.renderListFilterButton({
      key: 'main:search',
      label: 'Search',
      kind: 'search',
      scope: 'main',
    })}</>)

    expect(getByRole('button', { name: 'Search filter options' })).toHaveClass('is-active')
  })

  it('renders related task previews from SQL row relationship data when provided', () => {
    const task = taskRecord({ id: 'task_1', name: 'Task from record', status: 'new', assignees: ['person_wrong'], urgent: false, projectId: 'project_wrong', createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z' })
    const row = {
      ...taskListRowFromRecord(task),
      assignees: [{ id: 'person_alex', name: 'Alex Example', exists: true }],
      projectId: 'project_sql',
      project: { id: 'project_sql', name: 'SQL Project', exists: true },
      openSubtaskCount: 2,
    }
    const taskDockItem = vi.fn((_task: TaskRecord, overrides?: Record<string, unknown>): DockListItem => ({
      id: task.id,
      title: task.name,
      kind: 'task',
      onClick: vi.fn(),
      ...(overrides ?? {}),
    }))
    const helpers = makePanelRenderHelpers(basePanelRenderDeps({
      taskDockItem,
    }))

    helpers.renderRelatedObjectsSection('task', {
      label: 'Tasks',
      records: [task],
      taskRows: [row],
    })

    const overrides = taskDockItem.mock.calls[0]?.[1] as DockListItem | undefined
    expect(overrides?.metaItems?.map((item) => item.label)).toEqual(expect.arrayContaining([
      'SQL Project',
      'Alex Example',
      '2 subtasks',
    ]))
  })

  it('scopes the add-task row of a related task section to its parent', () => {
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const helpers = makePanelRenderHelpers(basePanelRenderDeps({
      dock: { renderDockList, renderDockListSelectionToggle: vi.fn(() => null), relatedPaginationKey: vi.fn(() => 'related:tasks') },
    }))
    render(<>{helpers.renderRelatedObjectsSection('task', {
      label: 'Tasks',
      records: [],
      parentKind: 'project',
      parentId: 'project_house',
    })}</>)
    expect(renderDockList.mock.calls[0]?.[1]).toMatchObject({ addTask: { projectId: 'project_house' } })

    renderDockList.mockClear()
    render(<>{helpers.renderRelatedObjectsSection('note', {
      label: 'Notes',
      records: [],
      parentKind: 'project',
      parentId: 'project_house',
    })}</>)
    expect(renderDockList.mock.calls[0]?.[1]).not.toHaveProperty('addTask')
  })

  it('renders any kind\'s related section through the schema title owner (KIND-2)', () => {
    const renderDockList = vi.fn((_items: DockListItem[]) => null)
    const runAppAction = vi.fn()
    const helpers = makePanelRenderHelpers(basePanelRenderDeps({
      dock: { renderDockList, renderDockListSelectionToggle: vi.fn(() => null), relatedPaginationKey: vi.fn(() => 'related:cards') },
      runAppAction,
    }))

    const section = helpers.renderRelatedObjectsSection('card', {
      label: 'Cards',
      records: [{ id: 'card_1', front: 'Capital of France?\nhint' } as never],
    })

    expect(section).not.toBeNull()
    render(<>{section}</>)
    const items = renderDockList.mock.calls[0]?.[0] ?? []
    expect(items[0]).toMatchObject({ id: 'card_1', title: 'Capital of France?', kind: 'card' })
    items[0]?.onClick?.()
    expect(runAppAction).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-object', kind: 'card', id: 'card_1' }))
  })

  it('hands a related section\'s "more rows at the source" to its list (a run history\'s Show all, K3)', () => {
    const renderDockList = vi.fn((..._args: unknown[]) => null)
    const helpers = makePanelRenderHelpers(basePanelRenderDeps({
      dock: { renderDockList, renderDockListSelectionToggle: vi.fn(() => null), relatedPaginationKey: vi.fn(() => 'related:runs') },
    }))
    const more = { key: 'schedule-runs:s1', totalCount: 23, label: 'Show all', onLoadMore: vi.fn() }
    render(<>{helpers.renderRelatedSection({ label: 'Recent runs', items: [], more })}</>)
    expect(renderDockList.mock.calls[0]?.[1]).toMatchObject({ more })
  })
})

function basePanelRenderDeps(overrides: Partial<PanelRenderDeps> = {}): PanelRenderDeps {
  return {
    workspaceReady: true,
    workspaceSectionMeta: {},
    workspaceSearch: {},
    updateWorkspaceSearch: vi.fn(),
    listFilterPopover: null,
    setListFilterPopover: vi.fn(),
    objectListFiltersByKind: defaultObjectListFiltersByKind(),
    globalSearchFiltersAreActive: () => false,
    dock: {
      renderDockList: vi.fn(() => null),
      renderDockListSelectionToggle: vi.fn(() => null),
      relatedPaginationKey: vi.fn(() => 'related:tasks'),
    },
    transcription: { dictationButton: vi.fn(() => null) },
    runAppAction: vi.fn(),
    taskDockItem: vi.fn(),
    noteDockItem: vi.fn(),
    projectDockItem: vi.fn(),
    transcriptDockItem: vi.fn(),
    taskListToday: '2026-06-27',
    ...overrides,
  } as unknown as PanelRenderDeps
}


