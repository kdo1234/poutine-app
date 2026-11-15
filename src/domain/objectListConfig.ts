import { pathBaseName } from './vaultPathIdentity'
import { filtersAreActive } from './objectFilterModel'
import type { SortDirection } from './objectSortModel'
import { objectKindDisplayName, objectKindRelatedSection, objectKinds } from './objectKindConfig'
import { objectSearchResultTitle } from './objectTitles'
import { formatLocalDate, type DateDisplayStyle } from './dateDisplay'
import { countLabel, countLabelWithZero } from './listCounts'
import { transcriptLengthDurationLabel } from './transcriptText'
import { type TaskListDueFilter, type TaskListFilters, type TaskListPriorityFilter, type TaskListStatusFilter } from './taskListFilters'
import { taskListSortFieldColumns } from './taskListRules'
import type { ArchiveListFilter } from './listFilterTypes'
import type { ObjectKind, TaskStatus } from './types'
import type { ObjectListFiltersByKind } from './kindTypes.generated'
export type { ObjectListFiltersByKind }
export type TranscriptListFilters = ObjectListFiltersByKind['transcript']
export type PaperListFilters = ObjectListFiltersByKind['paper']
export type PeopleListFilters = ObjectListFiltersByKind['person']
export type ProjectListFilters = ObjectListFiltersByKind['project']
export type NoteListFilters = ObjectListFiltersByKind['note']
export type SourceListFilters = ObjectListFiltersByKind['source']
export type RoutineListFilters = ObjectListFiltersByKind['routine']
export type ReportListFilters = ObjectListFiltersByKind['report']
export type CardListFilters = ObjectListFiltersByKind['card']
export type StudyListFilters = ObjectListFiltersByKind['study']
export type TeamListFilters = ObjectListFiltersByKind['team']
export type LearndayListFilters = ObjectListFiltersByKind['learnday']
export type LearnpackListFilters = ObjectListFiltersByKind['learnpack']
import { kindEmptyLabels, kindFilterDefaults, kindListConfigs, kindSections } from './kindData'
import type { ObjectListKindConfigs, ObjectListSection } from './kindTypes.generated'

export type { ArchiveListFilter } from './listFilterTypes'
export type { TaskListFilters } from './taskListFilters'
export type ProjectListSort = 'name' | 'updated' | 'activity'
export type GlobalSearchSort = 'relevance' | 'updated' | 'created'
export type GlobalSearchFilters = {
  kinds: SearchResultKind[]
  archive: ArchiveListFilter
  sort: GlobalSearchSort
  direction: SortDirection
}

const filterDefaults = kindFilterDefaults()

type KindListFacts = {
  readModelFilterFields: readonly string[]
  sortColumns: Readonly<Record<string, string>>
  bundled?: boolean
  directDraftSave?: boolean
}

const emptyKindListFacts: KindListFacts = { readModelFilterFields: [], sortColumns: {} }

/** Kinds with no `[list]` table are absent from the generated map. They still have facts: nothing to filter or sort. */
function kindListFacts(kind: ObjectKind): KindListFacts {
  const configs = kindListConfigs()
  if (!Object.hasOwn(configs, kind)) return emptyKindListFacts
  return configs[kind]
}

/** `[list] directDraftSave`: the panel saves through its kind's `save`, not a loaded-record draft. */
export function kindDirectDraftSave(kind: ObjectKind): boolean {
  return kindListFacts(kind).directDraftSave === true
}
export const defaultTranscriptListFilters: TranscriptListFilters = filterDefaults.transcript as TranscriptListFilters
export const defaultPaperListFilters: PaperListFilters = filterDefaults.paper as PaperListFilters
export const defaultPeopleListFilters: PeopleListFilters = filterDefaults.person as PeopleListFilters
export const defaultProjectListFilters: ProjectListFilters = filterDefaults.project as ProjectListFilters
export const defaultNoteListFilters: NoteListFilters = filterDefaults.note as NoteListFilters
export const defaultSourceListFilters: SourceListFilters = filterDefaults.source as SourceListFilters
export const defaultRoutineListFilters: RoutineListFilters = filterDefaults.routine as RoutineListFilters
export const defaultReportListFilters: ReportListFilters = filterDefaults.report as ReportListFilters
export const defaultCardListFilters: CardListFilters = filterDefaults.card as CardListFilters
export const defaultStudyListFilters: StudyListFilters = filterDefaults.study as StudyListFilters
export const defaultTeamListFilters: TeamListFilters = filterDefaults.team as TeamListFilters
export const defaultLearndayListFilters: LearndayListFilters = filterDefaults.learnday as LearndayListFilters
export const defaultLearnpackListFilters: LearnpackListFilters = filterDefaults.learnpack as LearnpackListFilters
export const defaultGlobalSearchFilters: GlobalSearchFilters = {
  kinds: ['chat', ...objectKinds],
  archive: 'active',
  // A text query is ranked by bm25 (SQ1 D10); a blank one lists by date.
  sort: 'relevance',
  direction: 'desc',
}

export type { ObjectListSection }
export type WorkspaceSearchSection = ObjectListSection | 'chats' | 'calendar' | 'search'

export type ObjectListSectionConfig = {
  section: ObjectListSection
  kind: ObjectKind
  searchKey: WorkspaceSearchSection
  label: string
  emptyLabel: string
  filteredEmptyLabel: string
}

export type ObjectListFilterScope = 'main' | 'related'

export type ObjectListScopedFilterConfig = {
  kind: ObjectKind
  scope: ObjectListFilterScope
}

export type RelatedObjectListSectionConfig = {
  heading: string
  filterLabel: string
}

export type SelectOption<Value extends string> = {
  value: Value
  label: string
}

export type ObjectListMetaIconKey = 'task' | 'project' | 'transcript' | 'note' | 'participant'
export type ObjectListTextMetaIconKey = 'task' | 'project' | 'calendar' | 'duration' | 'file' | 'link' | 'chat'
type ObjectListPersonMetaIconKey = 'user' | 'users'

export type ObjectListCountMetaConfig = {
  id: string
  singular: string
  icon: ObjectListMetaIconKey
}

export type ObjectListCountMetaEntry = {
  config: ObjectListCountMetaConfig
  count: number
}

export type ObjectListPersonReferenceMetaConfig = (
  | { id: string; idPrefix?: never }
  | { id?: never; idPrefix: string }
) & {
  icon: ObjectListPersonMetaIconKey
}

export type ObjectListOwnerPersonReferenceInput = {
  ownerId: string | undefined
  label: string
  currentUserId?: string
  hidden?: boolean
}

export type ObjectListOwnerPersonPreviewInput = Omit<ObjectListOwnerPersonReferenceInput, 'hidden'> & {
  context?: ObjectListRelatedPreviewContext
}

export type ObjectListPersonReferenceInput = {
  id: string
  label: string
}

export type ObjectListPersonLabelResolver = (id: string) => string

export type ObjectListReferenceLabelResolver = (id: string) => string

export type ObjectListPersonNameResolver = (ids: readonly string[], limit?: number) => string[]

export type ObjectListPersonReferenceResolver = (ids: readonly string[], limit?: number) => ObjectListPersonReferenceInput[]

export type ObjectListPersonReferenceMetaEntry = {
  config: ObjectListPersonReferenceMetaConfig
  refs: readonly ObjectListPersonReferenceInput[]
  totalCount?: number
}

export type ObjectListTextMetaConfig = {
  id: string
  icon: ObjectListTextMetaIconKey
  prefix?: string
  dateStyle?: DateDisplayStyle
}

export type ObjectListTextMetaEntry = {
  config: ObjectListTextMetaConfig
  label: string
}

export type ObjectListTextCountMetaConfig = {
  singular: string
  plural: string
}

export type ObjectListTextMetaLabelOptions = {
  hidden?: boolean
}

export type ObjectListTaskPreviewItemId = 'pinned' | 'status' | 'overdue' | 'dueDate' | 'updatedAt' | 'project' | 'urgent' | 'assignees' | 'tags'

export type ObjectListTaskPreviewMetaConfig = {
  id: string
  className?: string
  label?: string
  tone?: 'default' | 'urgent'
}

export type ObjectListRelatedPreviewContext = {
  kind: ObjectKind
  id: string
}

export type ObjectListBooleanPresenceFilterConfig = {
  key: string
  label: string
  ariaLabelSuffix: string
  relatedControl?: RelatedListFilterControl
}

export type RelatedListFilterControl =
  | 'archive'
  | 'status'
  | 'priority'
  | 'project'
  | 'assignee'
  | 'due'
  | 'sort'
  | 'direction'
  | 'noteProject'
  | 'noteTask'
  | 'notePerson'
  | 'noteTranscript'
  | 'noteUpdatedFrom'
  | 'noteUpdatedTo'
  | 'projectPerson'
  | 'projectHasOpenTasks'
  | 'projectHasUrgentOpenTasks'
  | 'projectHasOverdueTasks'
  | 'projectHasTranscripts'
  | 'projectHasNotes'
  | 'projectPinned'

export type RelatedNoteFilterField = 'projectId' | 'taskId' | 'personId' | 'transcriptId' | 'updatedFrom' | 'updatedTo'
export type RecordedObjectFilterKind = 'transcript' | 'paper'
export type SearchResultKind = ObjectKind | 'chat'

export type GlobalSearchKindOption = {
  kind: SearchResultKind
  label: string
}

export type RecordedObjectFilterConfig = {
  kind: RecordedObjectFilterKind
}

export type ObjectListMainFilterControlId =
  | 'task'
  | 'recorded'
  | 'person'
  | 'project'
  | 'note'
  | 'source'
  | 'archive'

export type ObjectListMainFilterControlConfig = {
  kind: ObjectKind
  control: ObjectListMainFilterControlId
  label: string
}

export type SearchResultMetaConfig = {
  dateStyle?: DateDisplayStyle
}

export const objectListMetaTextConfig = {
  itemSeparator: ' · ',
  nameSeparator: ', ',
} as const

export function joinObjectListMetaText(items: readonly (string | undefined | null | false)[]): string {
  return items.filter(Boolean).join(objectListMetaTextConfig.itemSeparator)
}

export function joinObjectListNameText(items: readonly string[]): string {
  return items.join(objectListMetaTextConfig.nameSeparator)
}

const workspaceSearchSections = ['chats', 'people', 'projects', 'tasks', 'calendar', 'notes', 'transcripts', 'papers', 'sources', 'routines', 'reports', 'cards', 'studies', 'teams', 'learndays', 'learnpacks', 'search'] as const satisfies readonly WorkspaceSearchSection[]

export const objectListSectionConfigs: readonly ObjectListSectionConfig[] = kindSections().map(({ kind, section, labelPlural, emptyLabel, filteredEmptyLabel }) => ({
  section, kind, searchKey: section, label: labelPlural, emptyLabel, filteredEmptyLabel,
}))

export const objectListSections = objectListSectionConfigs.map((config) => config.section)

export const relatedObjectListEmptyLabels: { [K in ObjectKind]: { emptyLabel: string; filteredEmptyLabel: string } } = kindEmptyLabels()

/** Every kind's related-list heading and filter label, from its display name (KIND-2: no kind list). */
export const relatedObjectListSectionConfigs = Object.fromEntries(objectKinds.map((kind) => {
  const { heading, filterLabel } = objectKindRelatedSection(kind)
  return [kind, { heading, filterLabel }]
})) as Record<ObjectKind, RelatedObjectListSectionConfig>

export function relatedObjectListSectionConfig(kind: ObjectKind): RelatedObjectListSectionConfig | undefined {
  return relatedObjectListSectionConfigs[kind]
}

export function relatedObjectListEmptyLabel(kind: ObjectKind, filtered: boolean): string {
  const labels = relatedObjectListEmptyLabels[kind]
  return filtered ? labels.filteredEmptyLabel : labels.emptyLabel
}

export const objectListFilterDefaults = filterDefaults as { [K in ObjectKind]: ObjectListFiltersByKind[K] }

export const objectListFilterKinds = objectKinds

export const objectListScopedFilterConfigs = [
  { kind: 'task', scope: 'main' },
] as const satisfies readonly ObjectListScopedFilterConfig[]

export function objectListUsesScopedFilters(kind: ObjectKind, scope: ObjectListFilterScope): boolean {
  return objectListScopedFilterConfigs.some((config) => config.kind === kind && config.scope === scope)
}

export function defaultObjectListFiltersByKind(): ObjectListFiltersByKind {
  return Object.fromEntries(
    objectListFilterKinds.map((kind) => [kind, defaultObjectListFilters(kind)]),
  ) as ObjectListFiltersByKind
}

export const objectListReadModelFilterFields = Object.fromEntries(objectKinds.map((kind) => [
  kind,
  kindListFacts(kind).readModelFilterFields,
])) as { [K in ObjectKind]: readonly (keyof ObjectListFiltersByKind[K])[] }

/** Task's columns stay the rule function; every other kind reads `[list] sortColumns`. */
const taskSortColumns = { task: taskListSortFieldColumns() }

export const objectListReadModelSortFields = Object.fromEntries(objectKinds.map((kind) => [
  kind,
  Object.prototype.hasOwnProperty.call(taskSortColumns, kind) ? taskSortColumns.task : kindListFacts(kind).sortColumns,
])) as { [K in ObjectKind]: Readonly<Record<string, string>> }

type ListSortOf<K extends ObjectKind> = ObjectListFiltersByKind[K] extends { sort: infer Sort extends string } ? Sort : never

/** A kind's list UI options, rendered from its descriptor's `[list]` (docs/creating-kinds.md; KIND-2). */
/** A create command of a kind's list (descriptor `[[list.createTemplates]]`): its template id and label. */
export type ObjectListCreateTemplate = { readonly id: 'blank' | 'daily-briefing'; readonly label: string }

type ObjectListKindConfig<K extends ObjectKind> = {
  /** Its objects are offered as list filter options (`list<Kind>Options`). */
  readonly filterOption?: true
  /** Its rows wrap to two lines (taller dock rows). */
  readonly multilineRows?: true
  /** Its main filter control (default `archive`). */
  readonly filterControl?: ObjectListMainFilterControlId
  /** How a global-search result's date meta is shown. */
  readonly searchDateStyle?: DateDisplayStyle
  /** Count meta items of its rows. */
  readonly countMeta?: readonly ObjectListCountMetaConfig[]
  /** "Has …" presence filters of its list. */
  readonly presenceFilters?: readonly ObjectListBooleanPresenceFilterConfig[]
  /** Its list sort dropdown. */
  readonly sortChoices?: readonly SelectOption<ListSortOf<K>>[]
  /** Labelled create commands under its list's toolbar, each a create template its orchestrator knows. */
  readonly createTemplates?: readonly ObjectListCreateTemplate[]
  /** Filter controls of its related list in another kind's panel. */
  readonly relatedFilterControls?: readonly RelatedListFilterControl[]
  /** Its related list's filters, over its list defaults (a related task list shows every mode: `list`). */
  readonly relatedFilterDefaults?: Readonly<Record<string, string>>
  /** As a parent: filter controls of a related list of another kind, instead of that kind's. */
  readonly relatedSectionControls?: Partial<Record<ObjectKind, readonly RelatedListFilterControl[]>>
}

const objectListKindConfigs = kindListConfigs()
type ObjectListKindConfigKind = keyof ObjectListKindConfigs
type KindsWithListConfig<P extends string> = { [K in ObjectListKindConfigKind]: ObjectListKindConfigs[K] extends { readonly [Q in P]: unknown } ? K : never }[ObjectListKindConfigKind]

/** Any kind's list config, read generically (its sort choices widened to string values). */
type AnyObjectListKindConfig = Omit<ObjectListKindConfig<ObjectKind>, 'sortChoices'> & { readonly sortChoices?: readonly SelectOption<string>[] }
const anyObjectListKindConfigs: ReadonlyMap<ObjectKind, AnyObjectListKindConfig> = new Map(Object.entries(objectListKindConfigs) as unknown as [ObjectKind, AnyObjectListKindConfig][])

/** The kinds whose list config sets `property`, with its value. */
function listConfigsWith<P extends keyof AnyObjectListKindConfig>(property: P): ReadonlyMap<ObjectKind, NonNullable<AnyObjectListKindConfig[P]>> {
  return new Map([...anyObjectListKindConfigs].flatMap(([kind, config]) => (config[property] === undefined ? [] : [[kind, config[property] as NonNullable<AnyObjectListKindConfig[P]>] as const])))
}

function listConfigFor(kind: ObjectKind): AnyObjectListKindConfig | undefined {
  return anyObjectListKindConfigs.get(kind)
}

/** A related list's default filters: the kind's list defaults with its `relatedFilterDefaults`. */
export function relatedObjectListFilterDefaults<K extends ObjectKind>(kind: K): ObjectListFiltersByKind[K] {
  return { ...defaultObjectListFilters(kind), ...listConfigFor(kind)?.relatedFilterDefaults }
}

/**
 * The other view inside one sidebar entry (K5): Routines carries "All runs" (the reports list) as a filter,
 * and the reports list carries the way back. Reports have no sidebar entry of their own.
 */
export function objectListSectionSwitch(section: string): { readonly target: ObjectListSection; readonly label: string } | null {
  if (section === 'routines') return { target: 'reports', label: 'All runs' }
  if (section === 'reports') return { target: 'routines', label: 'Routines' }
  return null
}

/** The labelled create commands under the kind's list toolbar (descriptor `[[list.createTemplates]]`). */
export function objectListCreateTemplates(kind: ObjectKind | undefined | null): readonly ObjectListCreateTemplate[] {
  return (kind && listConfigFor(kind)?.createTemplates) || []
}

/** Whether the kind's list rows wrap to two lines (descriptor `[list] multilineRows`). */
export function objectListRowsMultiline(kind: string | undefined): boolean {
  return Boolean(kind && listConfigFor(kind as ObjectKind)?.multilineRows)
}

export type ObjectListCountMetaKind = KindsWithListConfig<'countMeta'>

export const objectListCountMetaConfigs = Object.fromEntries(listConfigsWith('countMeta')) as { readonly [K in ObjectListCountMetaKind]: ObjectListKindConfigs[K]['countMeta'] }

export function objectListCountLabelsForKind(kind: Extract<ObjectKind, keyof typeof objectListCountMetaConfigs>, counts: Partial<Record<string, number>>): string[] {
  return objectListCountMetaConfigs[kind]
    .map((config) => countLabel(counts[config.id] ?? 0, config.singular))
    .filter(Boolean)
}

export function objectListCountMetaEntriesForKind(kind: Extract<ObjectKind, keyof typeof objectListCountMetaConfigs>, counts: Partial<Record<string, number>>): ObjectListCountMetaEntry[] {
  return objectListCountMetaConfigs[kind].map((config) => ({
    config,
    count: counts[config.id] ?? 0,
  }))
}

export function objectListPersonPreviewMetaEntries(counts: Partial<Record<string, number>>) {
  return {
    countEntries: objectListPersonCountMetaEntries(counts),
  }
}

export function objectListProjectCountLabels(counts: Partial<Record<string, number>>): string[] {
  return objectListCountLabelsForKind('project', counts)
}

export function objectListResolvedReferenceLabel(id: string | undefined, resolve: ObjectListReferenceLabelResolver): string {
  return id ? resolve(id) : ''
}

export interface ObjectListProjectPreviewMetaEntriesInput {
  parentProjectLabel?: string | undefined
  parentProjectId?: string | undefined
  counts: Partial<Record<string, number>>
  context?: ObjectListRelatedPreviewContext | undefined
}

export function objectListProjectPreviewMetaEntries(input: ObjectListProjectPreviewMetaEntriesInput | (Omit<ObjectListProjectPreviewMetaEntriesInput, 'parentProjectLabel'> & { resolveParentProjectLabel: ObjectListReferenceLabelResolver })) {
  const parentProjectLabel = 'resolveParentProjectLabel' in input ? objectListResolvedReferenceLabel(input.parentProjectId, input.resolveParentProjectLabel) : input.parentProjectLabel
  return {
    textEntries: [
      objectListParentProjectTextMetaEntry(parentProjectLabel, input.context, input.parentProjectId),
    ],
    countEntries: objectListProjectCountMetaEntries(input.counts),
  }
}

export function objectListPersonCountMetaEntries(counts: Partial<Record<string, number>>): ObjectListCountMetaEntry[] {
  return objectListCountMetaEntriesForKind('person', counts)
}

export function objectListProjectCountMetaEntries(counts: Partial<Record<string, number>>): ObjectListCountMetaEntry[] {
  return objectListCountMetaEntriesForKind('project', counts)
}

export function objectListPaperCountMetaEntries(counts: Partial<Record<string, number>>): ObjectListCountMetaEntry[] {
  return objectListCountMetaEntriesForKind('paper', counts)
}

export function objectListTaskOpenSubtaskCountMetaConfig(): ObjectListCountMetaConfig {
  const [config] = objectListCountMetaConfigs.task
  if (!config) throw new Error('The task kind declares no count meta')
  return config
}

export const objectListTaskPreviewMetaConfigs = {
  status: { id: 'status', className: 'preview-pill-status' },
  overdue: { id: 'overdue', label: 'Overdue', className: 'preview-pill-overdue' },
  dueDate: { id: 'dueDate', className: 'preview-pill-date' },
  updatedAt: { id: 'updatedAt', className: 'preview-pill-muted-date' },
  project: { id: 'project', className: 'preview-pill-reference' },
  urgent: { id: 'urgent', label: 'Urgent', className: 'preview-pill-urgent', tone: 'urgent' },
  assignee: { idPrefix: 'assignee' },
} as const satisfies Record<string, ObjectListTaskPreviewMetaConfig | { idPrefix: string }>

export function objectListTaskPreviewItemVisible(previewItemIds: readonly string[], id: ObjectListTaskPreviewItemId) {
  return previewItemIds.includes(id)
}

export function objectListTaskPreviewStatusClassName(status: TaskStatus) {
  return `${objectListTaskPreviewMetaConfigs.status.className} is-${status}`
}

export function objectListTaskPreviewDueDateClassName(isOverdue: boolean, isMissing = false) {
  return `${objectListTaskPreviewMetaConfigs.dueDate.className}${isOverdue ? ' is-overdue' : ''}${isMissing ? ' is-missing' : ''}`
}

export function objectListTaskPreviewAssigneeMetaId(personId: string) {
  return `${objectListTaskPreviewMetaConfigs.assignee.idPrefix}:${personId}`
}

export const objectListPersonReferenceMetaConfigs = {
  owner: { id: 'owner', icon: 'user' },
  person: { idPrefix: 'person', icon: 'user' },
  participant: { idPrefix: 'participant', icon: 'users' },
} as const satisfies Record<string, ObjectListPersonReferenceMetaConfig>

export function objectListPersonReferenceMetaId(personId: string, config: ObjectListPersonReferenceMetaConfig) {
  return config.id ?? `${config.idPrefix}:${personId}`
}

export function objectListNamedPersonReferences(refs: readonly { id: string; name: string }[]): ObjectListPersonReferenceInput[] {
  return refs.map((person) => ({ id: person.id, label: person.name }))
}

export function objectListPersonReferenceSummaryLabel(label: string, totalCount: number) {
  const remainingCount = Math.max(0, totalCount - 1)
  return remainingCount > 0 ? `${label} + ${remainingCount}` : label
}

export function objectListPersonReferenceMetaEntry(
  refs: readonly ObjectListPersonReferenceInput[],
  config: ObjectListPersonReferenceMetaConfig,
  options: { totalCount?: number } = {},
): ObjectListPersonReferenceMetaEntry {
  return options.totalCount === undefined ? { config, refs } : { config, refs, totalCount: options.totalCount }
}

export function objectListPersonMetaEntries(refs: readonly ObjectListPersonReferenceInput[], options: { totalCount?: number } = {}): ObjectListPersonReferenceMetaEntry {
  return objectListPersonReferenceMetaEntry(refs, objectListPersonReferenceMetaConfigs.person, options)
}

export function objectListPersonRolePreviewMetaEntries(refs: readonly { id: string; name: string }[], context: ObjectListRelatedPreviewContext | undefined): ObjectListPersonReferenceMetaEntry {
  const visibleRefs = personPreviewRecords(refs, context)
  return objectListPersonMetaEntries(objectListNamedPersonReferences(visibleRefs), { totalCount: visibleRefs.length })
}

export function objectListParticipantMetaEntries(refs: readonly ObjectListPersonReferenceInput[], options: { totalCount?: number } = {}): ObjectListPersonReferenceMetaEntry {
  return objectListPersonReferenceMetaEntry(refs, objectListPersonReferenceMetaConfigs.participant, options)
}

export function objectListParticipantPreviewMetaEntries(refs: readonly { id: string; name: string }[], context: ObjectListRelatedPreviewContext | undefined): ObjectListPersonReferenceMetaEntry {
  const visibleRefs = personPreviewRecords(refs, context)
  return objectListParticipantMetaEntries(objectListNamedPersonReferences(visibleRefs), { totalCount: visibleRefs.length })
}

export function objectListProjectMemberPreviewMetaEntries(members: readonly { id: string; name: string }[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined): ObjectListPersonReferenceMetaEntry {
  const visibleMembers = projectMemberPreviewRecords(members, context, ownerId)
  return objectListParticipantMetaEntries(objectListNamedPersonReferences(visibleMembers), { totalCount: visibleMembers.length })
}

export function objectListOwnerPersonReferenceLabel(input: ObjectListOwnerPersonReferenceInput) {
  if (!input.ownerId || input.hidden || input.ownerId === input.currentUserId) return ''
  return input.label
}

export function objectListOwnerPersonReferences(input: ObjectListOwnerPersonReferenceInput): ObjectListPersonReferenceInput[] {
  const label = objectListOwnerPersonReferenceLabel(input)
  return input.ownerId && label ? [{ id: input.ownerId, label }] : []
}

export function objectListOwnerPersonPreviewReferences(input: ObjectListOwnerPersonPreviewInput): ObjectListPersonReferenceInput[] {
  return objectListOwnerPersonReferences({
    ownerId: input.ownerId,
    label: input.label,
    currentUserId: input.currentUserId,
    hidden: !isVisiblePreviewReference(input.context, 'person', input.ownerId),
  })
}

export function objectListOwnerPersonPreviewMetaEntries(input: ObjectListOwnerPersonPreviewInput | (Omit<ObjectListOwnerPersonPreviewInput, 'label'> & { resolve: ObjectListPersonLabelResolver })): ObjectListPersonReferenceMetaEntry {
  const label = 'resolve' in input ? (input.ownerId ? input.resolve(input.ownerId) : '') : input.label
  return objectListPersonReferenceMetaEntry(objectListOwnerPersonPreviewReferences({ ownerId: input.ownerId, label, currentUserId: input.currentUserId, context: input.context }), objectListPersonReferenceMetaConfigs.owner)
}

export function isHiddenPreviewReference(context: ObjectListRelatedPreviewContext | undefined, kind: ObjectKind, id: string | undefined) {
  return Boolean(context && id && context.kind === kind && context.id === id)
}

export function isVisiblePreviewReference(context: ObjectListRelatedPreviewContext | undefined, kind: ObjectKind, id: string | undefined) {
  return !isHiddenPreviewReference(context, kind, id)
}

export function visiblePreviewIds(ids: readonly string[], context: ObjectListRelatedPreviewContext | undefined, kind: ObjectKind, options: { excludeId?: string } = {}) {
  return ids.filter((id) => id !== options.excludeId && isVisiblePreviewReference(context, kind, id))
}

export function visiblePreviewRecords<T extends { id: string }>(records: readonly T[], context: ObjectListRelatedPreviewContext | undefined, kind: ObjectKind, options: { excludeId?: string } = {}) {
  return records.filter((record) => record.id !== options.excludeId && isVisiblePreviewReference(context, kind, record.id))
}

export function personPreviewIds(personIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined) {
  return visiblePreviewIds(personIds, context, 'person')
}

export function objectListPersonRolePreviewIds(personIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined) {
  return personPreviewIds(personIds, context)
}

export function objectListPersonRolePreviewResolvedMetaEntries(personIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined, resolve: ObjectListPersonReferenceResolver): ObjectListPersonReferenceMetaEntry {
  const visibleIds = objectListPersonRolePreviewIds(personIds, context)
  const refs = resolve(visibleIds, visibleIds.length)
  return objectListPersonMetaEntries(refs.slice(0, 1), { totalCount: refs.length })
}

export function objectListParticipantPreviewIds(personIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined) {
  return personPreviewIds(personIds, context)
}

export function objectListParticipantPreviewLabels(personIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined, resolve: ObjectListPersonNameResolver): string[] {
  return resolve(objectListParticipantPreviewIds(personIds, context))
}

export function objectListParticipantPreviewResolvedMetaEntries(personIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined, resolve: ObjectListPersonReferenceResolver): ObjectListPersonReferenceMetaEntry {
  const visibleIds = objectListParticipantPreviewIds(personIds, context)
  const refs = resolve(visibleIds, visibleIds.length)
  return objectListParticipantMetaEntries(refs.slice(0, 1), { totalCount: refs.length })
}

export function personPreviewRecords<T extends { id: string }>(people: readonly T[], context: ObjectListRelatedPreviewContext | undefined): T[] {
  return visiblePreviewRecords(people, context, 'person')
}

export function personPreviewNames(people: readonly { id: string; name: string }[], context: ObjectListRelatedPreviewContext | undefined): string[] {
  return personPreviewRecords(people, context).map((person) => person.name)
}

export function objectListParticipantPreviewNames(people: readonly { id: string; name: string }[], context: ObjectListRelatedPreviewContext | undefined): string[] {
  return personPreviewNames(people, context)
}

export function projectMemberPreviewIds(memberIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined): string[] {
  return visiblePreviewIds(memberIds, context, 'person', { excludeId: ownerId })
}

export function objectListProjectMemberPreviewIds(memberIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined): string[] {
  return projectMemberPreviewIds(memberIds, context, ownerId)
}

export function objectListProjectMemberPreviewLabels(memberIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined, resolve: ObjectListPersonNameResolver): string[] {
  return resolve(objectListProjectMemberPreviewIds(memberIds, context, ownerId))
}

export function objectListProjectMemberPreviewResolvedMetaEntries(memberIds: readonly string[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined, resolve: ObjectListPersonReferenceResolver): ObjectListPersonReferenceMetaEntry {
  const visibleIds = objectListProjectMemberPreviewIds(memberIds, context, ownerId)
  const refs = resolve(visibleIds, visibleIds.length)
  return objectListParticipantMetaEntries(refs.slice(0, 1), { totalCount: refs.length })
}

export function projectMemberPreviewRecords<T extends { id: string }>(members: readonly T[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined): T[] {
  return visiblePreviewRecords(members, context, 'person', { excludeId: ownerId })
}

export function projectMemberPreviewNames(members: readonly { id: string; name: string }[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined): string[] {
  return projectMemberPreviewRecords(members, context, ownerId).map((member) => member.name)
}

export function objectListProjectMemberPreviewNames(members: readonly { id: string; name: string }[], context: ObjectListRelatedPreviewContext | undefined, ownerId: string | undefined): string[] {
  return projectMemberPreviewNames(members, context, ownerId)
}

/** @notObjectKind meta entry names: a row's project or task label, not kind dispatch */
export const objectListTextMetaConfigs = {
  parentProject: { id: 'parentProject', icon: 'project' },
  project: { id: 'project', icon: 'project' },
  task: { id: 'task', icon: 'task' },
  noteTask: { id: 'task', icon: 'task', prefix: 'Task: ' },
  date: { id: 'date', icon: 'calendar', dateStyle: 'compactWeekdayDate' },
  updated: { id: 'updated', icon: 'calendar' },
  chatUpdated: { id: 'updated', icon: 'calendar', dateStyle: 'dateTime' },
  duration: { id: 'duration', icon: 'duration' },
  documentSource: { id: 'mediaType', icon: 'file' },
  fileName: { id: 'fileName', icon: 'file' },
  uri: { id: 'uri', icon: 'link' },
  fromChat: { id: 'fromChat', icon: 'chat' },
  chatMessages: { id: 'messages', icon: 'chat' },
  chatPreview: { id: 'preview', icon: 'chat' },
} as const satisfies Record<string, ObjectListTextMetaConfig>

export const objectListTextCountMetaConfigs = {
  chatMessages: { singular: 'message', plural: 'messages' },
} as const satisfies Record<string, ObjectListTextCountMetaConfig>

export function objectListTextMetaLabel(config: ObjectListTextMetaConfig, label: string, options: ObjectListTextMetaLabelOptions = {}) {
  return options.hidden || !label ? '' : `${config.prefix ?? ''}${label}`
}

export function objectListTextMetaEntry(config: ObjectListTextMetaConfig, label: string, options: ObjectListTextMetaLabelOptions = {}): ObjectListTextMetaEntry {
  return { config, label: objectListTextMetaLabel(config, label, options) }
}

export function objectListRelatedTextMetaLabel(
  config: ObjectListTextMetaConfig,
  label: string | undefined,
  context: ObjectListRelatedPreviewContext | undefined,
  kind: ObjectKind,
  id: string | undefined,
) {
  return objectListTextMetaLabel(config, label ?? '', { hidden: !isVisiblePreviewReference(context, kind, id) })
}

export function objectListRelatedTextMetaEntry(
  config: ObjectListTextMetaConfig,
  label: string | undefined,
  context: ObjectListRelatedPreviewContext | undefined,
  kind: ObjectKind,
  id: string | undefined,
): ObjectListTextMetaEntry {
  return { config, label: objectListRelatedTextMetaLabel(config, label, context, kind, id) }
}

export function objectListParentProjectTextMetaLabel(label: string | undefined, context: ObjectListRelatedPreviewContext | undefined, projectId: string | undefined) {
  return objectListRelatedTextMetaLabel(objectListTextMetaConfigs.parentProject, label, context, 'project', projectId)
}

export function objectListParentProjectTextMetaEntry(label: string | undefined, context: ObjectListRelatedPreviewContext | undefined, projectId: string | undefined): ObjectListTextMetaEntry {
  return objectListRelatedTextMetaEntry(objectListTextMetaConfigs.parentProject, label, context, 'project', projectId)
}

export function objectListNoteTaskTextMetaEntry(label: string | undefined, context: ObjectListRelatedPreviewContext | undefined, taskId: string | undefined): ObjectListTextMetaEntry {
  return objectListRelatedTextMetaEntry(objectListTextMetaConfigs.noteTask, label, context, 'task', taskId)
}

export interface ObjectListNotePreviewTextMetaInput {
  taskLabel?: string | undefined
  taskId?: string | undefined
  updatedAt?: string | undefined
  context?: ObjectListRelatedPreviewContext | undefined
}

export function objectListNotePreviewTextMetaEntries(input: ObjectListNotePreviewTextMetaInput | (Omit<ObjectListNotePreviewTextMetaInput, 'taskLabel'> & { resolveTaskLabel: ObjectListReferenceLabelResolver })): ObjectListTextMetaEntry[] {
  const taskLabel = 'resolveTaskLabel' in input ? objectListResolvedReferenceLabel(input.taskId, input.resolveTaskLabel) : input.taskLabel
  return [
    objectListNoteTaskTextMetaEntry(taskLabel, input.context, input.taskId),
    objectListUpdatedDateTextMetaEntry(input.updatedAt),
  ]
}

export function objectListProjectTextMetaEntry(label: string | undefined): ObjectListTextMetaEntry {
  return objectListTextMetaEntry(objectListTextMetaConfigs.project, label ?? '')
}

export function objectListProjectRelatedTextMetaEntry(label: string | undefined, context: ObjectListRelatedPreviewContext | undefined, projectId: string | undefined): ObjectListTextMetaEntry {
  return objectListRelatedTextMetaEntry(objectListTextMetaConfigs.project, label, context, 'project', projectId)
}

export function objectListTaskRelatedTextMetaEntry(label: string | undefined, context: ObjectListRelatedPreviewContext | undefined, taskId: string | undefined): ObjectListTextMetaEntry {
  return objectListRelatedTextMetaEntry(objectListTextMetaConfigs.task, label, context, 'task', taskId)
}

export interface ObjectListPaperPreviewTextMetaInput {
  date?: string | undefined
  projectLabel?: string | undefined
  projectId?: string | undefined
  taskLabel?: string | undefined
  taskId?: string | undefined
  context?: ObjectListRelatedPreviewContext | undefined
}

export function objectListPaperPreviewTextMetaEntries(input: ObjectListPaperPreviewTextMetaInput): ObjectListTextMetaEntry[] {
  return [
    objectListDatePreviewTextMetaEntry(input.date),
    objectListProjectRelatedTextMetaEntry(input.projectLabel, input.context, input.projectId),
    objectListTaskRelatedTextMetaEntry(input.taskLabel, input.context, input.taskId),
  ]
}

export interface ObjectListPaperRecordPreviewMetaInput {
  date?: string | undefined
  counts: Partial<Record<string, number>>
}

export function objectListPaperRecordPreviewMetaEntries(input: ObjectListPaperRecordPreviewMetaInput) {
  return {
    textEntries: [
      objectListDatePreviewTextMetaEntry(input.date),
    ],
    countEntries: objectListPaperCountMetaEntries(input.counts),
  }
}

export function objectListDateTextMetaLabel(config: ObjectListTextMetaConfig, value: string | undefined, style: DateDisplayStyle = config.dateStyle ?? 'date') {
  return formatLocalDate(value, style)
}

export function objectListDateTextMetaEntry(config: ObjectListTextMetaConfig, value: string | undefined, style?: DateDisplayStyle): ObjectListTextMetaEntry {
  return { config, label: objectListDateTextMetaLabel(config, value, style) }
}

export function objectListDatePreviewTextMetaEntry(value: string | undefined): ObjectListTextMetaEntry {
  return objectListDateTextMetaEntry(objectListTextMetaConfigs.date, value)
}

export function objectListUpdatedDateTextMetaEntry(value: string | undefined): ObjectListTextMetaEntry {
  return objectListDateTextMetaEntry(objectListTextMetaConfigs.updated, value)
}

export function objectListChatUpdatedTextMetaEntry(value: string | undefined): ObjectListTextMetaEntry {
  return objectListDateTextMetaEntry(objectListTextMetaConfigs.chatUpdated, value)
}

export function objectListOptionalDateTextMetaLabel(config: ObjectListTextMetaConfig, value: string | undefined, include: boolean) {
  return include ? objectListDateTextMetaLabel(config, value) : ''
}

export function objectListOptionalDateTextMetaEntry(config: ObjectListTextMetaConfig, value: string | undefined, include: boolean): ObjectListTextMetaEntry {
  return { config, label: objectListOptionalDateTextMetaLabel(config, value, include) }
}

export function objectListOptionalDatePreviewTextMetaLabel(value: string | undefined, include: boolean) {
  return objectListOptionalDateTextMetaLabel(objectListTextMetaConfigs.date, value, include)
}

export function objectListOptionalDatePreviewTextMetaEntry(value: string | undefined, include: boolean): ObjectListTextMetaEntry {
  return objectListOptionalDateTextMetaEntry(objectListTextMetaConfigs.date, value, include)
}

/** The duration label from the transcript text's length (`bodyTextLength`; a list row's `bodyLength`): blank is ''. */
export function objectListTranscriptDurationLabel(transcriptLength: number) {
  return transcriptLength > 0 ? transcriptLengthDurationLabel(transcriptLength) : ''
}

export function objectListTranscriptDurationMetaEntry(config: ObjectListTextMetaConfig, transcriptLength: number): ObjectListTextMetaEntry {
  return { config, label: objectListTranscriptDurationLabel(transcriptLength) }
}

export function objectListTranscriptDurationTextMetaEntry(transcriptLength: number): ObjectListTextMetaEntry {
  return objectListTranscriptDurationMetaEntry(objectListTextMetaConfigs.duration, transcriptLength)
}

export interface ObjectListTranscriptPreviewTextMetaInput {
  date?: string | undefined
  createdAt?: string | undefined
  transcriptLength: number
  includeDate?: boolean
}

export function objectListTranscriptPreviewTextMetaEntries(input: ObjectListTranscriptPreviewTextMetaInput): ObjectListTextMetaEntry[] {
  return [
    objectListOptionalDatePreviewTextMetaEntry(input.date || input.createdAt, Boolean(input.includeDate)),
    objectListTranscriptDurationTextMetaEntry(input.transcriptLength),
  ]
}

export interface ObjectListTranscriptPreviewMetaInput {
  date: string | undefined
  createdAt: string | undefined
  participantNames: readonly string[]
  transcriptLength: number
  includeDate?: boolean
}

export function objectListTranscriptPreviewMetaLabels(input: ObjectListTranscriptPreviewMetaInput) {
  return [
    objectListOptionalDatePreviewTextMetaLabel(input.date || input.createdAt, Boolean(input.includeDate)),
    joinObjectListNameText(input.participantNames),
    objectListTranscriptDurationLabel(input.transcriptLength),
  ]
}

export function objectListTextCountLabel(count: number | undefined, config: ObjectListTextCountMetaConfig) {
  return count === undefined ? '' : countLabelWithZero(count, config.singular, config.plural)
}

export function objectListTextCountMetaEntry(config: ObjectListTextMetaConfig, count: number | undefined, countConfig: ObjectListTextCountMetaConfig): ObjectListTextMetaEntry {
  return { config, label: objectListTextCountLabel(count, countConfig) }
}

export function objectListDocumentSourceTextMetaEntry(mediaType: string | undefined): ObjectListTextMetaEntry {
  return objectListTextMetaEntry(objectListTextMetaConfigs.documentSource, mediaType ?? '')
}

export function objectListUriTextMetaEntry(uri: string | undefined): ObjectListTextMetaEntry {
  return objectListTextMetaEntry(objectListTextMetaConfigs.uri, uri ?? '')
}

export interface ObjectListDocumentPreviewMetaInput {
  mediaType: string | undefined
  originalFileName?: string | undefined
  canonicalUri?: string | undefined
  uri?: string | undefined
  /** "From chat ▸ <title>" for a source a chat made (D1); empty for any other. */
  fromChat?: string | undefined
}

export function objectListDocumentPreviewTextMetaEntries(input: ObjectListDocumentPreviewMetaInput): ObjectListTextMetaEntry[] {
  const fileName = pathBaseName(input.originalFileName ?? '')
  return [
    objectListDocumentSourceTextMetaEntry(input.mediaType),
    ...(fileName ? [objectListTextMetaEntry(objectListTextMetaConfigs.fileName, fileName)] : []),
    objectListUriTextMetaEntry(input.canonicalUri || input.uri),
    ...(input.fromChat ? [objectListTextMetaEntry(objectListTextMetaConfigs.fromChat, input.fromChat)] : []),
  ]
}

export function objectListChatMessageCountTextMetaEntry(count: number | undefined): ObjectListTextMetaEntry {
  return objectListTextCountMetaEntry(objectListTextMetaConfigs.chatMessages, count, objectListTextCountMetaConfigs.chatMessages)
}

export function objectListChatPreviewTextMetaEntry(preview: string | undefined): ObjectListTextMetaEntry {
  return objectListTextMetaEntry(objectListTextMetaConfigs.chatPreview, preview ?? '')
}

export interface ObjectListChatPreviewTextMetaInput {
  updatedAt?: string | undefined
  projectLabel?: string | undefined
  messageCount?: number | undefined
  preview?: string | undefined
}

export function objectListChatPreviewTextMetaEntries(input: ObjectListChatPreviewTextMetaInput): ObjectListTextMetaEntry[] {
  return [
    objectListChatUpdatedTextMetaEntry(input.updatedAt),
    objectListProjectTextMetaEntry(input.projectLabel),
    objectListChatMessageCountTextMetaEntry(input.messageCount),
    objectListChatPreviewTextMetaEntry(input.preview),
  ]
}

export function searchResultMetaLabel(meta: string, config: SearchResultMetaConfig | undefined) {
  return config?.dateStyle && /^\d{4}-\d{2}-\d{2}$/u.test(meta)
    ? formatLocalDate(meta, config.dateStyle)
    : meta
}

/** A search result's title, from the one title owner (`objectSearchResultTitle`: read-model title config). */
export function searchResultTitleLabelForKind(row: { kind: SearchResultKind; title: string; id: string }) {
  return objectSearchResultTitle(row)
}

export function searchResultMetaLabelForKind(row: { kind: SearchResultKind; meta: string }) {
  return searchResultMetaLabel(row.meta, searchResultMetaConfigs[row.kind])
}

export function searchResultMetaEntriesForKind(row: { kind: SearchResultKind; meta: string }) {
  return [
    objectListTextMetaEntry(objectListTextMetaConfigs.chatPreview, searchResultMetaLabelForKind(row)),
  ]
}

const objectListBooleanPresenceFilterConfigs: ReadonlyMap<ObjectKind, readonly ObjectListBooleanPresenceFilterConfig[]> = listConfigsWith('presenceFilters')

export function naturalObjectListText(items: string[]) {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(objectListMetaTextConfig.nameSeparator)}, and ${items.at(-1)}`
}

export function objectListBooleanPresenceFiltersForKind(kind: ObjectKind): readonly ObjectListBooleanPresenceFilterConfig[] {
  return objectListBooleanPresenceFilterConfigs.get(kind) ?? []
}

/** A related task list's controls per parent kind (the parents' `relatedSectionControls.task`), and its own. */
export const relatedTaskFilterControls = {
  byParent: new Map([...listConfigsWith('relatedSectionControls')].flatMap(([parent, controls]) => (controls.task ? [[parent, controls.task] as const] : []))) as ReadonlyMap<ObjectKind, readonly RelatedListFilterControl[]>,
  default: objectListKindConfigs.task.relatedFilterControls as readonly RelatedListFilterControl[],
}

export const relatedNoteFilterControls = objectListKindConfigs.note.relatedFilterControls

export const relatedNoteFilterFieldControls = {
  projectId: 'noteProject',
  taskId: 'noteTask',
  personId: 'notePerson',
  transcriptId: 'noteTranscript',
  updatedFrom: 'noteUpdatedFrom',
  updatedTo: 'noteUpdatedTo',
} as const satisfies Record<RelatedNoteFilterField, RelatedListFilterControl>

export function relatedNoteControlForField(field: RelatedNoteFilterField): RelatedListFilterControl {
  return relatedNoteFilterFieldControls[field]
}

export function relatedBooleanPresenceControlForField(kind: ObjectKind, field: string): RelatedListFilterControl | undefined {
  return objectListBooleanPresenceFiltersForKind(kind).find((config) => config.key === field)?.relatedControl
}

export const relatedProjectFilterControls = objectListKindConfigs.project.relatedFilterControls

/** A related list's filter controls: the parent kind's override for it, else the related kind's own. */
export const relatedFilterControlsByKind: ReadonlyMap<ObjectKind, (parentKind: ObjectKind) => readonly RelatedListFilterControl[]> = new Map(
  [...listConfigsWith('relatedFilterControls')].map(([kind, controls]) => [
    kind,
    (parentKind: ObjectKind) => listConfigFor(parentKind)?.relatedSectionControls?.[kind] ?? controls,
  ] as const),
)

/** A control's group label where the kind's display name isn't it. Keyed by control. */
const filterGroupLabels: { readonly [C in ObjectListMainFilterControlId]?: string } = { person: 'People' }

export const objectListMainFilterControlConfigs: readonly ObjectListMainFilterControlConfig[] = objectKinds.map((kind) => {
  const control = listConfigFor(kind)?.filterControl ?? 'archive'
  return { kind, control, label: filterGroupLabels[control] ?? objectKindDisplayName(kind) }
})

function objectListMainFilterControlConfig(kind: ObjectKind): ObjectListMainFilterControlConfig | undefined {
  return objectListMainFilterControlConfigs.find((config) => config.kind === kind)
}

export function objectListMainFilterControlId(kind: ObjectKind): ObjectListMainFilterControlId | undefined {
  return objectListMainFilterControlConfig(kind)?.control
}

export function objectListMainFilterLabel(kind: ObjectKind): string {
  return objectListMainFilterControlConfig(kind)?.label ?? kind
}

export function objectListMainFilterGroupLabel(kind: ObjectKind): string {
  return `${objectListMainFilterLabel(kind)} list filters`
}


export const recordedObjectFilterConfigs = objectListMainFilterControlConfigs
  .filter((config) => config.control === 'recorded') as readonly (ObjectListMainFilterControlConfig & RecordedObjectFilterConfig & { control: 'recorded' })[]

export const searchResultMetaConfigs: Partial<Record<SearchResultKind, SearchResultMetaConfig>> = Object.fromEntries(
  [...listConfigsWith('searchDateStyle')].map(([kind, dateStyle]) => [kind, { dateStyle }]),
)

export function relatedTaskControlsForParent(parentKind: ObjectKind): readonly RelatedListFilterControl[] {
  return relatedControlsFor(parentKind, 'task')
}

export function relatedControlsFor(parentKind: ObjectKind, relatedKind: ObjectKind): readonly RelatedListFilterControl[] {
  return relatedFilterControlsByKind.get(relatedKind)?.(parentKind) ?? []
}

export function relatedFilterControlEnabled(controls: readonly RelatedListFilterControl[], control: RelatedListFilterControl) {
  return controls.includes(control)
}

/** Kinds whose objects are list filter options (descriptor `[list] filterOption`). */
export const objectListReferenceOptionKinds = [...listConfigsWith('filterOption').keys()] as ObjectListReferenceOptionKind[]
export type ObjectListReferenceOptionKind = KindsWithListConfig<'filterOption'>

export type ObjectListReferenceOptionOutputKey = `list${Capitalize<ObjectListReferenceOptionKind>}Options`

export function objectListReferenceOptionOutputKey(kind: ObjectListReferenceOptionKind): ObjectListReferenceOptionOutputKey {
  return `list${kind.charAt(0).toUpperCase()}${kind.slice(1)}Options` as ObjectListReferenceOptionOutputKey
}

export type TaskReadModelFilterOptionSourceKey = 'projectIds' | 'assigneeIds'

export type TaskReadModelFilterOptionOutputKey = 'taskListProjectOptions' | 'taskListAssigneeOptions'

export const taskReadModelFilterOptionOutputConfigs = [
  { sourceKey: 'projectIds', outputKey: 'taskListProjectOptions' },
  { sourceKey: 'assigneeIds', outputKey: 'taskListAssigneeOptions' },
] as const satisfies readonly {
  sourceKey: TaskReadModelFilterOptionSourceKey
  outputKey: TaskReadModelFilterOptionOutputKey
}[]

export type ChatReadModelQueryMode = 'list' | 'reference'

type ChatReadModelArchiveFilter = 'active' | 'withArchived' | 'archived'

type ChatReadModelSortConfig = {
  field: 'updatedAt'
  direction: 'desc'
}

type ChatReadModelQueryConfig = {
  archive: ChatReadModelArchiveFilter
  sort?: readonly ChatReadModelSortConfig[]
  defaultLimit?: number
}

const chatReadModelQueryConfigs: Record<ChatReadModelQueryMode, ChatReadModelQueryConfig> = {
  list: {
    archive: 'active',
    sort: [{ field: 'updatedAt', direction: 'desc' }],
  },
  reference: {
    archive: 'withArchived',
    defaultLimit: 500,
  },
}

export function chatReadModelQueryFilters<TFilters extends Record<string, unknown> | undefined>(
  mode: ChatReadModelQueryMode,
  filters?: TFilters,
): { archive: ChatReadModelArchiveFilter } & Record<string, unknown> {
  return {
    archive: chatReadModelQueryConfigs[mode].archive,
    ...(filters ?? {}),
  }
}

export function chatReadModelListSort(): ChatReadModelSortConfig[] {
  return [...(chatReadModelQueryConfigs.list.sort ?? [])]
}

export function chatReadModelDefaultLimit(mode: ChatReadModelQueryMode): number | undefined {
  return chatReadModelQueryConfigs[mode].defaultLimit
}

export const bundledReadModelObjectListKinds = objectKinds.filter((kind) => kindListFacts(kind).bundled !== false)
export type BundledReadModelObjectListKind = typeof bundledReadModelObjectListKinds[number]

export function objectListReadModelSortField(kind: ObjectKind, sort: string) {
  const field = (objectListReadModelSortFields[kind] as Record<string, string>)[sort]
  if (!field) throw new Error(`Unsupported ${kind} read-model sort: ${sort}`)
  return field
}

export function defaultWorkspaceSearchState() {
  return Object.fromEntries(workspaceSearchSections.map((section) => [section, ''])) as Record<WorkspaceSearchSection, string>
}

export function objectListSectionConfig(section: string): ObjectListSectionConfig | undefined {
  return objectListSectionConfigs.find((config) => config.section === section)
}

export function objectListKindForSection(section: string): ObjectKind | undefined {
  return objectListSectionConfig(section)?.kind
}

export function objectListSectionIsKind(section: string, kind: ObjectKind): boolean {
  return objectListKindForSection(section) === kind
}

export function objectListSectionForKind(kind: ObjectKind): ObjectListSection | undefined {
  return objectListSectionConfigs.find((config) => config.kind === kind)?.section
}

export function objectListSearchKeyForKind(kind: ObjectKind): WorkspaceSearchSection | undefined {
  return objectListSectionConfigs.find((config) => config.kind === kind)?.searchKey
}

export function objectListSearchValueForKind(search: Record<string, string>, kind: ObjectKind): string {
  const searchKey = objectListSearchKeyForKind(kind)
  return searchKey ? search[searchKey] ?? '' : ''
}

export function objectListSearchValuesByKind(search: Record<string, string>): Record<ObjectKind, string> {
  return Object.fromEntries(
    objectKinds.map((kind) => [kind, objectListSearchValueForKind(search, kind)]),
  ) as Record<ObjectKind, string>
}

export function globalSearchKindOptions(): GlobalSearchKindOption[] {
  return [
    { kind: 'chat', label: sectionLabel('chats') },
    ...objectListSectionConfigs.map((config) => ({
      kind: config.kind,
      label: config.label,
    })),
  ]
}

function sectionLabel(section: WorkspaceSearchSection) {
  if (section === 'chats' || section === 'calendar' || section === 'search') return sectionLabelText(section, section)
  return objectListSectionConfig(section)?.label ?? sectionLabelText(section, section)
}

function sectionLabelText(section: WorkspaceSearchSection, label: string) {
  if (section === 'papers') return 'Papers'
  return label.charAt(0).toUpperCase() + label.slice(1)
}

export function objectListEmptyLabel(section: string, filtered: boolean): string | undefined {
  const config = objectListSectionConfig(section)
  if (!config) return undefined
  return filtered ? config.filteredEmptyLabel : config.emptyLabel
}

export function defaultObjectListFilters<K extends ObjectKind>(kind: K): ObjectListFiltersByKind[K] {
  return objectListFilterDefaults[kind]
}

export function objectListFiltersAreActive<K extends ObjectKind>(kind: K, filters: ObjectListFiltersByKind[K]) {
  return filtersAreActive(filters as Record<string, unknown>, objectListFilterDefaults[kind] as Record<string, unknown>)
}

export function objectListFiltersByKindAreActive(filtersByKind: ObjectListFiltersByKind, kind: ObjectKind) {
  return objectListFiltersAreActive(kind, filtersByKind[kind] as never)
}

export const archiveFilterOptions = [
  { value: 'active', label: 'Active' },
  { value: 'withArchived', label: 'Include archived' },
  { value: 'archived', label: 'Archived only' },
] as const satisfies readonly SelectOption<ArchiveListFilter>[]

export const sortDirectionOptions = [
  { value: 'desc', label: 'Descending' },
  { value: 'asc', label: 'Ascending' },
] as const satisfies readonly SelectOption<SortDirection>[]

export const taskStatusFilterOptions = [
  { value: 'all', label: 'All' },
  { value: 'notDone', label: 'Not Done' },
  { value: 'new', label: 'New' },
  { value: 'open', label: 'Open' },
  { value: 'done', label: 'Done' },
  { value: 'skipped', label: 'Skipped' },
] as const satisfies readonly SelectOption<TaskListStatusFilter>[]

export const taskModeFilterOptions = [
  { value: 'list', label: 'List' },
  { value: 'today', label: 'Today' },
  { value: 'next', label: 'Next' },
  { value: 'waiting', label: 'Waiting' },
  { value: 'project', label: 'Project' },
  { value: 'board', label: 'Board' },
  { value: 'calendar', label: 'Calendar' },
] as const satisfies readonly SelectOption<TaskListFilters['mode']>[]

/** Task view modes a device can show (`PlatformUiPolicy.taskListModes`). */
export function taskModeFilterOptionsFor(modes: { board: boolean; calendar: boolean }) {
  return taskModeFilterOptions.filter((option) => (option.value !== 'board' || modes.board) && (option.value !== 'calendar' || modes.calendar))
}

export const taskDueFilterOptions = [
  { value: 'all', label: 'Any' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'today', label: 'Today' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'none', label: 'No due' },
] as const satisfies readonly SelectOption<TaskListDueFilter>[]

export const taskPriorityFilterOptions = [
  { value: 'all', label: 'Any' },
  { value: 'urgent', label: 'Urgent' },
] as const satisfies readonly SelectOption<TaskListPriorityFilter>[]

export const taskSortOptions = objectListKindConfigs.task.sortChoices

export const recordedListSortOptions = objectListKindConfigs.transcript.sortChoices

export const peopleSortOptions = objectListKindConfigs.person.sortChoices

export const projectSortOptions = objectListKindConfigs.project.sortChoices

export const noteSortOptions = objectListKindConfigs.note.sortChoices

export const searchSortOptions = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'updated', label: 'Updated' },
  { value: 'created', label: 'Created' },
] as const satisfies readonly SelectOption<GlobalSearchSort>[]

const sortChoicesByKind = listConfigsWith('sortChoices')

/** The sort choices a kind's list offers; empty for a kind with no sortable field. */
export function objectListSortChoicesForKind(kind: ObjectKind): readonly SelectOption<string>[] {
  return sortChoicesByKind.get(kind) ?? []
}

export const objectListSortOptionsByKind = Object.fromEntries(sortChoicesByKind) as unknown as {
  [K in Exclude<ObjectKind, 'learnday' | 'learnpack'>]: readonly SelectOption<ObjectListFiltersByKind[K] extends { sort: infer Sort extends string } ? Sort : never>[]
}

export function objectListSortOptionsForKind<K extends Exclude<ObjectKind, 'learnday' | 'learnpack'>>(kind: K) {
  return objectListSortOptionsByKind[kind]
}

export const pinnedFilterOptions = [
  { value: 'all', label: 'Any' },
  { value: 'yes', label: 'Pinned' },
  { value: 'no', label: 'Not pinned' },
] as const satisfies readonly SelectOption<'all' | 'yes' | 'no'>[]

export const booleanPresenceFilterOptions = [
  { value: 'all', label: 'Any' },
  { value: 'yes', label: 'Yes' },
] as const satisfies readonly SelectOption<'all' | 'yes'>[]
