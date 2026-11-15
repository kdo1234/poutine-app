import type { TaskRecord } from './types'
import type { TaskListMode } from './taskListFilters'
import { taskMatchesListRule } from './poutineRules'
import { pushToMapList } from './mapList'
import { compareText } from './appLocale'

export type TaskPlanningGroup = {
  id: string
  label: string
  tasks: TaskRecord[]
}

function pushGroup(groups: TaskPlanningGroup[], id: string, label: string, tasks: TaskRecord[]) {
  if (tasks.length > 0) groups.push({ id, label, tasks })
}

export const taskPlanningModes: readonly TaskListMode[] = ['today', 'next', 'waiting', 'project']

export function groupTasksForPlanningMode(
  tasks: TaskRecord[],
  mode: TaskListMode,
  today: string,
  projectLabel: (projectId: string | undefined) => string,
): TaskPlanningGroup[] {
  if (mode === 'list') return [{ id: 'list', label: 'Tasks', tasks }]
  const groups: TaskPlanningGroup[] = []
  // Groups are the task-list.yaml due rules (KIND-2/RULE-1), over the tasks the mode's rule kept.
  const dueGroup = (rule: string) => tasks.filter((task) => taskMatchesListRule('due', rule, task, today))
  if (mode === 'today') {
    pushGroup(groups, 'overdue', 'Overdue', dueGroup('overdue'))
    pushGroup(groups, 'today', 'Today', dueGroup('today'))
    return groups
  }
  if (mode === 'next') {
    pushGroup(groups, 'upcoming', 'Upcoming', dueGroup('upcoming'))
    pushGroup(groups, 'no-date', 'No Date', dueGroup('none'))
    return groups
  }
  if (mode === 'waiting') {
    pushGroup(groups, 'waiting', 'Blocked / Waiting', tasks)
    return groups
  }
  const byProject = new Map<string, TaskRecord[]>()
  for (const task of tasks) {
    const key = task.projectId || ''
    pushToMapList(byProject, key, task)
  }
  for (const [projectId, projectTasks] of [...byProject.entries()].sort(([left], [right]) => compareText(projectLabel(left), projectLabel(right)))) {
    pushGroup(groups, `project:${projectId || 'none'}`, projectId ? projectLabel(projectId) : 'No Project', projectTasks)
  }
  return groups
}
