import { formatLocalDate } from './dateDisplay'
import { liveObjectLabels, missingObjectLabel } from './liveObjectLabel'
import type { TaskStatus } from './types'
import { nowDate } from './dateKeys'

/** What a linked task line shows while the note is open. The file's link text is a cache. */
export type LinkedTaskLineView = {
  taskId: string
  name: string
  status: TaskStatus
  missing: boolean
  dueLabel: string
  assigneeLabel: string
}

export function linkedTaskLineView(input: {
  taskId: string
  exists: boolean
  name?: string
  status?: TaskStatus
  dueDate?: string
  assigneeIds?: readonly string[]
  assigneeNames?: readonly string[]
  now?: Date
}): LinkedTaskLineView {
  if (!input.exists) {
    return {
      taskId: input.taskId,
      name: missingObjectLabel,
      status: input.status ?? 'open',
      missing: true,
      dueLabel: '',
      assigneeLabel: '',
    }
  }
  const ids = input.assigneeIds ?? []
  const names = input.assigneeNames ?? []
  const assigneeLabel = liveObjectLabels(ids.map((id, index) => ({
    id,
    title: names[index]?.trim() || id,
    exists: true,
    detail: id.slice(-4),
  }))).map((label) => label.text).join(', ')
  return {
    taskId: input.taskId,
    name: input.name?.trim() || input.taskId,
    status: input.status ?? 'open',
    missing: false,
    dueLabel: input.dueDate ? formatLocalDate(input.dueDate, 'date', input.now ?? nowDate()) : '',
    assigneeLabel,
  }
}
