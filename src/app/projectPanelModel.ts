import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import { parentAssignmentBlocked, type ObjectReferenceResolution } from '../domain/referenceResolution'
import { referenceDraftValueId } from '../domain/referenceDraft'
import type { ProjectNameAvailability } from '../domain/projectNameAvailability'
import type { NoteRecord, ObjectKind, ProjectRecord, SourceRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import { relatedSectionRulesFromKind, type RelatedSectionStyle } from './relatedSectionRulesFromKind'
import type { ReadModelView } from '../services/readModel/client/types'
import type { ProjectListRow, ReadModelListRow, TaskListRow } from '../services/readModel'
import type { TaskOrderContext } from './useObjectDragAndDrop'
import type { RelatedPreviewContext } from './types'
import { relatedNoteListFilters, relatedProjectListFilters, relatedSearchValue, relatedTaskListFilters } from './relatedListFilters'
import { relatedSectionConfigFor } from './relatedObjectSectionModels'
import { localDateKey } from './uiText'
import { hierarchicalProjectListRows } from './derivedProjectListState'
import type { ObjectListFiltersByKind } from '../domain/objectListConfig'
import { READ_MODEL_RELATED_LIST_LIMIT, type ObjectReadModelListQueryInput } from './readModelListRows'
import { withRelatedSectionLists, relatedListRowsForRecords, type RelatedSectionQuery } from './relatedSectionQuery'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { queryProjectReadModelRows } from './projectReadModelRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { queryTranscriptReadModelRows } from './transcriptReadModelRows'
import { relatedSourceQueryRows, relatedSourceSectionQuery, relatedSourceSectionStyle } from './relatedSourceSection'
import { nowDate } from '../domain/dateKeys'

export type ProjectRelatedKind = 'project' | 'task' | 'note' | 'transcript' | 'source'
type ProjectRelatedRecord = ProjectRecord | TaskRecord | NoteRecord | TranscriptRecord | SourceRecord

export type ProjectDraftModel = {
  key: string
  existingProject: ProjectRecord | undefined
  name: string
  description: string
  favorite: boolean
  owner: string
  parent: string
  generatedProjectId: string
  currentProjectId: string
  parentReferenceId: string
  blockedParentProjectIds: Set<string>
  parentIsSelf: boolean
  parentIsDescendant: boolean
  parentInvalid: boolean
  nameInvalid: boolean
  fieldErrors: Record<string, string>
}

export const projectPanelFieldRules = {
  name: { field: 'name' },
  description: { field: 'description' },
  favorite: { field: 'favorite' },
} as const

export const projectReferenceFieldRules = {
  owner: {
    kind: 'person',
    field: 'ownerId',
    draftFieldName: 'ownerId',
    dictationSuffix: 'owner',
    dictationLabel: 'project owner',
    openLabel: 'owner',
  },
  parent: {
    kind: 'project',
    field: 'parentProjectId',
    draftFieldName: 'parentProjectId',
    dictationSuffix: 'parent',
    dictationLabel: 'project parent',
    blockedMessage: 'Parent project cannot be this project or one of its child projects.',
  },
} as const

/** The draft of the project panel for `projectId` — the saved project's id, or the
 *  provisional id of an unsaved "New project" panel — which keys it (APP-2). */
export function projectDraftModel(
  projectId: string,
  name: string,
  deps: {
    existingProject: ProjectRecord | undefined
    /** Whole-vault parent ids, labels and cycle checks. */
    references: ObjectReferenceResolution
    /** Whole-vault duplicate-name check (src/app/projectNameReadModel.ts). */
    projectNameAvailability: ProjectNameAvailability
    draftField: <T>(key: string, field: string, fallback: T) => T
    projectParticipantIdsFor: (projectKey: string, record?: ProjectRecord) => string[]
  },
): ProjectDraftModel {
  const existingProject = deps.existingProject
  const key = (existingProject?.id ?? projectId)
  const draftName = deps.draftField(key, 'name', name)
  const description = deps.draftField(key, 'description', existingProject?.description ?? '')
  const favorite = deps.draftField(key, 'favorite', existingProject?.favorite ?? false) === true
  // Owner and parent drafts hold ids (KIND-3); unpicked text shows the field's unresolved error.
  const owner = deps.draftField(key, 'ownerId', existingProject?.ownerId ?? '')
  const parent = deps.draftField(key, 'parentProjectId', existingProject?.parentProjectId ?? '')
  const generatedProjectId = existingProject?.id ?? projectId
  const blockedParentProjectIds = generatedProjectId ? deps.references.blockedParentIds('project', generatedProjectId) : new Set<string>()
  const parentReferenceId = referenceDraftValueId(parent, 'project')
  // By id: another project with the same name is a valid parent (a name never identifies this one).
  const parentIsSelf = Boolean(parentReferenceId) && parentReferenceId === generatedProjectId
  const parentUnchanged = Boolean(parentReferenceId) && parentReferenceId === (existingProject?.parentProjectId ?? '')
  const parentIsDescendant = Boolean(parentReferenceId && generatedProjectId && !parentIsSelf && !parentUnchanged)
    && parentAssignmentBlocked(deps.references.parentCheck('project', generatedProjectId, parentReferenceId))
  const parentInvalid = parentIsSelf || parentIsDescendant
  const nameInvalid = Boolean(draftName.trim())
    && deps.projectNameAvailability(draftName, { selfId: existingProject?.id, selfName: name }) !== 'available'
  const fieldErrors = validateObjectFields(objectSchemas.project, {
    id: generatedProjectId,
    name: draftName.trim(),
    description,
    favorite,
    ownerId: referenceDraftValueId(owner, 'person'),
    members: deps.projectParticipantIdsFor(key, existingProject),
    parentProjectId: parentReferenceId,
    createdAt: existingProject?.createdAt ?? nowDate().toISOString(),
    updatedAt: existingProject?.updatedAt ?? nowDate().toISOString(),
  })
  return {
    key,
    existingProject,
    name: draftName,
    description,
    favorite,
    owner,
    parent,
    generatedProjectId,
    // An unsaved project has an id once it has a name (copy ID, its related sections, its chats).
    currentProjectId: existingProject?.id ?? (draftName.trim() ? generatedProjectId : ''),
    parentReferenceId,
    blockedParentProjectIds,
    parentIsSelf,
    parentIsDescendant,
    parentInvalid,
    nameInvalid,
    fieldErrors,
  }
}

export function projectNameDraftPatch(field: string, value: string | boolean) {
  if (field === projectPanelFieldRules.name.field) return { name: String(value) }
  if (field === projectPanelFieldRules.description.field) return { description: String(value) }
  if (field === projectPanelFieldRules.favorite.field) return { favorite: value === true }
  return undefined
}

export type ProjectRelatedSectionRule = {
  relatedKind: ProjectRelatedKind
  label: string
  heading: string
  createLabel: string
  collapsedLabel?: string
  compactHeader?: boolean
  showCount?: boolean
  showCountInHeading?: boolean
  filterPlaceholder?: string
}

/** How each related kind's section looks. Which sections there are, in which order and under
 *  which heading, comes from kinds/project.kind.toml (A6). */
const projectRelatedSectionStyles = {
  project: { createLabel: 'New project', collapsedLabel: 'Subproject', compactHeader: true, showCount: false, showCountInHeading: true },
  task: { createLabel: 'New task', collapsedLabel: 'Task', compactHeader: true, showCount: false },
  note: { createLabel: 'New note', collapsedLabel: 'Note', filterPlaceholder: 'Search' },
  transcript: { createLabel: 'New transcript', collapsedLabel: 'Transcript', filterPlaceholder: 'Search' },
  source: relatedSourceSectionStyle,
} satisfies Record<ProjectRelatedKind, RelatedSectionStyle>

export const projectRelatedSectionRules: readonly ProjectRelatedSectionRule[] = relatedSectionRulesFromKind('project', projectRelatedSectionStyles)

/** Shown heading: Subprojects (n) when the section asks for a count, otherwise the kind-file title. */
export function projectRelatedSectionHeading(rule: Pick<ProjectRelatedSectionRule, 'label' | 'showCountInHeading'>, total: number): string {
  return rule.showCountInHeading ? `${rule.label} (${total})` : rule.label
}

export type ProjectRelatedSectionModel = ProjectRelatedSectionRule & {
  config: RelatedSectionConfig
  parentId: string
  records: ProjectRelatedRecord[]
  projectRows?: ReadonlyArray<ProjectListRow>
  taskRows?: ReadonlyArray<TaskListRow>
  rows?: ReadonlyArray<ReadModelListRow<ObjectKind>>
  total: number
  filterValue: string
  /** Empty, searched-nothing, and the list has answered: the panel draws one create line (A6). */
  collapsible: boolean
  reorderContext: TaskOrderContext | undefined
  hiddenPreviewContext: RelatedPreviewContext | undefined
}

/**
 * Task, note and transcript lists for one project (A4). Include subprojects is on when this
 * project has children: the filter is those ids. A descendant read that has not answered
 * (or failed) uses the one id, never a guessed subtree.
 */
export function relatedProjectListScope(
  projectId: string,
  descendants: readonly string[] | undefined,
  includeSubprojects: boolean,
): { projectId: string } | { projectIds: string[] } {
  if (!includeSubprojects || !descendants || descendants.length === 0) return { projectId }
  const projectIds = [projectId, ...descendants.filter((id) => id !== '' && id !== projectId)]
  return projectIds.length > 1 ? { projectIds } : { projectId }
}

function projectRelatedQueryRows(kind: ProjectRelatedKind): RelatedSectionQuery['queryRows'] {
  switch (kind) {
    case 'project':
      return (readModel, input) => queryProjectReadModelRows(readModel, input as ObjectReadModelListQueryInput<'project'>)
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

function projectRelatedSectionQuery(kind: ProjectRelatedKind, deps: {
  projectId: string | undefined
  projectScope: { projectId: string } | { projectIds: string[] } | undefined
  filterRecord: Record<string, string>
  today: string
  currentUserId?: string
}): RelatedSectionQuery {
  const filterKey = deps.projectId ?? ''
  const search = relatedSearchValue(deps.filterRecord, filterKey)
  const projectId = deps.projectId
  const queryRows = projectRelatedQueryRows(kind)
  if (!projectId) {
    return { relatedKind: kind, search, filters: null, link: null, limit: READ_MODEL_RELATED_LIST_LIMIT, queryRows }
  }
  if (kind === 'source') return relatedSourceSectionQuery({ parentId: projectId, filterRecord: deps.filterRecord, link: { projectId } })
  if (kind === 'project') {
    return {
      relatedKind: kind,
      search,
      filters: relatedProjectListFilters(deps.filterRecord, filterKey),
      link: { parentProjectId: projectId },
      limit: READ_MODEL_RELATED_LIST_LIMIT,
      today: deps.today,
      queryRows,
    }
  }
  if (!deps.projectScope) {
    return { relatedKind: kind, search, filters: null, link: null, limit: READ_MODEL_RELATED_LIST_LIMIT, queryRows }
  }
  if (kind === 'task') {
    return {
      relatedKind: kind,
      search,
      filters: relatedTaskListFilters(deps.filterRecord, filterKey),
      link: deps.projectScope,
      limit: READ_MODEL_RELATED_LIST_LIMIT,
      today: deps.today,
      ...(deps.currentUserId ? { currentUserId: deps.currentUserId } : {}),
      reorderContext: { kind: 'project', id: projectId },
      queryRows,
    }
  }
  if (kind === 'note') {
    return {
      relatedKind: kind,
      search,
      filters: relatedNoteListFilters(deps.filterRecord, filterKey),
      link: deps.projectScope,
      limit: READ_MODEL_RELATED_LIST_LIMIT,
      queryRows,
    }
  }
  return {
    relatedKind: kind,
    search,
    filters: { archive: 'active' },
    link: deps.projectScope,
    limit: READ_MODEL_RELATED_LIST_LIMIT,
    today: deps.today,
    queryRows,
  }
}

export function projectRelatedSectionModels(deps: {
  /** The project's id: it keys the related sections' search and filter state (APP-2), never its name. */
  projectId: string | undefined
  readModel: ReadModelView | null | undefined
  filtersByKind: Record<ProjectRelatedKind, Record<string, string>>
  configs: readonly RelatedSectionConfig[]
  compareTasksBySequence: (left: TaskRecord, right: TaskRecord) => number
  currentUserId?: string
  /** Default on. Off keeps task, note and transcript lists to this project only. */
  includeSubprojects?: boolean
}): ProjectRelatedSectionModel[] {
  const today = localDateKey()
  const descendants = deps.projectId ? deps.readModel?.read('objectDescendantIds', { kind: 'project', id: deps.projectId }) : undefined
  const projectScope = deps.projectId
    ? relatedProjectListScope(deps.projectId, descendants, deps.includeSubprojects !== false)
    : undefined
  const specs = projectRelatedSectionRules.map((rule) => ({
    rule,
    query: projectRelatedSectionQuery(rule.relatedKind, {
      projectId: deps.projectId,
      projectScope,
      filterRecord: deps.filtersByKind[rule.relatedKind] ?? {},
      today,
      currentUserId: deps.currentUserId,
    }),
  }))
  return withRelatedSectionLists(deps.readModel, specs).map(({ spec, list }) => {
    const records = (spec.rule.relatedKind === 'task'
      ? (list.records as TaskRecord[]).slice().sort(deps.compareTasksBySequence)
      : list.records) as ProjectRelatedRecord[]
    return {
      ...spec.rule,
      label: spec.rule.showCountInHeading && list.settled ? projectRelatedSectionHeading(spec.rule, list.total) : spec.rule.label,
      config: relatedSectionConfigFor(deps.configs, spec.rule.relatedKind),
      parentId: deps.projectId ?? '',
      records,
      projectRows: spec.rule.relatedKind === 'project' ? relatedListRowsForRecords(records, list.rows) as ProjectListRow[] : undefined,
      taskRows: spec.rule.relatedKind === 'task' ? relatedListRowsForRecords(records, list.rows) as TaskListRow[] : undefined,
      rows: relatedListRowsForRecords(records, list.rows),
      total: list.total,
      filterValue: spec.query.search,
      collapsible: list.settled && list.total === 0 && spec.query.search.trim() === '',
      reorderContext: list.reorderContext,
      hiddenPreviewContext: deps.projectId ? { kind: 'project', id: deps.projectId } : undefined,
    }
  })
}

export function projectRelatedCreateOptions(kind: Exclude<ProjectRelatedKind, 'source'>, draft: Pick<ProjectDraftModel, 'currentProjectId' | 'existingProject'>) {
  return projectRelatedCreateOptionRules[kind](draft)
}

const projectRelatedCreateOptionRules = {
  project: (draft: Pick<ProjectDraftModel, 'currentProjectId'>) => ({ parentProjectId: draft.currentProjectId }),
  task: (draft: Pick<ProjectDraftModel, 'currentProjectId'>) => ({ projectId: draft.currentProjectId }),
  note: (draft: Pick<ProjectDraftModel, 'currentProjectId'>) => ({ projectId: draft.currentProjectId }),
  transcript: (draft: Pick<ProjectDraftModel, 'currentProjectId' | 'existingProject'>) => ({
    projectId: draft.currentProjectId,
    participants: draft.existingProject?.ownerId ? [draft.existingProject.ownerId] : [],
  }),
} satisfies Record<Exclude<ProjectRelatedKind, 'source'>, (draft: Pick<ProjectDraftModel, 'currentProjectId' | 'existingProject'>) => Record<string, unknown>>

/** A project list instance shows its own tree and archive filter. Other kinds add nothing. */
export function projectListInstanceDockOverrides(
  rows: { project?: readonly ProjectListRow[] },
  options: { kind: string; filters: unknown },
  draftField: (key: string, field: string, fallback: unknown) => unknown,
  objectListFiltersByKind: ObjectListFiltersByKind,
) {
  if (options.kind !== 'project' || !rows.project) return {}
  const filters = options.filters as ObjectListFiltersByKind['project']
  return {
    hierarchicalProjectListRows: hierarchicalProjectListRows(rows.project, draftField, {
      sort: filters.sort,
      direction: filters.direction,
    }),
    projectListFilters: filters,
    objectListFiltersByKind: { ...objectListFiltersByKind, project: filters },
  }
}
