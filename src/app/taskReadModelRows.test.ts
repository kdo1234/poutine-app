// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultTaskListFilters } from '../domain/taskListFilters'
import type { ListQueryInput, TaskListRow } from '../services/readModel'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { objectRecordForIdFromReadModel } from './readModelListRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('task read-model row adapter', () => {
  it('returns empty-with-error when the task read model is unavailable', () => {
    const result = queryTaskReadModelRows(null, { today: '2026-06-27', limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates task list filters, search, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    queryTaskReadModelRows(readModelQuerySource(queryListRows), {
      search: 'alpha',
      filters: { ...defaultTaskListFilters, sort: 'due', direction: 'asc', projectId: 'project_alpha' },
      extraFilters: { parentTaskId: 'task_parent', sourceChatId: 'chat_alpha' },
      today: '2026-06-27',
      currentUserId: 'person_alex',
      limit: 25,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'task',
      search: 'alpha',
      filters: expect.objectContaining({
        archive: 'active',
        mode: 'list',
        projectId: 'project_alpha',
        parentTaskId: 'task_parent',
        sourceChatId: 'chat_alpha',
        today: '2026-06-27',
        currentUserId: 'person_alex',
      }),
      sort: [{ field: 'dueDate', direction: 'asc' }],
      page: { limit: 25, offset: 50 },
    })
  })

  it('hydrates a task record by id through the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => (
      readModelListResult(input as ListQueryInput<'task'>, [{
        id: 'task_current',
        kind: 'task',
        title: 'SQL task',
        name: 'SQL task',
        status: 'open',
        assignees: [{ id: 'person_alex', name: 'Alex Example', exists: true }],
        dueDate: '2026-06-10',
        urgent: true,
        sequence: 4,
        projectId: 'project_launch',
        parentTaskId: 'task_parent',
        transcriptId: 'transcript_260605_120000',
        createdAt: '2026-06-01T10:00:00.000Z',
        updatedAt: '2026-06-02T10:00:00.000Z',
        pinned: true,
        archived: true,
        path: 'task/task_current.toml',
        fields: { sourceChatId: 'chat_1', sourceChatMessageId: 'msg_1' },
      } as TaskListRow]) as never
    ))

    expect(objectRecordForIdFromReadModel(readModelQuerySource(queryListRows), {
      kind: 'task',
      id: 'task_current',
      today: '2026-06-27',
    })).toMatchObject({
      id: 'task_current',
      name: 'SQL task',
      status: 'open',
      assignees: ['person_alex'],
      projectId: 'project_launch',
      parentTaskId: 'task_parent',
      transcriptId: 'transcript_260605_120000',
      sourceChatId: 'chat_1',
      sourceChatMessageId: 'msg_1',
      dueDate: '2026-06-10',
      urgent: true,
      sequence: 4,
      pinned: true,
      archived: true,
    })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      search: '',
      filters: expect.objectContaining({
        id: 'task_current',
        archive: 'withArchived',
        today: '2026-06-27',
      }),
      page: { limit: 1, offset: 0 },
    }))
    expect(objectRecordForIdFromReadModel(null, {
      kind: 'task',
      id: 'task_current',
      today: '2026-06-27',
    })).toBeNull()
    expect(objectRecordForIdFromReadModel(readModelQuerySource(queryListRows), {
      kind: 'task',
      id: '',
      today: '2026-06-27',
    })).toBeNull()
  })

})
