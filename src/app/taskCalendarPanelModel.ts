import { formatLocalDate } from '../domain/dateDisplay'
import type { TaskListFilters } from '../domain/taskListFilters'
import type { TaskRecord } from '../domain/types'
import type { ReadModelView } from '../services/readModel/client/types'
import { localDateKey, monthGridDates } from './uiText'
import { objectRecordsFromConfiguredReadModelRows, READ_MODEL_MAIN_LIST_LIMIT } from './readModelListRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { pushToMapList } from '../domain/mapList'

type TaskReadModelQuerySource = ReadModelView

type TaskCalendarDay = {
  key: string
  dayOfMonth: number
  inMonth: boolean
  isToday: boolean
  tasks: TaskRecord[]
}

export type TaskCalendarModel = {
  monthLabel: string
  days: TaskCalendarDay[]
  overdueTasks: TaskRecord[]
  error: string
}

// Month-grid model for the tasks list calendar view mode. Tasks are fetched
// through the SQLite read model with an explicit dueDate range covering the
// visible month grid, plus a second bounded query for overdue active tasks.
export function selectTaskCalendarPanelModel(input: {
  readModel: TaskReadModelQuerySource | null | undefined
  search: string
  filters: Partial<TaskListFilters>
  anchor: Date
  today: string
  currentUserId?: string
}): TaskCalendarModel {
  const gridDates = monthGridDates(input.anchor)
  const gridKeys = gridDates.map(localDateKey)
  const monthResult = queryTaskReadModelRows(input.readModel, {
    search: input.search,
    filters: calendarQueryFilters(input.filters),
    extraFilters: { dueFrom: gridKeys[0], dueTo: gridKeys[gridKeys.length - 1] },
    today: input.today,
    currentUserId: input.currentUserId,
    limit: READ_MODEL_MAIN_LIST_LIMIT * 2,
  })
  const overdueResult = queryTaskReadModelRows(input.readModel, {
    search: input.search,
    filters: { ...calendarQueryFilters(input.filters), due: 'overdue' },
    today: input.today,
    currentUserId: input.currentUserId,
    limit: READ_MODEL_MAIN_LIST_LIMIT,
  })

  const monthTasks = objectRecordsFromConfiguredReadModelRows('task', monthResult.rows)
  const tasksByDueDate = new Map<string, TaskRecord[]>()
  for (const task of monthTasks) {
    if (!task.dueDate) continue
    pushToMapList(tasksByDueDate, task.dueDate, task)
  }

  const anchorMonth = input.anchor.getMonth()
  const days = gridDates.map((date, index) => {
    const key = gridKeys[index] ?? ''
    return {
      key,
      dayOfMonth: date.getDate(),
      inMonth: date.getMonth() === anchorMonth,
      isToday: key === input.today,
      tasks: tasksByDueDate.get(key) ?? [],
    }
  })

  return {
    monthLabel: formatLocalDate(input.anchor, 'monthYear'),
    days,
    overdueTasks: objectRecordsFromConfiguredReadModelRows('task', overdueResult.rows),
    error: monthResult.error ?? overdueResult.error ?? '',
  }
}

// Calendar cells bucket by explicit dueDate range, so mode/due list filters do
// not apply; other scoped filters (status, priority, project, assignee,
// archive) stay respected.
function calendarQueryFilters(filters: Partial<TaskListFilters>): Partial<TaskListFilters> {
  return { ...filters, mode: 'list', due: 'all' }
}
