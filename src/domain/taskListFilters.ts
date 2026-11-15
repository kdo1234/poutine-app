import { kindFilterDefaults } from './kindData'
import type { ObjectListFiltersByKind } from './kindTypes.generated'

export type TaskListStatusFilter = 'all' | 'notDone' | 'new' | 'open' | 'done' | 'skipped'
export type TaskListDueFilter = 'all' | 'overdue' | 'today' | 'upcoming' | 'none'
export type TaskListPriorityFilter = 'all' | 'urgent'
export type TaskListMode = 'list' | 'today' | 'next' | 'waiting' | 'project' | 'board' | 'calendar'

export type TaskListFilters = ObjectListFiltersByKind['task']

export const TASK_ASSIGNEE_NONE_FILTER_VALUE = '__none__'
/** Tasks owned by a team the current user belongs to (transitively). */
export const TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE = '__my_teams__'

export const defaultTaskListFilters = kindFilterDefaults().task as TaskListFilters
