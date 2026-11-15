import { isPoutineId } from './ids'
import { createTask } from './markdown'
import type { TaskListFilters, TaskListMode } from './taskListFilters'
import type { ObjectKind, TaskRecord, TaskStatus } from './types'
import { tagsPatch } from './taskNoteTags'

/** Fields a new task takes from the list, column, or related section it was typed into. */
export type InlineTaskScope = {
  projectId?: string
  parentTaskId?: string
  assignees?: string[]
  dueDate?: string
  status?: TaskStatus
  urgent?: boolean
  transcriptId?: string
  /** Tags from `#tag` chips (lower case). */
  tags?: string[]
}

/** How the add row's title was typed: what the save must not read, and whether the list will show it. */
export type InlineTaskCreateOptions = {
  /** Quick-add tokens the user turned back into text (`quickAddTokenKey`): an @name here is not resolved. */
  ignoredTokens?: readonly string[]
  /** The chips moved the task out of the list it was typed into (another project or day). */
  notShownHere?: boolean
  /** People and projects the popup's "Create …" row named: saved before the task, with these ids. */
  created?: readonly QuickAddCreatedRecord[]
}

/** A record a quick-add "Create person/project" row asks the save to create. */
export type QuickAddCreatedRecord = { kind: ObjectKind; id: string; name: string }

export type InlineTaskCreate = (name: string, scope: InlineTaskScope, options?: InlineTaskCreateOptions) => void | Promise<void>

const concreteListStatuses = new Set<string>(['new', 'open', 'done', 'skipped'])

export function inlineTaskScopeFromList(input: {
  filters: Pick<TaskListFilters, 'status' | 'due' | 'priority' | 'projectId' | 'assigneeId'>
  today: string
  listMode?: TaskListMode
  /** A board column wins over the list's status filter. */
  status?: TaskStatus
}): InlineTaskScope {
  const { filters, today, listMode, status } = input
  const scope: InlineTaskScope = {}
  if (filters.projectId) scope.projectId = filters.projectId
  if (filters.assigneeId && isPoutineId(filters.assigneeId, 'person')) scope.assignees = [filters.assigneeId]
  if ((filters.due === 'today' || listMode === 'today') && today) scope.dueDate = today
  if (filters.priority === 'urgent') scope.urgent = true
  const listStatus = concreteListStatuses.has(filters.status) ? filters.status as TaskStatus : undefined
  const resolved = status ?? listStatus
  if (resolved) scope.status = resolved
  return scope
}

/** Add-task scope for a related section, or nothing when the section is not tasks. */
export function inlineTaskAddScope(
  sectionKind: ObjectKind,
  parentKind: ObjectKind | undefined,
  parentId: string | undefined,
): InlineTaskScope | undefined {
  if (sectionKind !== 'task') return undefined
  return inlineTaskScopeFromParent(parentKind, parentId)
}

export function inlineTaskScopeFromParent(kind: ObjectKind | undefined, id: string | undefined): InlineTaskScope {
  if (!kind || !id) return {}
  if (kind === 'project') return { projectId: id }
  if (kind === 'person') return { assignees: [id] }
  if (kind === 'task') return { parentTaskId: id }
  if (kind === 'transcript') return { transcriptId: id }
  return {}
}

/** A task ready to save, or null when the title is blank. */
export function inlineTaskRecord(name: string, scope: InlineTaskScope): TaskRecord | null {
  const title = name.trim()
  if (!title) return null
  return createTask(title, inlineTaskPatch(scope))
}

export function inlineTaskPatch(scope: InlineTaskScope): Partial<TaskRecord> {
  return {
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.parentTaskId ? { parentTaskId: scope.parentTaskId } : {}),
    ...(scope.assignees && scope.assignees.length > 0 ? { assignees: [...scope.assignees] } : {}),
    ...(scope.dueDate ? { dueDate: scope.dueDate } : {}),
    ...(scope.status ? { status: scope.status } : {}),
    ...(scope.urgent ? { urgent: true } : {}),
    ...(scope.transcriptId ? { transcriptId: scope.transcriptId } : {}),
    ...tagsPatch(scope.tags),
  }
}
