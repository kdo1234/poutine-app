import { taskMatchesListRule, type GeneratedTaskListFilters } from '../domain/poutineRules'

/**
 * Test oracle: does `task` pass the task-list status, priority and due
 * filters, evaluated in memory from task-list.yaml? The app filters in SQL
 * (ruleSql.ts); the parity tests compare that SQL against this.
 */
export function taskMatchesListFiltersOracle(task: object, filters: GeneratedTaskListFilters, today: string): boolean {
  return taskMatchesListRule('status', filters.status, task, today)
    && taskMatchesListRule('priority', filters.priority, task, today)
    && taskMatchesListRule('due', filters.due, task, today)
}
