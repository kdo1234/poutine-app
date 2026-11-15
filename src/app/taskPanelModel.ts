import { parentAssignmentBlocked, type ObjectReferenceResolution } from '../domain/referenceResolution'
import { referenceDraftValueId } from '../domain/referenceDraft'
import type { NoteRecord, ObjectKind, SourceRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import type { ReadModelView } from '../services/readModel/client/types'
import type { ReadModelListRow, NoteBacklinkRow, TaskListRow } from '../services/readModel'
import type { ObjectPanelSectionDefinition } from '../domain/objectPanelDefinitions'
import { taskStatusDraftPatch } from './appHelpers'
import type { TaskEditorDraft } from './types'
import type { TaskOrderContext } from './useObjectDragAndDrop'
import type { RelatedPreviewContext } from './types'
import { relatedSectionConfigFor } from './relatedObjectSectionModels'
import { relatedSectionRulesFromKind, type RelatedSectionStyle } from './relatedSectionRulesFromKind'
import { relatedNoteListFilters, relatedSearchValue, relatedTaskListFilters } from './relatedListFilters'
import { localDateKey } from './uiText'
import { READ_MODEL_RELATED_LIST_LIMIT, type ObjectReadModelListQueryInput } from './readModelListRows'
import { withRelatedSectionLists, relatedListRowsForRecords, type RelatedSectionQuery } from './relatedSectionQuery'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { queryTranscriptReadModelRows } from './transcriptReadModelRows'
import { relatedSourceQueryRows, relatedSourceSectionQuery, relatedSourceSectionStyle } from './relatedSourceSection'

export type TaskRelatedKind = 'note' | 'task' | 'transcript' | 'source'
type TaskRelatedRecord = NoteRecord | TaskRecord | TranscriptRecord | SourceRecord

export const taskPanelFieldRules = {
  status: { field: 'status', transform: 'taskStatusDraftPatch' },
} as const

export const taskReferenceFieldRules = {
  parentTask: {
    kind: 'task',
    field: 'parentTaskId',
    draftFieldName: 'parentTaskId',
    dictationSuffix: 'parent',
    dictationLabel: 'parent task',
    inline: true,
    errorPlacement: 'control',
    blockedMessage: 'Parent task cannot be this task or one of its subtasks.',
  },
} as const

// Reference drafts hold ids (KIND-3): a pick stores the picked id, typed text that was
// never picked stays unresolved, and the field shows the id's current label.

export type TaskParentReferenceModel = {
  value: string
  parentTaskId: string
  blockedParentTaskIds: Set<string>
  blocked: boolean
}

export function taskParentReferenceModel(task: TaskRecord, draft: Pick<TaskEditorDraft, 'parentTaskId'>, references: ObjectReferenceResolution): TaskParentReferenceModel {
  const blockedParentTaskIds = references.blockedParentIds('task', task.id)
  const parentTaskId = referenceDraftValueId(draft.parentTaskId, 'task')
  // The parent the task already has is not re-checked (STORE-4: an untouched reference stays valid).
  const parentUnchanged = Boolean(parentTaskId) && parentTaskId === (task.parentTaskId ?? '').trim()
  return {
    value: draft.parentTaskId,
    parentTaskId,
    blockedParentTaskIds,
    blocked: Boolean(parentTaskId) && !parentUnchanged && parentAssignmentBlocked(references.parentCheck('task', task.id, parentTaskId)),
  }
}

export function taskStatusPanelDraftPatch(statusValue: string, deps: {
  previousStatus: TaskEditorDraft['status']
  assignees: readonly string[]
  /** The draft's owning teams: a team-owned task never gets the current user as its assignee. */
  assigneeTeams?: readonly string[]
  currentUserId: string
}) {
  const nextStatus = statusValue === 'done' || statusValue === 'open' ? statusValue : 'new'
  const currentUserId = deps.previousStatus !== nextStatus ? deps.currentUserId : ''
  return taskStatusDraftPatch(nextStatus, undefined, { assignees: deps.assignees, assigneeTeams: deps.assigneeTeams ?? [] }, currentUserId)
}

type TaskRelatedSectionRule = {
  relatedKind: TaskRelatedKind
  label: string
  createLabel: string
  heading?: string
  className?: string
  compactHeader?: boolean
  showCount?: boolean
  filterPlaceholder?: string
}

const taskRelatedSectionStyles = {
  note: {
    createLabel: 'New note',
    filterPlaceholder: 'Search',
  },
  task: {
    createLabel: 'New subtask',
    showCount: false,
    compactHeader: true,
    filterPlaceholder: 'Search',
  },
  transcript: {
    createLabel: 'New transcript',
    filterPlaceholder: 'Search',
  },
  source: relatedSourceSectionStyle,
} satisfies Record<TaskRelatedKind, RelatedSectionStyle>

const taskRelatedSectionRules: readonly TaskRelatedSectionRule[] = relatedSectionRulesFromKind('task', taskRelatedSectionStyles)

export type TaskRelatedSectionModel = TaskRelatedSectionRule & {
  config: RelatedSectionConfig
  parentId: string
  records: TaskRelatedRecord[]
  taskRows?: ReadonlyArray<TaskListRow>
  rows?: ReadonlyArray<ReadModelListRow<ObjectKind>>
  total: number
  filterValue: string
  reorderTaskId: string | undefined
  reorderContext: TaskOrderContext | undefined
  hiddenPreviewContext: RelatedPreviewContext
}

function taskRelatedQueryRows(kind: TaskRelatedKind): RelatedSectionQuery['queryRows'] {
  switch (kind) {
    case 'task':
      return (readModel, input) => queryTaskReadModelRows(readModel, input as ObjectReadModelListQueryInput<'task'>)
    case 'note':
      return (readModel, input) => queryNoteReadModelRows(readModel, input as ObjectReadModelListQueryInput<'note'>)
    case 'transcript':
      return (readModel, input) => queryTranscriptReadModelRows(readModel, input as ObjectReadModelListQueryInput<'transcript'>)
    case 'source':
      return relatedSourceQueryRows
  }
}

function taskRelatedSectionQuery(kind: TaskRelatedKind, deps: {
  taskId: string
  filterRecord: Record<string, string>
  today: string
  currentUserId?: string
}): RelatedSectionQuery {
  const search = relatedSearchValue(deps.filterRecord, deps.taskId)
  const queryRows = taskRelatedQueryRows(kind)
  if (kind === 'source') return relatedSourceSectionQuery({ parentId: deps.taskId, filterRecord: deps.filterRecord, link: { taskId: deps.taskId } })
  if (kind === 'task') {
    return {
      relatedKind: kind,
      search,
      filters: relatedTaskListFilters(deps.filterRecord, deps.taskId),
      link: { parentTaskId: deps.taskId },
      limit: READ_MODEL_RELATED_LIST_LIMIT,
      today: deps.today,
      ...(deps.currentUserId ? { currentUserId: deps.currentUserId } : {}),
      reorderContext: { kind: 'parentTask', id: deps.taskId },
      queryRows,
    }
  }
  if (kind === 'note') {
    return {
      relatedKind: kind,
      search,
      filters: relatedNoteListFilters(deps.filterRecord, deps.taskId),
      link: { taskId: deps.taskId },
      limit: READ_MODEL_RELATED_LIST_LIMIT,
      reorderTaskId: deps.taskId,
      queryRows,
    }
  }
  return {
    relatedKind: kind,
    search,
    filters: { archive: 'withArchived' },
    link: { taskId: deps.taskId },
    limit: READ_MODEL_RELATED_LIST_LIMIT,
    today: deps.today,
    queryRows,
  }
}

export function taskRelatedSectionModels(deps: {
  task: TaskRecord
  readModel: ReadModelView | null | undefined
  filtersByKind: Record<TaskRelatedKind, Record<string, string>>
  configs: readonly RelatedSectionConfig[]
  compareNotesByTaskSequence: (left: NoteRecord, right: NoteRecord) => number
  compareTasksBySequence: (left: TaskRecord, right: TaskRecord) => number
  currentUserId?: string
}): TaskRelatedSectionModel[] {
  const today = localDateKey()
  const specs = taskRelatedSectionRules.map((rule) => ({
    rule,
    query: taskRelatedSectionQuery(rule.relatedKind, {
      taskId: deps.task.id,
      filterRecord: deps.filtersByKind[rule.relatedKind] ?? {},
      today,
      currentUserId: deps.currentUserId,
    }),
  }))
  return withRelatedSectionLists(deps.readModel, specs).map(({ spec, list }) => {
    const records = (spec.rule.relatedKind === 'task'
      ? (list.records as TaskRecord[]).slice().sort(deps.compareTasksBySequence)
      : spec.rule.relatedKind === 'note'
        ? (list.records as NoteRecord[]).slice().sort(deps.compareNotesByTaskSequence)
        : list.records) as TaskRelatedRecord[]
    return {
      ...spec.rule,
      config: relatedSectionConfigFor(deps.configs, spec.rule.relatedKind),
      parentId: deps.task.id,
      records,
      taskRows: spec.rule.relatedKind === 'task' ? relatedListRowsForRecords(records, list.rows) as TaskListRow[] : undefined,
      rows: relatedListRowsForRecords(records, list.rows),
      total: list.total,
      filterValue: spec.query.search,
      reorderTaskId: list.reorderTaskId,
      reorderContext: list.reorderContext,
      hiddenPreviewContext: { kind: 'task', id: deps.task.id },
    }
  })
}

export function taskRelatedCreateOptions(kind: Exclude<TaskRelatedKind, 'source'>, task: TaskRecord) {
  return taskRelatedCreateOptionRules[kind](task)
}

const taskRelatedCreateOptionRules = {
  note: (task: TaskRecord) => ({ taskId: task.id, projectId: task.projectId }),
  task: (task: TaskRecord) => ({ parentTaskId: task.id, projectId: task.projectId }),
  transcript: (task: TaskRecord) => ({ taskId: task.id, projectId: task.projectId, participants: task.assignees }),
} satisfies Record<Exclude<TaskRelatedKind, 'source'>, (task: TaskRecord) => Record<string, unknown>>

export function taskInNotesSection(sections: readonly ObjectPanelSectionDefinition[]): ObjectPanelSectionDefinition | undefined {
  return sections.find((section) => section.backlinks)
}

/** One row per note: the first stored line. A later line for the same note is dropped. */
export function taskNoteBacklinkRows(rows: readonly NoteBacklinkRow[]): NoteBacklinkRow[] {
  const seen = new Set<string>()
  const kept: NoteBacklinkRow[] = []
  for (const row of rows) {
    if (!row.noteId || seen.has(row.noteId)) continue
    seen.add(row.noteId)
    kept.push(row)
  }
  return kept
}
