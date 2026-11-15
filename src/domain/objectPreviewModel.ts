import { formatLocalDate } from './dateDisplay'
import { enumOptionLabel } from './enumLabels'
import { getGeneratedPreviewItems } from './ruleAdapters'
import { objectListPersonReferenceSummaryLabel } from './objectListConfig'
import { isActiveTaskStatus } from './taskStatus'
import type { TaskRecord } from './types'

export type ObjectPreviewPersonRef = {
  id: string
  label: string
}

export type TaskPreviewModel = {
  task: TaskRecord
  statusLabel: string
  projectLabel: string
  assignees: ObjectPreviewPersonRef[]
  assigneeCount: number
  assigneeLabel: string
  dueLabel: string
  dueDateMissing: boolean
  updatedLabel: string
  openSubtaskCount: number
  isOverdue: boolean
  previewItemIds: string[]
}

export function buildTaskPreviewModel({
  task,
  projectLabel = '',
  assignees = [],
  assigneeCount,
  openSubtaskCount = 0,
  today,
}: {
  task: TaskRecord
  projectLabel?: string
  assignees?: ObjectPreviewPersonRef[]
  assigneeCount?: number
  openSubtaskCount?: number
  today: string
}): TaskPreviewModel {
  const firstAssignee = assignees.slice(0, 1)
  const visibleAssigneeCount = Math.max(assigneeCount ?? assignees.length, assignees.length)
  const todayDate = new Date(`${today}T12:00:00`)
  const previewItemIds = getGeneratedPreviewItems('task', {
    ...task,
    assignees: firstAssignee.map((assignee) => assignee.id),
    projectId: task.projectId ?? '',
  })
  return {
    task,
    statusLabel: enumOptionLabel(task.status),
    projectLabel,
    assignees: firstAssignee,
    assigneeCount: visibleAssigneeCount,
    assigneeLabel: firstAssignee[0] ? objectListPersonReferenceSummaryLabel(firstAssignee[0].label, visibleAssigneeCount) : '',
    dueLabel: previewItemIds.includes('dueDate') ? (task.dueDate ? formatLocalDate(task.dueDate, 'date', todayDate) : 'Unscheduled') : '',
    dueDateMissing: previewItemIds.includes('dueDate') && !task.dueDate,
    updatedLabel: previewItemIds.includes('updatedAt') && task.updatedAt ? formatLocalDate(task.updatedAt, 'date', todayDate) : '',
    openSubtaskCount,
    isOverdue: Boolean(task.dueDate && isActiveTaskStatus(task.status) && task.dueDate < today),
    previewItemIds,
  }
}
