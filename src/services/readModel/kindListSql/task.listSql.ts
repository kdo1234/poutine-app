// Task's list SQL. READ-4: SQL stays under src/services/readModel. Names only task (KIND-2).
import { taskListLeadingOrderClauses, taskListSortColumn } from '../../../domain/taskListRules'
import { sameVaultSql } from '../vaultScope'
import { scalarText } from '../../../domain/scalarText'
import { projectIdListFilter, activeTaskStatusSql, taskRuleFilter, taskAssigneeFilter, yesFilter, tagFilter, pageTags } from '../listSqlHelpers'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const taskListSql = {
  filters: {
    status: taskRuleFilter('status', { otherwise: 'equals' }),
    due: taskRuleFilter('due'),
    priority: taskRuleFilter('priority'),
    mode: taskRuleFilter('mode'),
    dueFrom: (value, { alias }) => value ? { where: `${alias}."dueDate" <> '' AND ${alias}."dueDate" >= ?`, params: [scalarText(value)] } : undefined,
    dueTo: (value, { alias }) => value ? { where: `${alias}."dueDate" <> '' AND ${alias}."dueDate" <= ?`, params: [scalarText(value)] } : undefined,
    hasRecurrence: yesFilter(({ alias }) => ({ where: `${alias}."recurrence" IS NOT NULL AND ${alias}."recurrence" <> ''` })),
    assigneeId: taskAssigneeFilter,
    projectIds: (value, { alias }) => projectIdListFilter(value, alias),
    tag: tagFilter('task'),
  },
  sortColumn: (field) => taskListSortColumn(field),
  leadingOrder: (alias) => taskListLeadingOrderClauses(alias),
  relatedNameSearch: ['projectId', 'assignees'],
  computedColumns: {
    openSubtaskCount: (alias) => `(SELECT COUNT(*) FROM "task" child WHERE ${sameVaultSql('child', alias)} AND child."parentTaskId" = ${alias}."id" AND ${activeTaskStatusSql('child')})`,
  },
  rowFields: (db, rows) => pageTags(db, 'task', rows),
} satisfies ListSqlExtension<'task'>
