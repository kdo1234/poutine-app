import { enumOptionLabel } from './enumLabels'
import type { TaskRecord, TaskStatus } from './types'

// Kanban board bucketing for the tasks list panel board view mode. Columns are
// the canonical task statuses (Skipped only when it holds a task); incoming task order (already sorted by the
// read-model list query) is preserved inside each column.
export type TaskBoardColumn = {
  status: TaskStatus
  label: string
  tasks: TaskRecord[]
}

export const taskBoardColumnOrder: readonly TaskStatus[] = ['new', 'open', 'done', 'skipped']

/** Columns shown even when empty. A skipped occurrence is normally archived (D2): its column
 *  appears only while the list holds one (an un-archived one never vanishes from the board, S27). */
const alwaysShownColumns: ReadonlySet<TaskStatus> = new Set(['new', 'open', 'done'])

export function groupTasksForBoard(tasks: readonly TaskRecord[]): TaskBoardColumn[] {
  return taskBoardColumnOrder.map((status) => ({
    status,
    label: enumOptionLabel(status),
    tasks: tasks.filter((task) => task.status === status),
  })).filter((column) => alwaysShownColumns.has(column.status) || column.tasks.length > 0)
}
