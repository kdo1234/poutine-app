import { buildTaskPreviewModel } from '../domain/objectPreviewModel'
import type { DockListItem } from './types'
import { taskDockItem as computeTaskDockItem, taskPreviewMetaItems as computeTaskPreviewMetaItems } from '../components/dockItem'
import { type TaskListFilters, type TaskListMode } from '../domain/taskListFilters'
import { groupTasksForPlanningMode, taskPlanningModes } from '../domain/taskListView'
import type { TaskRecord } from '../domain/types'
import type { ListQueryResult, TaskListRow } from '../services/readModel'
import type { ReadModelView } from '../services/readModel/client/types'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { objectRecordFromConfiguredReadModelRow, objectRecordsFromConfiguredReadModelRows, READ_MODEL_MAIN_LIST_LIMIT } from './readModelListRows'
import type { WorkspaceOpenMode } from './types'
import { datedReadModelListQueryInput } from './readModelQueryInputs'
import { rowVaultId } from './rowVaultId'
import type { VaultRowScope } from './vaultRowScope'

type TaskReadModelQuerySource = ReadModelView

export function taskPreviewMetaItemsFromReadModelRow(row: TaskListRow, deps: {
  today: string
}) {
  // A row record leaves out the tags (a join); the row carries them.
  const task = { ...objectRecordFromConfiguredReadModelRow('task', row), tags: row.tags ?? [] }
  const preview = buildTaskPreviewModel({
    task,
    projectLabel: row.project?.exists ? row.project.name : '',
    assignees: row.assignees
      .filter((assignee) => assignee.exists)
      .slice(0, 1)
      .map((assignee) => ({ id: assignee.id, label: assignee.name })),
    assigneeCount: row.assignees.filter((assignee) => assignee.exists).length,
    openSubtaskCount: row.openSubtaskCount ?? 0,
    today: deps.today,
  })
  return computeTaskPreviewMetaItems(preview)
}

export function taskDockItemFromReadModelRow(row: TaskListRow, deps: {
  selected?: boolean
  today: string
  openTaskPanel: (id: string, mode?: WorkspaceOpenMode) => void
}): DockListItem {
  const task = objectRecordFromConfiguredReadModelRow('task', row)
  return computeTaskDockItem(task, { openTaskPanel: deps.openTaskPanel }, {
    selected: deps.selected,
    contextMenuState: {
      saved: true,
      pinned: row.pinned,
      archived: row.archived,
    },
    metaItems: taskPreviewMetaItemsFromReadModelRow(row, {
      today: deps.today,
    }),
  })
}

export function selectTaskListPanelModel(input: {
  readModel: TaskReadModelQuerySource | null | undefined
  search: string
  filters: Partial<TaskListFilters>
  today: string
  selectedTaskId?: string
  listMode: TaskListMode
  limit?: number
  /** This device's current user: "My tasks" and "My teams" filter on it in SQL. */
  currentUserId?: string
  openTaskPanel: (id: string, mode?: WorkspaceOpenMode) => void
  /** Multi-vault M2: badges merged rows and routes another vault's rows through openInVault. */
  vaultRowScope?: VaultRowScope
}): {
  result: ListQueryResult<TaskListRow>
  rows: TaskListRow[]
  tasks: TaskRecord[]
  items: DockListItem[]
  taskItemsById: Map<string, DockListItem>
  planningGroups: ReturnType<typeof groupTasksForPlanningMode>
} {
  // The board view always buckets by status, so it queries every status and
  // keeps the mode itself out of the SQL mode clauses.
  const queryFilters = input.listMode === 'board'
    ? { ...input.filters, mode: 'list' as const, status: 'all' as const }
    : input.filters
  const result = queryTaskReadModelRows(input.readModel, datedReadModelListQueryInput<'task'>(
    input.search,
    queryFilters,
    input.today,
    input.limit ?? READ_MODEL_MAIN_LIST_LIMIT,
    input.currentUserId,
  ))
  const rows = result.rows
  const tasks = objectRecordsFromConfiguredReadModelRows('task', rows)
  const projectNamesById = new Map(rows.flatMap((row) => row.project?.exists ? [[row.project.id, row.project.name] as const] : []))
  const items = rows.map((row) => {
    const item = taskDockItemFromReadModelRow(row, {
      selected: row.id === input.selectedTaskId,
      today: input.today,
      openTaskPanel: input.openTaskPanel,
    })
    return input.vaultRowScope ? input.vaultRowScope.scopeItem(rowVaultId(row), item) : item
  })
  const planningGroups = taskPlanningModes.includes(input.listMode)
    ? groupTasksForPlanningMode(tasks, input.listMode, input.today, (projectId) => projectId ? (projectNamesById.get(projectId) ?? projectId) : '')
    : []
  return {
    result,
    rows,
    tasks,
    items,
    taskItemsById: new Map(items.map((item) => [item.id, item])),
    planningGroups,
  }
}
