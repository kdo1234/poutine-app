// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ReadModelListRow, TaskListRow } from '../services/readModel'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { selectTaskListPanelModel, taskDockItemFromReadModelRow } from './taskListPanelModel'

const row = (overrides: Partial<TaskListRow> = {}): TaskListRow => ({
  kind: 'task',
  id: 'task_alpha',
  title: 'Review plan',
  name: 'Review plan',
  status: 'open',
  dueDate: '2026-06-28',
  assignees: [{ id: 'person_alex', name: 'Alex Example', exists: true }],
  urgent: true,
  projectId: 'project_read_model',
  project: { id: 'project_read_model', name: 'Read Model', exists: true },
  parentTaskId: undefined,
  sequence: 0,
  transcriptId: undefined,
  createdAt: '2026-06-20T10:00:00.000Z',
  updatedAt: '2026-06-21T10:00:00.000Z',
  path: 'task/task_alpha.toml',
  pinned: true,
  archived: false,
  fields: {},
  openSubtaskCount: 0,
  ...overrides,
})

describe('task list panel model', () => {
  // Wave 7 (iPhone): "My teams" in the main Tasks list showed "No tasks match" for a
  // member of a nested team — the panel model never passed the current user to the query.
  it('passes the current user to the query so "My teams" / "My tasks" can match', () => {
    const queryListRows = readModelQueryListRowsSpy()
    selectTaskListPanelModel({
      readModel: readModelQuerySource(queryListRows),
      search: '',
      filters: { assigneeId: '__my_teams__' },
      today: '2026-06-27',
      listMode: 'list',
      currentUserId: 'person_me',
      openTaskPanel: vi.fn(),
    })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      filters: expect.objectContaining({ assigneeId: '__my_teams__', currentUserId: 'person_me' }),
    }))
  })

  it('renders task preview metadata from SQL list-row related labels', () => {
    const item = taskDockItemFromReadModelRow(row({ openSubtaskCount: 2 }), {
      today: '2026-06-27',
      openTaskPanel: vi.fn(),
    })

    expect(item.title).toBe('Review plan')
    expect(item.contextMenuState).toEqual({
      saved: true,
      pinned: true,
      archived: false,
    })
    expect(item.metaItems?.map((entry) => entry.label)).toEqual(expect.arrayContaining([
      'Open',
      'Tomorrow',
      'Read Model',
      'Urgent',
      'Alex Example',
      '2 subtasks',
    ]))
  })

  it('delegates task list selection to the SQL read-model query', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => (
      readModelListResult(input, [row()] as unknown as ReadModelListRow<typeof input.kind>[])
    ))

    const model = selectTaskListPanelModel({
      readModel: readModelQuerySource(queryListRows),
      search: 'read model',
      filters: { projectId: 'project_read_model', mode: 'project' },
      today: '2026-06-27',
      selectedTaskId: 'task_alpha',
      listMode: 'project',
      openTaskPanel: vi.fn(),
    })

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      search: 'read model',
      filters: expect.objectContaining({ projectId: 'project_read_model' }),
    }))
    expect(model.items[0]).toMatchObject({ id: 'task_alpha', selected: true })
    expect(model.planningGroups[0]).toMatchObject({ id: 'project:project_read_model', label: 'Read Model' })
  })
})
