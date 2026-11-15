import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import type { TaskRecord } from './types'
import { groupTasksForPlanningMode } from './taskListView'
import { taskMatchesListRule } from './poutineRules'
import { at } from '../test/at';

function task(overrides: Partial<TaskRecord>): TaskRecord {
  return recordWithDefaults('task', {
    id: overrides.id ?? 'task_1',
    name: overrides.name ?? 'Task',
    status: overrides.status ?? 'open',
    assignees: overrides.assignees ?? [],
    urgent: overrides.urgent ?? false,
    projectId: overrides.projectId,
    dueDate: overrides.dueDate,
    completedAt: overrides.completedAt,
    createdAt: overrides.createdAt ?? '2026-05-10T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-05-10T10:00:00.000Z',
    pinned: overrides.pinned ?? false,
  })
}

describe('task list view helpers', () => {
  it('groups task planning modes by date buckets, waiting, and project', () => {
    const tasks = [
      task({ id: 'task_overdue', name: 'Overdue', dueDate: '2026-05-17', projectId: 'project_alpha' }),
      task({ id: 'task_today', name: 'Today', dueDate: '2026-05-18', projectId: 'project_beta' }),
      task({ id: 'task_upcoming', name: 'Upcoming', dueDate: '2026-05-19', projectId: 'project_alpha' }),
      task({ id: 'task_no_date', name: 'No date', projectId: '' }),
      task({ id: 'task_waiting', name: 'Waiting', assignees: [], projectId: 'project_alpha' }),
    ]
    const projectLabel = (id: string | undefined) => id === 'project_alpha' ? 'Alpha' : id === 'project_beta' ? 'Beta' : ''

    // The list hands each mode only the tasks its task-list.yaml mode rule keeps (the read-model SQL).
    const forMode = (mode: string) => tasks.filter((item) => taskMatchesListRule('mode', mode, item, '2026-05-18'))
    expect(groupTasksForPlanningMode(forMode('today'), 'today', '2026-05-18', projectLabel).map((group) => [group.label, group.tasks.map((item) => item.id)])).toEqual([
      ['Overdue', ['task_overdue']],
      ['Today', ['task_today']],
    ])
    expect(groupTasksForPlanningMode(forMode('next'), 'next', '2026-05-18', projectLabel).map((group) => [group.label, group.tasks.map((item) => item.id)])).toEqual([
      ['Upcoming', ['task_upcoming']],
      ['No Date', ['task_no_date', 'task_waiting']],
    ])
    expect(groupTasksForPlanningMode([at(tasks, 4)], 'waiting', '2026-05-18', projectLabel).map((group) => [group.label, group.tasks.map((item) => item.id)])).toEqual([
      ['Blocked / Waiting', ['task_waiting']],
    ])
    expect(groupTasksForPlanningMode(tasks, 'project', '2026-05-18', projectLabel).map((group) => [group.label, group.tasks.map((item) => item.id)])).toEqual([
      ['No Project', ['task_no_date']],
      ['Alpha', ['task_overdue', 'task_upcoming', 'task_waiting']],
      ['Beta', ['task_today']],
    ])
  })

  it('date groups are the task-list.yaml due rules (one rule source)', () => {
    const today = '2026-05-18'
    const tasks = ['2026-05-01', '2026-05-18', '2026-05-30', undefined].flatMap((dueDate, position) => [
      task({ id: `task_open_${position}`, dueDate }),
      task({ id: `task_done_${position}`, dueDate, status: 'done' }),
    ])
    const groupIds = (mode: 'today' | 'next', id: string) => groupTasksForPlanningMode(tasks, mode, today, () => '').find((group) => group.id === id)?.tasks.map((item) => item.id) ?? []
    const ruleIds = (rule: string) => tasks.filter((item) => taskMatchesListRule('due', rule, item, today)).map((item) => item.id)
    expect(groupIds('today', 'overdue')).toEqual(ruleIds('overdue'))
    expect(groupIds('today', 'today')).toEqual(ruleIds('today'))
    expect(groupIds('next', 'upcoming')).toEqual(ruleIds('upcoming'))
    expect(groupIds('next', 'no-date')).toEqual(ruleIds('none'))
  })
})
