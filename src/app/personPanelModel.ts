import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import type { CreateAnyKind, CreateOptions } from './kindHooks/kindCreators'
import type { NoteRecord, ObjectKind, PersonRecord, ProjectRecord, SourceRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { PersonSummary } from '../domain/kindTypes.generated'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import type { ReadModelView } from '../services/readModel/client/types'
import type { ReadModelListRow, TaskListRow } from '../services/readModel'
import { personNameFromParts, splitPersonName } from './appHelpers'
import type { RelatedPreviewContext } from './types'
import { patchRelatedSearch, relatedNoteListFilters, relatedProjectListFilters, relatedSearchValue, relatedTaskListFilters } from './relatedListFilters'
import { localDateKey } from './uiText'
import { READ_MODEL_MAIN_LIST_LIMIT, READ_MODEL_RELATED_LIST_LIMIT, type ObjectReadModelListQueryInput } from './readModelListRows'
import { withRelatedSectionLists, relatedListRowsForRecords, type RelatedSectionQuery } from './relatedSectionQuery'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { queryProjectReadModelRows } from './projectReadModelRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { queryTranscriptReadModelRows } from './transcriptReadModelRows'
import { relatedSourceQueryRows, relatedSourceSectionQuery, relatedSourceSectionStyle } from './relatedSourceSection'
import { relatedSectionRulesFromKind, type RelatedSectionStyle } from './relatedSectionRulesFromKind'
import { nowDate } from '../domain/dateKeys'

export type PersonRelatedKind = 'task' | 'note' | 'project' | 'transcript' | 'source'
type PersonRelatedRecord = TaskRecord | NoteRecord | ProjectRecord | TranscriptRecord | SourceRecord

export type PersonDraftModel = {
  key: string
  existingPerson: PersonRecord | undefined
  firstName: string
  lastName: string
  favorite: boolean
  displayName: string
  objectId: string
  fieldErrors: Record<string, string>
}

export type PersonDraftFields = {
  firstName: string
  lastName: string
  favorite: boolean
}

export function personDraftFields(input: {
  firstName?: string
  lastName?: string
  favorite?: boolean
}): PersonDraftFields {
  return {
    firstName: input.firstName ?? '',
    lastName: input.lastName ?? '',
    favorite: input.favorite ?? false,
  }
}

export function personDraftModel(
  personId: string,
  deps: {
    existingPerson: PersonRecord | undefined
    draftField: <T>(key: string, field: string, fallback: T) => T
  },
): PersonDraftModel {
  const key = personId
  const existingPerson = deps.existingPerson
  const firstName = deps.draftField(key, 'firstName', existingPerson?.firstName ?? '')
  const lastName = deps.draftField(key, 'lastName', existingPerson?.lastName ?? '')
  const favorite = deps.draftField(key, 'favorite', existingPerson?.favorite ?? false) === true
  const displayName = personNameFromParts(firstName, lastName)
  // Ids are minted on save (opaque); an unsaved person validates against a placeholder.
  const objectId = existingPerson?.id ?? ''
  const fieldErrors = validateObjectFields(objectSchemas.person, {
    id: objectId || unsavedPersonIdPlaceholder,
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    favorite,
    createdAt: existingPerson?.createdAt ?? nowDate().toISOString(),
    updatedAt: existingPerson?.updatedAt ?? nowDate().toISOString(),
  })
  return { key, existingPerson, firstName, lastName, favorite, displayName, objectId, fieldErrors }
}

/** Stands in for the id of a person that is not saved yet (validation and
 *  raw-text previews); never written. */
const unsavedPersonIdPlaceholder = 'person_new'

export function personRecordFromSummary(summary: PersonSummary): PersonRecord {
  return personRecordWithDefaults(summary.id, summary.firstName, summary.lastName, {
    favorite: summary.favorite,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    pinned: summary.pinned,
    archived: summary.archived,
  })
}

export function personRecordWithDefaults(
  id: string,
  firstName: string,
  lastName: string,
  options: {
    favorite?: boolean
    createdAt?: string
    updatedAt?: string
    pinned?: boolean
    archived?: boolean
  } = {},
): PersonRecord {
  const now = nowDate().toISOString()
  return {
    id,
    firstName,
    lastName,
    favorite: options.favorite ?? false,
    createdAt: options.createdAt ?? now,
    updatedAt: options.updatedAt ?? now,
    pinned: options.pinned ?? false,
    archived: options.archived ?? false,
  }
}

export function personPanelFallbackRecord(input: {
  personId: string
  persisted: boolean
  summary: PersonSummary | null
  name: string
}): PersonRecord | undefined {
  if (input.summary) return personRecordFromSummary(input.summary)
  if (!input.persisted) return undefined
  const split = splitPersonName(input.name)
  return personRecordWithDefaults(input.personId, split.firstName, split.lastName, {
    createdAt: '',
    updatedAt: '',
  })
}

export function personDraftFieldErrors(
  draft: PersonDraftModel,
  deps: {
    shouldShowObjectFieldError: (objectKey: string, fieldKey: string) => boolean
  },
): Record<string, string> {
  return {
    firstName: deps.shouldShowObjectFieldError(draft.key, 'firstName')
      ? (draft.fieldErrors.firstName ?? '')
      : '',
    lastName: deps.shouldShowObjectFieldError(draft.key, 'lastName') ? (draft.fieldErrors.lastName ?? '') : '',
    favorite: deps.shouldShowObjectFieldError(draft.key, 'favorite') ? (draft.fieldErrors.favorite ?? '') : '',
  }
}

type PersonRelatedSectionRule = {
  relatedKind: PersonRelatedKind
  label: string
  heading?: string
  createLabel: string
  className?: string
  compactHeader?: boolean
  showCount?: boolean
  filterPlaceholder?: string
}

const personRelatedSectionStyles = {
  task: { createLabel: 'New task', compactHeader: true, showCount: false },
  note: {
    createLabel: 'New note',
    filterPlaceholder: 'Search',
  },
  project: {
    createLabel: 'New project',
    filterPlaceholder: 'Search',
  },
  transcript: {
    createLabel: 'New transcript',
    filterPlaceholder: 'Search',
  },
  source: relatedSourceSectionStyle,
} satisfies Record<PersonRelatedKind, RelatedSectionStyle>

const personRelatedSectionRules: Record<PersonRelatedKind, PersonRelatedSectionRule> = Object.fromEntries(
  relatedSectionRulesFromKind('person', personRelatedSectionStyles).map((rule) => [rule.relatedKind, rule]),
) as Record<PersonRelatedKind, PersonRelatedSectionRule>

function isPersonRelatedKind(kind: ObjectKind): kind is PersonRelatedKind {
  return Object.prototype.hasOwnProperty.call(personRelatedSectionRules, kind)
}

export type PersonRelatedSectionModel = PersonRelatedSectionRule & {
  config: RelatedSectionConfig
  parentId: string
  records: PersonRelatedRecord[]
  taskRows?: ReadonlyArray<TaskListRow>
  rows?: ReadonlyArray<ReadModelListRow<ObjectKind>>
  total: number
  filterValue: string
  hiddenPreviewContext: RelatedPreviewContext | undefined
}

function personRelatedQueryRows(kind: PersonRelatedKind): RelatedSectionQuery['queryRows'] {
  switch (kind) {
    case 'task':
      return (readModel, input) => queryTaskReadModelRows(readModel, input as ObjectReadModelListQueryInput<'task'>)
    case 'note':
      return (readModel, input) => queryNoteReadModelRows(readModel, input as ObjectReadModelListQueryInput<'note'>)
    case 'project':
      return (readModel, input) => queryProjectReadModelRows(readModel, input as ObjectReadModelListQueryInput<'project'>)
    case 'transcript':
      return (readModel, input) => queryTranscriptReadModelRows(readModel, input as ObjectReadModelListQueryInput<'transcript'>)
    case 'source':
      return relatedSourceQueryRows
  }
}

/** Assignee (tasks), the person id (notes and projects) or the participant id (transcripts). */
function personRelatedLink(kind: PersonRelatedKind, personId: string): object {
  switch (kind) {
    case 'task': return { assigneeId: personId }
    case 'note': return { personId }
    case 'project': return { personId }
    case 'transcript': return { participantId: personId }
    case 'source': return { personId }
  }
}

function personRelatedSectionQuery(kind: PersonRelatedKind, deps: {
  personId: string | undefined
  filterKey: string
  filterRecord: Record<string, string>
  today: string
  currentUserId?: string
}): RelatedSectionQuery {
  const search = relatedSearchValue(deps.filterRecord, deps.filterKey)
  const personId = deps.personId
  const queryRows = personRelatedQueryRows(kind)
  if (kind === 'source') return relatedSourceSectionQuery({ parentId: deps.filterKey, filterRecord: deps.filterRecord, link: personId ? { personId } : null })
  if (!personId) {
    return { relatedKind: kind, search, filters: null, link: null, limit: READ_MODEL_RELATED_LIST_LIMIT, queryRows }
  }
  const filters = kind === 'task'
    ? relatedTaskListFilters(deps.filterRecord, deps.filterKey)
    : kind === 'note'
      ? relatedNoteListFilters(deps.filterRecord, deps.filterKey)
      : kind === 'project'
        ? relatedProjectListFilters(deps.filterRecord, deps.filterKey)
        : { archive: 'active' as const }
  return {
    relatedKind: kind,
    search,
    filters,
    link: personRelatedLink(kind, personId),
    limit: kind === 'project' ? READ_MODEL_MAIN_LIST_LIMIT : READ_MODEL_RELATED_LIST_LIMIT,
    ...(kind === 'note' ? {} : { today: deps.today }),
    ...(kind === 'task' && deps.currentUserId ? { currentUserId: deps.currentUserId } : {}),
    queryRows,
  }
}

export function personRelatedSectionModels(deps: {
  personId: string | undefined
  /** The person panel's key (its person id, or a new panel's draft key): never a name, so
   *  two same-name people never share a related search (KIND-3, APP-2). */
  filterKey: string
  readModel: ReadModelView | null | undefined
  filtersByKind: Record<PersonRelatedKind, Record<string, string>>
  configs: readonly RelatedSectionConfig[]
  currentUserId?: string
}): PersonRelatedSectionModel[] {
  const today = localDateKey()
  const specs = deps.configs.flatMap((config) => {
    if (!isPersonRelatedKind(config.relatedKind)) return []
    const rule = personRelatedSectionRules[config.relatedKind]
    const filterRecord = deps.filtersByKind[rule.relatedKind] ?? {}
    return [{
      rule,
      config,
      query: personRelatedSectionQuery(rule.relatedKind, {
        personId: deps.personId,
        filterKey: deps.filterKey,
        filterRecord,
        today,
        currentUserId: deps.currentUserId,
      }),
    }]
  })
  return withRelatedSectionLists(deps.readModel, specs).map(({ spec, list }) => {
    const records = list.records as PersonRelatedRecord[]
    return {
      ...spec.rule,
      config: spec.config,
      parentId: deps.personId ?? '',
      records,
      taskRows: spec.rule.relatedKind === 'task' ? relatedListRowsForRecords(records, list.rows) as TaskListRow[] : undefined,
      rows: relatedListRowsForRecords(records, list.rows),
      total: list.total,
      filterValue: spec.query.search,
      hiddenPreviewContext: deps.personId ? { kind: 'person', id: deps.personId } : undefined,
    }
  })
}

export function personRelatedFiltersByKind(deps: {
  getRelatedFilters: (parentKind: 'person', relatedKind: PersonRelatedKind) => Record<string, string>
}): Record<PersonRelatedKind, Record<string, string>> {
  return Object.fromEntries(
    Object.keys(personRelatedSectionRules).map((kind) => [
      kind,
      deps.getRelatedFilters('person', kind as PersonRelatedKind),
    ]),
  ) as Record<PersonRelatedKind, Record<string, string>>
}

export function personRelatedFilterPatch(filterKey: string, value: string) {
  return patchRelatedSearch(filterKey, value)
}

export type PersonRelatedCreateAction =
  | { [K in Exclude<PersonRelatedKind, 'project' | 'source'>]: { type: 'crud'; kind: K; options: CreateOptions<K> } }[Exclude<PersonRelatedKind, 'project' | 'source'>]
  | { type: 'projectDraft'; participantId: string }

const personRelatedCreateActionRules = {
  task: (person: PersonRecord) => ({ type: 'crud', kind: 'task', options: { assignees: [person.id] } }),
  note: (person: PersonRecord) => ({ type: 'crud', kind: 'note', options: { personId: person.id } }),
  project: (person: PersonRecord) => ({ type: 'projectDraft', participantId: person.id }),
  transcript: (person: PersonRecord) => ({ type: 'crud', kind: 'transcript', options: { participants: [person.id] } }),
} satisfies Record<Exclude<PersonRelatedKind, 'source'>, (person: PersonRecord) => PersonRelatedCreateAction>

export function personRelatedCreateAction(kind: Exclude<PersonRelatedKind, 'source'>, person: PersonRecord): PersonRelatedCreateAction {
  return personRelatedCreateActionRules[kind](person)
}

export function runPersonRelatedCreateAction(action: PersonRelatedCreateAction, deps: {
  createObject: CreateAnyKind
  /** Returns the new project panel's provisional id, which keys its draft (APP-2). */
  openNamedObjectDraft: (kind: 'project') => string
  patchDraft: (recordId: string, field: string, value: unknown) => void
}): unknown {
  if (action.type === 'projectDraft') {
    const projectId = deps.openNamedObjectDraft('project')
    // The new project's people draft holds the person's id (KIND-3).
    if (projectId) deps.patchDraft(projectId, 'members', [action.participantId])
    return undefined
  }
  return deps.createObject(action.kind, action.options)
}
