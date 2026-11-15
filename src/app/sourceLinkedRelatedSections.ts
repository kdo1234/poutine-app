import type { RelatedObjectSectionModel } from '../components/ObjectPanelShared'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import type { ReadModelView } from '../services/readModel/client/types'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { objectRecordsFromConfiguredReadModelRows, READ_MODEL_RELATED_LIST_LIMIT } from './readModelListRows'
import { relatedNoteListFilters, relatedSearchValue, relatedTaskListFilters } from './relatedListFilters'
import { relatedObjectSectionModel, relatedSectionConfigFor } from './relatedObjectSectionModels'
import { datedRelatedReadModelQueryPair, undatedRelatedReadModelQueryPair } from './readModelQueryInputs'
import { queryTaskReadModelRows } from './taskReadModelRows'

type SourceLinkFilterKey = 'sourceId' | 'sourcePaperId'

type SourceLinkedSectionOverrides = Pick<RelatedObjectSectionModel,
  'action' | 'className' | 'emptyLabel' | 'filter'
>

export function sourceLinkedRelatedSectionModels(input: {
  readModel: ReadModelView | null | undefined
  parent: { kind: 'paper' | 'source'; id: string }
  linkFilterKey: SourceLinkFilterKey
  taskFilters: Record<string, string>
  noteFilters: Record<string, string>
  configs: readonly RelatedSectionConfig[]
  today: string
  taskSection?: SourceLinkedSectionOverrides
  noteSection?: SourceLinkedSectionOverrides
}): RelatedObjectSectionModel[] {
  const taskFilterValue = relatedSearchValue(input.taskFilters, input.parent.id)
  const taskFilters = relatedTaskListFilters(input.taskFilters, input.parent.id)
  const taskQuery = datedRelatedReadModelQueryPair<'task'>(taskFilterValue, taskFilters, { [input.linkFilterKey]: input.parent.id }, input.today, READ_MODEL_RELATED_LIST_LIMIT)
  const linkedTaskRows = queryTaskReadModelRows(input.readModel, taskQuery.filtered)
  const allLinkedTaskRows = queryTaskReadModelRows(input.readModel, taskQuery.all)

  const noteFilterValue = relatedSearchValue(input.noteFilters, input.parent.id)
  const noteFilters = relatedNoteListFilters(input.noteFilters, input.parent.id)
  const noteQuery = undatedRelatedReadModelQueryPair(noteFilterValue, noteFilters, { [input.linkFilterKey]: input.parent.id }, READ_MODEL_RELATED_LIST_LIMIT)
  const linkedNoteRows = queryNoteReadModelRows(input.readModel, noteQuery.filtered)
  const allLinkedNoteRows = queryNoteReadModelRows(input.readModel, noteQuery.all)

  const taskRowsById = new Map(linkedTaskRows.rows.map((row) => [row.id, row]))
  const linkedTasks = objectRecordsFromConfiguredReadModelRows('task', linkedTaskRows.rows)
  const linkedNotes = objectRecordsFromConfiguredReadModelRows('note', linkedNoteRows.rows)

  return [
    relatedObjectSectionModel({
      relatedKind: 'task',
      config: relatedSectionConfigFor(input.configs, 'task'),
      label: 'Tasks',
      heading: 'Tasks',
      records: linkedTasks,
      taskRows: linkedTasks.flatMap((task) => taskRowsById.get(task.id) ?? []),
      total: allLinkedTaskRows.totalCount,
      hiddenPreviewContext: input.parent,
      compactHeader: true,
      showCount: false,
      action: input.taskSection?.action,
      filter: input.taskSection?.filter,
      className: input.taskSection?.className,
      emptyLabel: input.taskSection?.emptyLabel,
    }),
    relatedObjectSectionModel({
      relatedKind: 'note',
      config: relatedSectionConfigFor(input.configs, 'note'),
      label: 'Notes',
      heading: 'Notes',
      records: linkedNotes,
      rows: linkedNoteRows.rows,
      total: allLinkedNoteRows.totalCount,
      hiddenPreviewContext: input.parent,
      compactHeader: true,
      showCount: false,
      action: input.noteSection?.action,
      filter: input.noteSection?.filter,
      className: input.noteSection?.className,
      emptyLabel: input.noteSection?.emptyLabel,
    }),
  ]
}
