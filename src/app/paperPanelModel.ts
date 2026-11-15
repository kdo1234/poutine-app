import type { RelatedObjectSectionModel } from '../components/ObjectPanelShared'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import { taskReferenceLabel } from '../domain/references'
import type { PaperRecord, TaskRecord } from '../domain/types'
import type { ReadModelView } from '../services/readModel/client/types'
import { relatedSearchValue } from './relatedListFilters'
import { localDateKey } from './uiText'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { objectRecordsFromConfiguredReadModelRows } from './readModelListRows'
import { readModelByIdQueryInput } from './readModelQueryInputs'
import { sourceLinkedRelatedSectionModels } from './sourceLinkedRelatedSections'

/** The page's linked task (single-object read-model lookup); project references resolve
 *  through `ObjectReferenceResolution`. */
export type PaperPanelReferenceModel = {
  linkedTask: TaskRecord | undefined
  linkedTaskTitle: string
  linkedTaskExists: boolean
  linkedTaskError: string
}

export function paperPanelReferenceModel(page: PaperRecord, deps: {
  readModel: ReadModelView | null | undefined
  today?: string
}): PaperPanelReferenceModel {
  const today = deps.today ?? localDateKey()
  const linkedTaskResult = page.taskId
    ? queryTaskReadModelRows(deps.readModel, readModelByIdQueryInput<'task'>({
      id: page.taskId,
      today,
    }))
    : undefined
  const linkedTask = linkedTaskResult?.rows[0] ? objectRecordsFromConfiguredReadModelRows('task', [linkedTaskResult.rows[0]])[0] : undefined
  return {
    linkedTask,
    linkedTaskTitle: linkedTask ? linkedTask.name || linkedTask.id : page.taskId ? taskReferenceLabel(page.taskId, linkedTask ? [linkedTask] : []) : '',
    linkedTaskExists: Boolean(linkedTask),
    linkedTaskError: linkedTaskResult?.error ?? '',
  }
}

export function paperRelatedSectionModels(page: PaperRecord, deps: {
  readModel: ReadModelView | null | undefined
  taskFilters: Record<string, string>
  noteFilters: Record<string, string>
  configs: readonly RelatedSectionConfig[]
  taskAction?: RelatedObjectSectionModel['action']
  noteAction?: RelatedObjectSectionModel['action']
  onTaskFilterChange?: (value: string) => void
  onNoteFilterChange?: (value: string) => void
  today?: string
}): RelatedObjectSectionModel[] {
  const today = deps.today ?? localDateKey()
  const taskFilterValue = relatedSearchValue(deps.taskFilters, page.id)
  const noteFilterValue = relatedSearchValue(deps.noteFilters, page.id)
  return sourceLinkedRelatedSectionModels({
    readModel: deps.readModel,
    parent: { kind: 'paper', id: page.id },
    linkFilterKey: 'sourcePaperId',
    taskFilters: deps.taskFilters,
    noteFilters: deps.noteFilters,
    configs: deps.configs,
    today,
    taskSection: {
      action: deps.taskAction,
      filter: {
        value: taskFilterValue,
        onChange: deps.onTaskFilterChange ?? (() => undefined),
      },
    },
    noteSection: {
      action: deps.noteAction,
      filter: {
        value: noteFilterValue,
        onChange: deps.onNoteFilterChange ?? (() => undefined),
      },
    },
  })
}
