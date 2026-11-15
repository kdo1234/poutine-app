import { describe, expect, it } from 'vitest'
import { inlineTaskPatch, inlineTaskRecord, inlineTaskScopeFromList, inlineTaskScopeFromParent } from './inlineTaskScope'
import type { TaskListFilters } from './taskListFilters'

function filters(patch: Partial<TaskListFilters> = {}): TaskListFilters {
  return {
    archive: 'active',
    mode: 'list',
    status: 'notDone',
    due: 'all',
    priority: 'all',
    projectId: '',
    assigneeId: '',
    sort: 'updated',
    direction: 'desc',
    ...patch,
  }
}

describe('inline task scope', () => {
  it('fills a task from the list filter and lets a board column set the status', () => {
    expect(inlineTaskScopeFromList({
      filters: filters({
        projectId: 'project_house',
        assigneeId: 'person_alex',
        due: 'today',
        priority: 'urgent',
        status: 'open',
      }),
      today: '2026-06-27',
    })).toEqual({
      projectId: 'project_house',
      assignees: ['person_alex'],
      dueDate: '2026-06-27',
      urgent: true,
      status: 'open',
    })
    expect(inlineTaskScopeFromList({
      filters: filters({ status: 'done' }),
      today: '2026-06-27',
      status: 'new',
    }).status).toBe('new')
  })

  it('does not treat a filter token or an email as a person', () => {
    expect(inlineTaskScopeFromList({
      filters: filters({ assigneeId: '__none__', status: 'all', due: 'none' }),
      today: '2026-06-27',
    })).toEqual({})
    expect(inlineTaskScopeFromList({
      filters: filters({ assigneeId: 'foo@bar.com' }),
      today: '2026-06-27',
    })).toEqual({})
  })

  it('dates a task typed in Today', () => {
    expect(inlineTaskScopeFromList({
      filters: filters({ due: 'all' }),
      today: '2026-06-27',
      listMode: 'today',
    })).toEqual({ dueDate: '2026-06-27' })
  })

  it('scopes a related task to its parent', () => {
    expect(inlineTaskScopeFromParent('project', 'project_house')).toEqual({ projectId: 'project_house' })
    expect(inlineTaskScopeFromParent('person', 'person_alex')).toEqual({ assignees: ['person_alex'] })
    expect(inlineTaskScopeFromParent('task', 'task_parent')).toEqual({ parentTaskId: 'task_parent' })
    expect(inlineTaskScopeFromParent('transcript', 'transcript_standup')).toEqual({ transcriptId: 'transcript_standup' })
    expect(inlineTaskScopeFromParent('note', 'note_1')).toEqual({})
    expect(inlineTaskScopeFromParent(undefined, undefined)).toEqual({})
  })

  it('builds a task from the trimmed title and skips a blank one', () => {
    const task = inlineTaskRecord('  Buy milk  ', { projectId: 'project_house', urgent: true })
    expect(task?.name).toBe('Buy milk')
    expect(task?.projectId).toBe('project_house')
    expect(task?.urgent).toBe(true)
    expect(task?.status).toBe('new')
    expect(inlineTaskRecord('   ', {})).toBeNull()
  })

  it('patches only the fields the scope named', () => {
    expect(inlineTaskPatch({ projectId: 'project_house', urgent: true })).toEqual({
      projectId: 'project_house',
      urgent: true,
    })
    expect(inlineTaskPatch({})).toEqual({})
  })
})
