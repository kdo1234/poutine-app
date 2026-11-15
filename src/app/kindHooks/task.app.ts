// Task's app-layer hooks. Names only task (KIND-2).
import { deleteUnknownMessage } from '../../domain/deleteWording'
import { recurringChainRootId, taskDeleteChoice } from '../../domain/recurringTaskMaterialization'
import type { LayerHooks } from './kindHooks'
import { taskSaveHooks } from './task.save'
import { makeTaskOrchestrators, type TaskOrchestratorContext } from '../orchestrators/taskOrchestrators'

/** What Delete on a task in a series needs from the shell (one object, built by the composition root). */
export type TaskDeleteSeriesPorts = {
  chainMembers: (rootId: string) => Promise<readonly string[]>
  showMessage: (message: string) => void
  /** The button index picked, or null when cancelled. */
  choose: (options: { title: string; message: string; choices: readonly string[] }) => Promise<number | null>
  archive: (id: string) => Promise<void>
  runSeries: (task: { id: string; recurrenceSourceId?: string; title: string }) => Promise<unknown>
}

export type TaskHookContext = TaskOrchestratorContext & { deleteSeries: TaskDeleteSeriesPorts }

type TaskFactory = ReturnType<typeof makeTaskOrchestrators>
/** The task functions beyond the hooks, spread onto `kindActions.task`. */
export type TaskExtras = Pick<TaskFactory, 'taskCreateFromSuggestion' | 'taskCreateFromChecklist' | 'tasksCreateFromChatSuggestions' | 'taskCreateFromChatMessage' | 'taskWithNoteCreateFromChatMessage' | 'taskCreateAndRemoveSuggestion'>

export const taskAppHooks = {
  ...taskSaveHooks,
  createObject: (options, ctx) => makeTaskOrchestrators(ctx).taskCreateFromButton(options),
  mergeObjects: (ids, ctx) => makeTaskOrchestrators(ctx).taskMergeTasks([...ids]),
  cloneDraft: (record, ctx) => makeTaskOrchestrators(ctx).taskDraftClone(record),
  planDelete: async (record, ctx) => {
    const { deleteSeries } = ctx
    let members: readonly string[]
    try {
      members = await deleteSeries.chainMembers(recurringChainRootId(record))
    } catch {
      // The index can't say (READ-2): refuse the delete and tell the user, as the other delete paths do.
      deleteSeries.showMessage(deleteUnknownMessage)
      return 'handled'
    }
    const choice = taskDeleteChoice(record, members.length)
    if (choice === 'plain') return 'proceed'
    const title = record.name || 'this task'
    const seriesOnly = choice === 'seriesOnly'
    const picked = await deleteSeries.choose({
      title: `Delete task "${title}"`,
      message: seriesOnly
        ? 'This is the first occurrence, and later ones link to it. Delete them all, or archive it to keep them.'
        : 'Delete only this occurrence, or every occurrence, finished and archived ones too.',
      choices: seriesOnly ? [`Whole series (${members.length})`, 'Archive instead'] : ['This occurrence', `Whole series (${members.length})`],
    })
    if (picked === null) return 'handled'
    if (!seriesOnly && picked === 0) return 'proceed'
    if (seriesOnly && picked === 1) {
      await deleteSeries.archive(record.id)
      return 'handled'
    }
    await deleteSeries.runSeries({ id: record.id, recurrenceSourceId: record.recurrenceSourceId, title })
    return 'handled'
  },
  extras: (ctx): TaskExtras => {
    const factory = makeTaskOrchestrators(ctx)
    return {
      taskCreateFromSuggestion: factory.taskCreateFromSuggestion,
      taskCreateFromChecklist: factory.taskCreateFromChecklist,
      tasksCreateFromChatSuggestions: factory.tasksCreateFromChatSuggestions,
      taskCreateFromChatMessage: factory.taskCreateFromChatMessage,
      taskWithNoteCreateFromChatMessage: factory.taskWithNoteCreateFromChatMessage,
      taskCreateAndRemoveSuggestion: factory.taskCreateAndRemoveSuggestion,
    }
  },
} satisfies LayerHooks<'app', 'task'>
