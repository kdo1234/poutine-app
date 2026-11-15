/**
 * The task list rules (shared/poutine-rules/rules/task-list.yaml): the task
 * list's filter groups (status, priority, due, mode) and sort, as CEL
 * expressions over a task and `today`. Filters compile to WHERE clauses
 * (src/services/readModel/ruleSql.ts). Sort keys are not ORDER BY text:
 * `pinnedFirst` / `urgentFirst`, when set, sort that column first (DESC), and
 * `fields` maps a sort id to `task.<column>` (KIND-2).
 */
import { load as loadYaml } from 'js-yaml'
import taskListRaw from '../../shared/poutine-rules/rules/task-list.yaml?raw'

export type TaskListFilterGroup = 'status' | 'priority' | 'due' | 'mode'

export interface TaskListRules {
  filters: Record<TaskListFilterGroup, Record<string, string>>
  sort: {
    pinnedFirst?: string
    urgentFirst?: string
    fields?: Record<string, string>
  }
}

export const taskListRules = (loadYaml(taskListRaw) as { taskList: TaskListRules }).taskList

const taskSortColumnPattern = /^task\.([A-Za-z_][A-Za-z0-9_]*)$/u

/** Columns that sort ahead of the requested field. `pinned` is always first when its rule is set. */
export function taskListLeadingColumns(): string[] {
  const columns: string[] = []
  if (taskListRules.sort.pinnedFirst?.trim()) columns.push('pinned')
  if (taskListRules.sort.urgentFirst?.trim()) columns.push('urgent')
  return columns
}

/** `alias."pinned" DESC`, then `alias."urgent" DESC`, for the rules that are set. */
export function taskListLeadingOrderClauses(alias: string): string[] {
  return taskListLeadingColumns().map((column) => `${alias}."${column}" DESC`)
}

/** The sort id (`due`) or the column it names (`dueDate`) → the SQL column. Anything else is unset. */
export function taskListSortColumn(field: string): string | undefined {
  const columns = taskListSortFieldColumns()
  if (Object.prototype.hasOwnProperty.call(columns, field)) return columns[field]
  return Object.values(columns).includes(field) ? field : undefined
}

/** `sort.fields` as sort id → column. An expression that is not `task.<column>` is a broken rule. */
export function taskListSortFieldColumns(): Record<string, string> {
  const columns: Record<string, string> = {}
  for (const [key, expression] of Object.entries(taskListRules.sort.fields ?? {})) {
    const match = taskSortColumnPattern.exec(expression.trim())
    if (!match) throw new Error(`task-list.yaml sort.fields.${key} must be task.<column>, not ${expression}`)
    columns[key] = match[1] ?? ''
  }
  return columns
}
