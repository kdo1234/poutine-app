import { addLocalDays, localDateFromKey, localDateKey, nowDate } from '../domain/dateKeys'
import type { TaskRecord } from '../domain/types'
import { snoozeNotSavedNotice } from '../domain/appNotices'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { publishAppNotice, reportUiPromiseFailure } from './appNoticeStore'
import { saveManySaveMutation, type ObjectMutationReport, type SaveManyRequest, mutationFailure, mutationSucceeded } from './objectMutationCoordinator'

export interface TaskSnoozeActionsDeps {
  workspaceReady: boolean
  taskRecords: TaskRecord[]
  isWorkspaceObjectPersisted: (objectId: string | undefined) => boolean
  resolveTask?: (id: string) => Promise<TaskRecord | null>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  patchDraft?: (objectKey: string, field: string, value: unknown) => void
  now?: () => Date
}

export interface TaskSnoozeActions {
  snoozeTaskToTomorrow: (id: string) => void
  snoozeTasksToTomorrow: (ids: string[]) => void
}

export function taskSnoozeTomorrowDate(now = nowDate()): string {
  return localDateKey(addLocalDays(now, 1))
}

export function taskSnoozeDate(task: Pick<TaskRecord, 'dueDate'>, now = nowDate()): string {
  const dueDate = task.dueDate?.trim()
  const date = dueDate ? localDateFromKey(dueDate) : null
  if (!date) return taskSnoozeTomorrowDate(now)
  return localDateKey(addLocalDays(date, 1))
}

export function makeTaskSnoozeActions(deps: TaskSnoozeActionsDeps): TaskSnoozeActions {
  function taskForSnooze(id: string) {
    return deps.taskRecords.find((task) => task.id === id)
  }

  async function resolveTaskForSnooze(id: string) {
    return taskForSnooze(id) ?? await deps.resolveTask?.(id) ?? null
  }

  async function persistSnoozedTaskUpdates(updates: Array<{ previous: TaskRecord; updated: TaskRecord }>) {
    const report = await deps.saveManyObjectMutations({
      source: 'orchestrator',
      mutations: updates.map((update) => saveManySaveMutation('task', update.updated, update.previous)),
    })
    if (!mutationSucceeded(report)) {
      for (const update of updates) {
        deps.patchDraft?.(update.updated.id, 'dueDate', update.previous.dueDate ?? '')
      }
      publishAppNotice(snoozeNotSavedNotice(mutationFailure(report)?.message ?? 'The tasks could not be saved.'))
    }
  }

  async function snoozeTasksToTomorrowAsync(ids: string[]) {
    if (!deps.workspaceReady) return
    const uniqueIds = [...new Set(ids)].filter(Boolean)
    if (uniqueIds.length === 0) return
    const now = deps.now?.() ?? nowDate()
    const updates: Array<{ previous: TaskRecord; updated: TaskRecord }> = []
    for (const id of uniqueIds) {
      const task = await resolveTaskForSnooze(id)
      if (!task || !deps.isWorkspaceObjectPersisted(task.id)) continue
      const dueDate = taskSnoozeDate(task, now)
      const updated: TaskRecord = {
        ...task,
        dueDate,
        updatedAt: now.toISOString(),
      }
      updates.push({ previous: task, updated })
      deps.patchDraft?.(task.id, 'dueDate', dueDate)
    }
    if (updates.length > 0) {
      void persistSnoozedTaskUpdates(updates).catch((error: unknown) => {
        for (const update of updates) deps.patchDraft?.(update.updated.id, 'dueDate', update.previous.dueDate ?? '')
        publishAppNotice(snoozeNotSavedNotice(plainErrorCause(error)))
      })
    }
  }

  function snoozeTasksToTomorrow(ids: string[]) {
    void snoozeTasksToTomorrowAsync(ids).catch(reportUiPromiseFailure)
  }

  return {
    snoozeTaskToTomorrow: (id: string) => snoozeTasksToTomorrow([id]),
    snoozeTasksToTomorrow,
  }
}
