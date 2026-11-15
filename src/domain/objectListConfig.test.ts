import { objectKindDisplayName } from './objectKindConfig'
import type { ObjectKind } from './types'
import { kindFacts, kindListConfigs } from './kindData'
import { taskListSortFieldColumns } from './taskListRules'
import { describe, expect, it } from 'vitest'
import { formatLocalDate } from './dateDisplay'
import {
  archiveFilterOptions,
  bundledReadModelObjectListKinds,
  chatReadModelDefaultLimit,
  chatReadModelListSort,
  chatReadModelQueryFilters,
  defaultObjectListFilters,
  defaultObjectListFiltersByKind,
  defaultWorkspaceSearchState,
  globalSearchKindOptions,
  isHiddenPreviewReference,
  isVisiblePreviewReference,
  noteSortOptions,
  objectListEmptyLabel,
  objectListCountLabelsForKind,
  objectListCountMetaEntriesForKind,
  objectListCountMetaConfigs,
  objectListPaperCountMetaEntries,
  objectListPersonCountMetaEntries,
  objectListPersonPreviewMetaEntries,
  objectListPaperRecordPreviewMetaEntries,
  objectListProjectCountLabels,
  objectListProjectCountMetaEntries,
  objectListProjectPreviewMetaEntries,
  objectListResolvedReferenceLabel,
  objectListTaskOpenSubtaskCountMetaConfig,
  objectListTaskPreviewAssigneeMetaId,
  objectListTaskPreviewDueDateClassName,
  objectListTaskPreviewItemVisible,
  objectListTaskPreviewMetaConfigs,
  objectListTaskPreviewStatusClassName,
  objectListDateTextMetaEntry,
  objectListDateTextMetaLabel,
  objectListDatePreviewTextMetaEntry,
  objectListDocumentPreviewTextMetaEntries,
  objectListDocumentSourceTextMetaEntry,
  objectListChatMessageCountTextMetaEntry,
  objectListChatPreviewTextMetaEntry,
  objectListChatPreviewTextMetaEntries,
  objectListChatUpdatedTextMetaEntry,
  objectListNotePreviewTextMetaEntries,
  objectListNoteTaskTextMetaEntry,
  objectListOptionalDatePreviewTextMetaEntry,
  objectListOptionalDatePreviewTextMetaLabel,
  objectListOptionalDateTextMetaLabel,
  objectListOptionalDateTextMetaEntry,
  objectListPaperPreviewTextMetaEntries,
  objectListParentProjectTextMetaEntry,
  objectListParentProjectTextMetaLabel,
  objectListProjectRelatedTextMetaEntry,
  objectListProjectTextMetaEntry,
  objectListBooleanPresenceFiltersForKind,
  objectListFilterDefaults,
  objectListFilterKinds,
  objectListFiltersAreActive,
  objectListKindForSection,
  objectListMetaTextConfig,
  objectListMainFilterControlConfigs,
  objectListMainFilterGroupLabel,
  objectListMainFilterControlId,
  objectListMainFilterLabel,
  naturalObjectListText,
  objectListNamedPersonReferences,
  objectListOwnerPersonReferenceLabel,
  objectListOwnerPersonPreviewReferences,
  objectListOwnerPersonPreviewMetaEntries,
  objectListOwnerPersonReferences,
  objectListParticipantMetaEntries,
  objectListParticipantPreviewIds,
  objectListParticipantPreviewLabels,
  objectListParticipantPreviewMetaEntries,
  objectListParticipantPreviewNames,
  objectListParticipantPreviewResolvedMetaEntries,
  objectListPersonMetaEntries,
  objectListPersonRolePreviewIds,
  objectListPersonRolePreviewMetaEntries,
  objectListPersonRolePreviewResolvedMetaEntries,
  objectListProjectMemberPreviewIds,
  objectListProjectMemberPreviewLabels,
  objectListProjectMemberPreviewMetaEntries,
  objectListProjectMemberPreviewNames,
  objectListProjectMemberPreviewResolvedMetaEntries,
  objectListReadModelFilterFields,
  objectListPersonReferenceMetaEntry,
  objectListReadModelSortField,
  objectListReadModelSortFields,
  objectListRelatedTextMetaLabel,
  objectListRelatedTextMetaEntry,
  objectListPersonReferenceMetaConfigs,
  objectListPersonReferenceMetaId,
  objectListPersonReferenceSummaryLabel,
  objectListReferenceOptionKinds,
  objectListReferenceOptionOutputKey,
  objectListSearchKeyForKind,
  objectListSearchValueForKind,
  objectListSearchValuesByKind,
  objectListSectionConfigs,
  objectListSectionForKind,
  objectListSectionIsKind,
  objectListSections,
  objectListScopedFilterConfigs,
  objectListSortOptionsByKind,
  objectListSortOptionsForKind,
  objectListTextCountMetaConfigs,
  objectListTextCountMetaEntry,
  objectListTextCountLabel,
  objectListTextMetaEntry,
  objectListTextMetaConfigs,
  objectListTextMetaLabel,
  objectListTaskRelatedTextMetaEntry,
  objectListTranscriptDurationLabel,
  objectListTranscriptDurationMetaEntry,
  objectListTranscriptDurationTextMetaEntry,
  objectListTranscriptPreviewMetaLabels,
  objectListTranscriptPreviewTextMetaEntries,
  objectListUpdatedDateTextMetaEntry,
  objectListUriTextMetaEntry,
  objectListUsesScopedFilters,
  joinObjectListMetaText,
  joinObjectListNameText,
  peopleSortOptions,
  personPreviewIds,
  personPreviewNames,
  personPreviewRecords,
  pinnedFilterOptions,
  projectSortOptions,
  projectMemberPreviewIds,
  projectMemberPreviewNames,
  projectMemberPreviewRecords,
  recordedObjectFilterConfigs,
  recordedListSortOptions,
  relatedObjectListEmptyLabel,
  relatedObjectListEmptyLabels,
  relatedObjectListSectionConfig,
  relatedObjectListSectionConfigs,
  relatedBooleanPresenceControlForField,
  relatedFilterControlEnabled,
  relatedNoteControlForField,
  relatedNoteFilterFieldControls,
  relatedControlsFor,
  relatedFilterControlsByKind,
  relatedNoteFilterControls,
  relatedProjectFilterControls,
  relatedTaskControlsForParent,
  relatedTaskFilterControls,
  searchSortOptions,
  searchResultMetaConfigs,
  searchResultMetaLabel,
  searchResultMetaLabelForKind,
  searchResultTitleLabelForKind,
  sortDirectionOptions,
  taskReadModelFilterOptionOutputConfigs,
  taskDueFilterOptions,
  taskModeFilterOptions,
  taskPriorityFilterOptions,
  taskSortOptions,
  visiblePreviewIds,
  visiblePreviewRecords,
  taskStatusFilterOptions,
  booleanPresenceFilterOptions,
} from './objectListConfig'
import { objectKinds } from './objectKindConfig'
import {
  defaultSourceListFilters,
  defaultRoutineListFilters,
  defaultReportListFilters,
  defaultCardListFilters,
  defaultNoteListFilters,
  defaultPaperListFilters,
  defaultPeopleListFilters,
  defaultProjectListFilters,
  defaultTranscriptListFilters,
} from './objectListConfig'
import { defaultTaskListFilters } from './taskListFilters'
import { bodyTextLength } from './references'

describe('objectListConfig', () => {
  it('declares one default filter config for every object kind', () => {
    expect(Object.keys(objectListFilterDefaults)).toEqual(objectKinds)
    expect(objectListFilterKinds).toEqual(objectKinds)
    expect(defaultObjectListFilters('task')).toBe(defaultTaskListFilters)
    expect(defaultObjectListFilters('note')).toBe(defaultNoteListFilters)
    expect(defaultObjectListFilters('transcript')).toBe(defaultTranscriptListFilters)
    expect(defaultObjectListFilters('paper')).toBe(defaultPaperListFilters)
    expect(defaultObjectListFilters('source')).toBe(defaultSourceListFilters)
    expect(defaultObjectListFilters('person')).toBe(defaultPeopleListFilters)
    expect(defaultObjectListFilters('project')).toBe(defaultProjectListFilters)
    expect(defaultObjectListFilters('routine')).toBe(defaultRoutineListFilters)
    expect(defaultObjectListFilters('report')).toBe(defaultReportListFilters)
    expect(defaultObjectListFilters('card')).toBe(defaultCardListFilters)
    expect(Object.keys(defaultObjectListFiltersByKind()).sort()).toEqual([...objectKinds].sort())
    for (const kind of objectKinds) {
      expect(defaultObjectListFilters(kind)).toBe(objectListFilterDefaults[kind])
      expect(defaultObjectListFiltersByKind()[kind]).toEqual(objectListFilterDefaults[kind])
    }
  })

  it('declares search result title and meta display exceptions', () => {
    expect(searchResultMetaConfigs).toEqual({
      transcript: { dateStyle: 'compactWeekdayDate' },
      paper: { dateStyle: 'compactWeekdayDate' },
    })
    expect(searchResultMetaLabel('2026-06-05', searchResultMetaConfigs.transcript)).toBe(formatLocalDate('2026-06-05', 'compactWeekdayDate'))
    expect(searchResultMetaLabel('Body match', searchResultMetaConfigs.transcript)).toBe('Body match')
    expect(searchResultMetaLabel('2026-06-05', undefined)).toBe('2026-06-05')
    expect(searchResultMetaLabelForKind({ kind: 'paper', meta: '2026-06-05' })).toBe(formatLocalDate('2026-06-05', 'compactWeekdayDate'))
    expect(searchResultMetaLabelForKind({ kind: 'task', meta: 'Open' })).toBe('Open')
    expect(searchResultTitleLabelForKind({ kind: 'transcript', id: 'transcript_1', title: 'transcript_1' })).toBe('Untitled')
    expect(searchResultTitleLabelForKind({ kind: 'transcript', id: 'transcript_1', title: '' })).toBe('Untitled')
    expect(searchResultTitleLabelForKind({ kind: 'transcript', id: 'transcript_1', title: 'Planning' })).toBe('Planning')
    expect(searchResultTitleLabelForKind({ kind: 'task', id: 'task_1', title: '' })).toBe('task_1')
    expect(searchResultTitleLabelForKind({ kind: 'note', id: 'note_1', title: '' })).toBe('New Note')
  })

  it('owns global search kind options for filter controls', () => {
    expect(globalSearchKindOptions()).toEqual(expect.arrayContaining([
      { kind: 'chat', label: 'Chats' },
      { kind: 'person', label: 'People' },
      { kind: 'project', label: 'Projects' },
      { kind: 'task', label: 'Tasks' },
      { kind: 'note', label: 'Notes' },
      { kind: 'transcript', label: 'Transcripts' },
      { kind: 'paper', label: 'Papers' },
      { kind: 'source', label: 'Sources' },
      { kind: 'routine', label: 'Routines' },
      { kind: 'report', label: 'Reports' },
      { kind: 'card', label: 'Cards' },
      { kind: 'study', label: 'Studies' },
      { kind: 'team', label: 'Teams' },
      { kind: 'learnday', label: 'Learn days' },
      { kind: 'learnpack', label: 'Learnpacks' },
    ]))
  })

  it('maps object list sections to object kinds and empty labels', () => {
    expect(objectListSections).toEqual(expect.arrayContaining(['people', 'projects', 'tasks', 'notes', 'transcripts', 'papers', 'sources', 'routines', 'reports', 'cards', 'studies', 'teams', 'learndays', 'learnpacks']))
    expect([...objectListSectionConfigs.map((config) => config.kind)].sort()).toEqual([...objectKinds].sort())
    expect(objectListKindForSection('papers')).toBe('paper')
    expect(objectListSectionIsKind('papers', 'paper')).toBe(true)
    expect(objectListSectionIsKind('tasks', 'task')).toBe(true)
    expect(objectListSectionIsKind('calendar', 'task')).toBe(false)
    expect(objectListSectionForKind('paper')).toBe('papers')
    expect(objectListSectionForKind('task')).toBe('tasks')
    expect(objectListSearchKeyForKind('paper')).toBe('papers')
    expect(objectListSearchKeyForKind('task')).toBe('tasks')
    expect(objectListKindForSection('calendar')).toBeUndefined()
    expect(objectListEmptyLabel('papers', false)).toBe('No papers')
    expect(objectListEmptyLabel('papers', true)).toBe('No papers match')
  })

  it('owns related object list empty labels', () => {
    expect(Object.keys(relatedObjectListEmptyLabels).sort()).toEqual([...objectKinds].sort())
    expect(relatedObjectListEmptyLabel('task', false)).toBe('No tasks')
    expect(relatedObjectListEmptyLabel('task', true)).toBe('No tasks match')
    expect(relatedObjectListEmptyLabel('paper', false)).toBe('No papers')
    expect(relatedObjectListEmptyLabel('paper', true)).toBe('No papers match')
  })

  it('owns rendered related object list heading and filter labels', () => {
    expect(relatedObjectListSectionConfigs).toMatchObject({
      task: { heading: 'Tasks', filterLabel: 'Filter tasks' },
      note: { heading: 'Notes', filterLabel: 'Filter notes' },
      project: { heading: 'Projects', filterLabel: 'Filter projects' },
      transcript: { heading: 'Transcripts', filterLabel: 'Filter transcripts' },
    })
    expect(relatedObjectListSectionConfig('task')?.filterLabel).toBe('Filter tasks')
    // KIND-2: every kind has one, derived from its display name.
    expect(relatedObjectListSectionConfig('source')).toEqual({ heading: 'Sources', filterLabel: 'Filter sources' })
  })

  it('initializes workspace search state from configured sections', () => {
    const searchState = { ...defaultWorkspaceSearchState(), tasks: 'task query', papers: 'paper query' }
    expect(defaultWorkspaceSearchState()).toEqual({ ...searchState, tasks: '', papers: '' })
    expect(objectListSearchValueForKind(searchState, 'task')).toBe('task query')
    expect(objectListSearchValueForKind(searchState, 'paper')).toBe('paper query')
    expect(objectListSearchValuesByKind(searchState)).toMatchObject({
      task: 'task query',
      paper: 'paper query',
      note: '',
      person: '',
      project: '',
      transcript: '',
      source: '',
    })
  })

  it('detects active filters using the configured defaults for each kind', () => {
    expect(objectListFiltersAreActive('task', defaultObjectListFilters('task'))).toBe(false)
    expect(objectListFiltersAreActive('task', { ...defaultObjectListFilters('task'), status: 'done' })).toBe(true)
    expect(objectListFiltersAreActive('paper', { ...defaultObjectListFilters('paper'), projectId: 'project_alpha' })).toBe(true)
    expect(objectListFiltersAreActive('source', defaultObjectListFilters('source'))).toBe(false)
  })

  it('owns shared select option labels for filter controls', () => {
    expect(archiveFilterOptions.map((option) => option.label)).toEqual(['Active', 'Include archived', 'Archived only'])
    expect(sortDirectionOptions.map((option) => option.label)).toEqual(['Descending', 'Ascending'])
    expect(taskStatusFilterOptions.map((option) => option.label)).toEqual(['All', 'Not Done', 'New', 'Open', 'Done', 'Skipped'])
    expect(taskModeFilterOptions.map((option) => option.label)).toEqual(['List', 'Today', 'Next', 'Waiting', 'Project', 'Board', 'Calendar'])
    expect(taskDueFilterOptions.map((option) => option.label)).toEqual(['Any', 'Overdue', 'Today', 'Upcoming', 'No due'])
    expect(taskPriorityFilterOptions.map((option) => option.label)).toEqual(['Any', 'Urgent'])
    expect(taskSortOptions.map((option) => option.label)).toEqual(['Updated', 'Due date', 'Title'])
    expect(recordedListSortOptions.map((option) => option.label)).toEqual(['Updated', 'Recorded date', 'Title/name'])
    expect(peopleSortOptions.map((option) => option.label)).toEqual(['Name', 'Updated', 'Most active'])
    expect(projectSortOptions.map((option) => option.label)).toEqual(['Name', 'Updated', 'Due/open task activity'])
    expect(noteSortOptions.map((option) => option.label)).toEqual(['Updated', 'Created', 'Title/body preview'])
    expect(searchSortOptions.map((option) => option.label)).toEqual(['Relevance', 'Updated', 'Created'])
    expect(pinnedFilterOptions.map((option) => option.label)).toEqual(['Any', 'Pinned', 'Not pinned'])
    expect(booleanPresenceFilterOptions.map((option) => option.label)).toEqual(['Any', 'Yes'])
  })

  it('owns mechanical read-model filter fields for object lists', () => {
    expect(objectListReadModelFilterFields.task).toEqual(['archive', 'mode', 'status', 'due', 'priority', 'projectId', 'sourceId', 'sourcePaperId', 'assigneeId'])
    expect(objectListReadModelFilterFields.note).toContain('updatedFrom')
    expect(objectListReadModelFilterFields.transcript).toEqual(objectListReadModelFilterFields.paper)
    expect(objectListReadModelFilterFields.source).toEqual(['archive', 'mediaType', 'taskId', 'projectId', 'chatId', 'fromChats'])
  })

  it('owns mechanical read-model sort field mappings for object lists', () => {
    expect(kindListConfigs().task.sortColumns).toEqual(taskListSortFieldColumns())
    expect(objectListReadModelSortFields.task).toEqual(taskListSortFieldColumns())
    expect(objectListReadModelSortField('note', 'title')).toBe('body')
    expect(objectListReadModelSortField('transcript', 'recorded')).toBe('date')
    expect(objectListReadModelSortField('paper', 'title')).toBe('name')
    expect(() => objectListReadModelSortField('task', 'missing')).toThrow('Unsupported task read-model sort: missing')
  })

  it('every kind with a sortable field offers a sort menu', () => {
    const facts = kindFacts as Record<string, { readModel?: { fields: readonly { key: string; sort?: boolean }[] } } | undefined>
    const sortable = objectKinds.filter((kind) => facts[kind]?.readModel?.fields.some((f) => f.sort && !['createdAt', 'updatedAt'].includes(f.key)))
    const withoutMenu = sortable.filter((kind) => objectListSortOptionsForKind(kind as Exclude<ObjectKind, 'learnday' | 'learnpack'>).length === 0)
    expect(withoutMenu).toEqual([])
    expect(sortable).toEqual(expect.arrayContaining(['source', 'routine', 'report', 'card', 'study', 'team']))
  })

  it('every sort choice maps to a column', () => {
    const facts = kindFacts as Record<string, { readModel?: { fields: readonly { key: string; sort?: boolean }[] } } | undefined>
    // Columns the read model computes (list SQL), not declared as sortable fields.
    const computed: Record<string, readonly string[]> = { person: ['name', 'activity'], project: ['activity'], note: ['body'] }
    const unmapped: string[] = []
    for (const kind of Object.keys(objectListSortOptionsByKind) as Exclude<ObjectKind, 'learnday' | 'learnpack'>[]) {
      const columns = objectListReadModelSortFields[kind] as Record<string, string>
      for (const choice of objectListSortOptionsForKind(kind)) {
        const column = columns[choice.value]
        const fields = (facts[kind]?.readModel?.fields ?? []).filter((f) => f.sort).map((f) => f.key)
        if (typeof column !== 'string' || !(fields.includes(column) || ['updatedAt', 'createdAt', ...(computed[kind] ?? [])].includes(column))) unmapped.push(`${kind} ${choice.value}`)
      }
    }
    expect(unmapped).toEqual([])
  })

  it('owns sort option routing for object list filter controls', () => {
    const withSortChoices = objectKinds.filter((kind) => {
      const config = kindListConfigs()[kind] as { sortChoices?: readonly unknown[] } | undefined
      return config?.sortChoices !== undefined
    })
    expect(Object.keys(objectListSortOptionsByKind).sort()).toEqual(withSortChoices.sort())
    expect(objectListSortOptionsForKind('task')).toBe(taskSortOptions)
    expect(objectListSortOptionsForKind('note')).toBe(noteSortOptions)
    expect(objectListSortOptionsForKind('person')).toBe(peopleSortOptions)
    expect(objectListSortOptionsForKind('project')).toBe(projectSortOptions)
    expect(objectListSortOptionsForKind('transcript')).toBe(recordedListSortOptions)
    expect(objectListSortOptionsForKind('paper')).toEqual(recordedListSortOptions)
  })

  it('owns recorded object filter control labels and kinds', () => {
    expect(recordedObjectFilterConfigs).toEqual([
      { kind: 'transcript', control: 'recorded', label: 'Transcript' },
      { kind: 'paper', control: 'recorded', label: 'Paper' },
    ])
  })

  it('owns object-list scoped filter state routing', () => {
    expect(objectListScopedFilterConfigs).toEqual([{ kind: 'task', scope: 'main' }])
    expect(objectListUsesScopedFilters('task', 'main')).toBe(true)
    expect(objectListUsesScopedFilters('task', 'related')).toBe(false)
    expect(objectListUsesScopedFilters('note', 'main')).toBe(false)
  })

  it('owns mechanical list preview count metadata for shared list rows', () => {
    expect(objectListCountMetaConfigs.task).toEqual([
      { id: 'subtasks', singular: 'subtask', icon: 'task' },
    ])
    expect(objectListTaskOpenSubtaskCountMetaConfig()).toEqual({ id: 'subtasks', singular: 'subtask', icon: 'task' })
    expect(objectListTaskPreviewMetaConfigs.status).toEqual({ id: 'status', className: 'preview-pill-status' })
    expect(objectListTaskPreviewMetaConfigs.urgent).toEqual({ id: 'urgent', label: 'Urgent', className: 'preview-pill-urgent', tone: 'urgent' })
    expect(objectListTaskPreviewItemVisible(['status', 'project'], 'status')).toBe(true)
    expect(objectListTaskPreviewItemVisible(['status', 'project'], 'urgent')).toBe(false)
    expect(objectListTaskPreviewStatusClassName('open')).toBe('preview-pill-status is-open')
    expect(objectListTaskPreviewDueDateClassName(true)).toBe('preview-pill-date is-overdue')
    expect(objectListTaskPreviewDueDateClassName(false)).toBe('preview-pill-date')
    expect(objectListTaskPreviewDueDateClassName(false, true)).toBe('preview-pill-date is-missing')
    expect(objectListTaskPreviewAssigneeMetaId('person_alex')).toBe('assignee:person_alex')
    expect(objectListCountMetaConfigs.person).toEqual([
      { id: 'tasks', singular: 'task', icon: 'task' },
      { id: 'projects', singular: 'project', icon: 'project' },
      { id: 'transcripts', singular: 'transcript', icon: 'transcript' },
    ])
    expect(objectListCountMetaConfigs.project).toEqual([
      { id: 'tasks', singular: 'task', icon: 'task' },
      { id: 'subtasks', singular: 'subtask', icon: 'task' },
      { id: 'subprojects', singular: 'subproject', icon: 'project' },
      { id: 'transcripts', singular: 'transcript', icon: 'transcript' },
    ])
    expect(objectListCountMetaConfigs.paper).toEqual([
      { id: 'tasks', singular: 'task', icon: 'task' },
      { id: 'notes', singular: 'note', icon: 'note' },
      { id: 'participants', singular: 'participant', icon: 'participant' },
    ])
    expect(objectListCountLabelsForKind('person', { tasks: 1, projects: 2, transcripts: 0 })).toEqual(['1 task', '2 projects'])
    expect(objectListPersonPreviewMetaEntries({ tasks: 1, projects: 2, transcripts: 0 })).toEqual({
      countEntries: objectListCountMetaEntriesForKind('person', { tasks: 1, projects: 2, transcripts: 0 }),
    })
    expect(objectListProjectCountLabels({ tasks: 1, subtasks: 2, subprojects: 0, transcripts: 3 })).toEqual(['1 task', '2 subtasks', '3 transcripts'])
    expect(objectListResolvedReferenceLabel('project_parent', (id) => `label ${id}`)).toBe('label project_parent')
    expect(objectListResolvedReferenceLabel(undefined, (id) => `label ${id}`)).toBe('')
    expect(objectListProjectPreviewMetaEntries({
      parentProjectLabel: 'Parent',
      parentProjectId: 'project_parent',
      context: { kind: 'project', id: 'project_parent' },
      counts: { tasks: 1, subtasks: 2, subprojects: 0, transcripts: 3 },
    })).toEqual({
      textEntries: [objectListParentProjectTextMetaEntry('Parent', { kind: 'project', id: 'project_parent' }, 'project_parent')],
      countEntries: objectListCountMetaEntriesForKind('project', { tasks: 1, subtasks: 2, subprojects: 0, transcripts: 3 }),
    })
    expect(objectListProjectPreviewMetaEntries({
      parentProjectId: 'project_parent',
      resolveParentProjectLabel: (id) => `label ${id}`,
      context: { kind: 'project', id: 'project_parent' },
      counts: { tasks: 1 },
    })).toEqual({
      textEntries: [objectListParentProjectTextMetaEntry('label project_parent', { kind: 'project', id: 'project_parent' }, 'project_parent')],
      countEntries: objectListCountMetaEntriesForKind('project', { tasks: 1 }),
    })
    expect(objectListCountMetaEntriesForKind('person', { tasks: 1, projects: 2 })).toEqual([
      { config: { id: 'tasks', singular: 'task', icon: 'task' }, count: 1 },
      { config: { id: 'projects', singular: 'project', icon: 'project' }, count: 2 },
      { config: { id: 'transcripts', singular: 'transcript', icon: 'transcript' }, count: 0 },
    ])
    expect(objectListPersonCountMetaEntries({ tasks: 1, projects: 2 })).toEqual(objectListCountMetaEntriesForKind('person', { tasks: 1, projects: 2 }))
    expect(objectListProjectCountMetaEntries({ tasks: 1, transcripts: 2 })).toEqual(objectListCountMetaEntriesForKind('project', { tasks: 1, transcripts: 2 }))
    expect(objectListPaperCountMetaEntries({ tasks: 1, notes: 2, participants: 3 })).toEqual(objectListCountMetaEntriesForKind('paper', { tasks: 1, notes: 2, participants: 3 }))
    expect(objectListPaperRecordPreviewMetaEntries({ date: '2026-06-05', counts: { tasks: 1, notes: 2, participants: 3 } })).toEqual({
      textEntries: [objectListDatePreviewTextMetaEntry('2026-06-05')],
      countEntries: objectListCountMetaEntriesForKind('paper', { tasks: 1, notes: 2, participants: 3 }),
    })
    expect(objectListNotePreviewTextMetaEntries({
      taskId: 'task_alex',
      updatedAt: '2026-06-05T12:00:00.000Z',
      resolveTaskLabel: (id) => `label ${id}`,
    })).toEqual([
      objectListNoteTaskTextMetaEntry('label task_alex', undefined, 'task_alex'),
      objectListUpdatedDateTextMetaEntry('2026-06-05T12:00:00.000Z'),
    ])
  })

  it('joins list text naturally', () => {
    expect(naturalObjectListText(['1 task'])).toBe('1 task')
    expect(naturalObjectListText(['1 task', '2 notes'])).toBe('1 task and 2 notes')
    expect(naturalObjectListText(['1 task', '2 notes', '3 transcripts'])).toBe('1 task, 2 notes, and 3 transcripts')
  })

  it('owns mechanical person-reference preview chip metadata', () => {
    expect(objectListPersonReferenceMetaConfigs.owner).toEqual({ id: 'owner', icon: 'user' })
    expect(objectListPersonReferenceMetaConfigs.person).toEqual({ idPrefix: 'person', icon: 'user' })
    expect(objectListPersonReferenceMetaConfigs.participant).toEqual({ idPrefix: 'participant', icon: 'users' })
    expect(objectListPersonReferenceMetaId('person_alex', objectListPersonReferenceMetaConfigs.owner)).toBe('owner')
    expect(objectListPersonReferenceMetaId('person_alex', objectListPersonReferenceMetaConfigs.person)).toBe('person:person_alex')
    expect(objectListPersonReferenceMetaId('person_alex', objectListPersonReferenceMetaConfigs.participant)).toBe('participant:person_alex')
    expect(objectListNamedPersonReferences([{ id: 'person_alex', name: 'Alex' }])).toEqual([{ id: 'person_alex', label: 'Alex' }])
    expect(objectListPersonReferenceMetaEntry([{ id: 'person_alex', label: 'Alex' }], objectListPersonReferenceMetaConfigs.person)).toEqual({
      config: objectListPersonReferenceMetaConfigs.person,
      refs: [{ id: 'person_alex', label: 'Alex' }],
    })
    expect(objectListPersonMetaEntries([{ id: 'person_alex', label: 'Alex' }])).toEqual({
      config: objectListPersonReferenceMetaConfigs.person,
      refs: [{ id: 'person_alex', label: 'Alex' }],
    })
    expect(objectListPersonRolePreviewMetaEntries([
      { id: 'person_alex', name: 'Alex' },
      { id: 'person_grace', name: 'Grace' },
    ], { kind: 'person', id: 'person_alex' })).toEqual({
      config: objectListPersonReferenceMetaConfigs.person,
      refs: [{ id: 'person_grace', label: 'Grace' }],
      totalCount: 1,
    })
    expect(objectListParticipantMetaEntries([{ id: 'person_alex', label: 'Alex' }])).toEqual({
      config: objectListPersonReferenceMetaConfigs.participant,
      refs: [{ id: 'person_alex', label: 'Alex' }],
    })
    expect(objectListParticipantPreviewMetaEntries([
      { id: 'person_alex', name: 'Alex' },
      { id: 'person_grace', name: 'Grace' },
    ], { kind: 'person', id: 'person_alex' })).toEqual({
      config: objectListPersonReferenceMetaConfigs.participant,
      refs: [{ id: 'person_grace', label: 'Grace' }],
      totalCount: 1,
    })
    expect(objectListPersonReferenceSummaryLabel('Alex', 1)).toBe('Alex')
    expect(objectListPersonReferenceSummaryLabel('Alex', 3)).toBe('Alex + 2')
    expect(objectListOwnerPersonReferenceLabel({ ownerId: 'person_alex', label: 'Alex', currentUserId: 'person_grace' })).toBe('Alex')
    expect(objectListOwnerPersonReferenceLabel({ ownerId: 'person_alex', label: 'Alex', currentUserId: 'person_alex' })).toBe('')
    expect(objectListOwnerPersonReferenceLabel({ ownerId: 'person_alex', label: 'Alex', hidden: true })).toBe('')
    expect(objectListOwnerPersonReferenceLabel({ ownerId: undefined, label: 'Alex' })).toBe('')
    expect(objectListOwnerPersonReferences({ ownerId: 'person_alex', label: 'Alex', currentUserId: 'person_grace' })).toEqual([{ id: 'person_alex', label: 'Alex' }])
    expect(objectListOwnerPersonReferences({ ownerId: 'person_alex', label: 'Alex', currentUserId: 'person_alex' })).toEqual([])
    expect(objectListOwnerPersonReferences({ ownerId: 'person_alex', label: 'Alex', hidden: true })).toEqual([])
    expect(objectListOwnerPersonReferences({ ownerId: undefined, label: 'Alex' })).toEqual([])
    expect(objectListOwnerPersonPreviewReferences({ ownerId: 'person_alex', label: 'Alex', currentUserId: 'person_grace' })).toEqual([{ id: 'person_alex', label: 'Alex' }])
    expect(objectListOwnerPersonPreviewReferences({ ownerId: 'person_alex', label: 'Alex', context: { kind: 'person', id: 'person_alex' } })).toEqual([])
    expect(objectListOwnerPersonPreviewReferences({ ownerId: 'person_alex', label: 'Alex', currentUserId: 'person_alex' })).toEqual([])
    expect(objectListOwnerPersonPreviewMetaEntries({ ownerId: 'person_alex', label: 'Alex', context: { kind: 'person', id: 'person_alex' } })).toEqual({
      config: objectListPersonReferenceMetaConfigs.owner,
      refs: [],
    })
    expect(objectListOwnerPersonPreviewMetaEntries({ ownerId: 'person_alex', currentUserId: 'person_grace', resolve: (id) => `name ${id}` })).toEqual({
      config: objectListPersonReferenceMetaConfigs.owner,
      refs: [{ id: 'person_alex', label: 'name person_alex' }],
    })
    expect(personPreviewIds(['person_alex', 'person_grace'], { kind: 'person', id: 'person_alex' })).toEqual(['person_grace'])
    expect(objectListPersonRolePreviewIds(['person_alex', 'person_grace'], { kind: 'person', id: 'person_alex' })).toEqual(['person_grace'])
    expect(objectListParticipantPreviewIds(['person_alex', 'person_grace'], { kind: 'person', id: 'person_alex' })).toEqual(['person_grace'])
    expect(objectListPersonRolePreviewResolvedMetaEntries(['person_alex', 'person_grace', 'person_katherine'], { kind: 'person', id: 'person_alex' }, (ids, limit) => ids.slice(0, limit).map((id) => ({ id, label: `ref ${id}` })))).toEqual({
      config: objectListPersonReferenceMetaConfigs.person,
      refs: [{ id: 'person_grace', label: 'ref person_grace' }],
      totalCount: 2,
    })
    expect(objectListParticipantPreviewLabels(['person_alex', 'person_grace'], { kind: 'person', id: 'person_alex' }, (ids) => ids.map((id) => `name ${id}`))).toEqual(['name person_grace'])
    expect(objectListParticipantPreviewResolvedMetaEntries(['person_alex', 'person_grace', 'person_katherine'], { kind: 'person', id: 'person_alex' }, (ids, limit) => ids.slice(0, limit).map((id) => ({ id, label: `ref ${id}` })))).toEqual({
      config: objectListPersonReferenceMetaConfigs.participant,
      refs: [{ id: 'person_grace', label: 'ref person_grace' }],
      totalCount: 2,
    })
    expect(personPreviewRecords([{ id: 'person_alex', name: 'Alex' }, { id: 'person_grace', name: 'Grace' }], { kind: 'person', id: 'person_alex' })).toEqual([{ id: 'person_grace', name: 'Grace' }])
    expect(personPreviewNames([{ id: 'person_alex', name: 'Alex' }, { id: 'person_grace', name: 'Grace' }], { kind: 'person', id: 'person_alex' })).toEqual(['Grace'])
    expect(objectListParticipantPreviewNames([{ id: 'person_alex', name: 'Alex' }, { id: 'person_grace', name: 'Grace' }], { kind: 'person', id: 'person_alex' })).toEqual(['Grace'])
  })

  it('owns shared boolean presence filter metadata', () => {
    expect(objectListBooleanPresenceFiltersForKind('person').map((config) => config.key)).toEqual([
      'hasOpenTasks',
      'hasUrgentOpenTasks',
      'projectRole',
      'hasTranscripts',
      'hasNotes',
      'hasOverdueTasks',
    ])
    expect(objectListBooleanPresenceFiltersForKind('project').map((config) => config.key)).toEqual([
      'hasOpenTasks',
      'hasUrgentOpenTasks',
      'hasOverdueTasks',
      'hasTranscripts',
      'hasNotes',
    ])
    expect(objectListBooleanPresenceFiltersForKind('source')).toEqual([])
  })

  it('owns mechanical text preview chip metadata', () => {
    expect(objectListTextMetaConfigs.parentProject).toEqual({ id: 'parentProject', icon: 'project' })
    expect(objectListTextMetaConfigs.project).toEqual({ id: 'project', icon: 'project' })
    expect(objectListTextMetaConfigs.task).toEqual({ id: 'task', icon: 'task' })
    expect(objectListTextMetaConfigs.noteTask).toEqual({ id: 'task', icon: 'task', prefix: 'Task: ' })
    expect(objectListTextMetaConfigs.date).toEqual({ id: 'date', icon: 'calendar', dateStyle: 'compactWeekdayDate' })
    expect(objectListTextMetaConfigs.updated).toEqual({ id: 'updated', icon: 'calendar' })
    expect(objectListTextMetaConfigs.chatUpdated).toEqual({ id: 'updated', icon: 'calendar', dateStyle: 'dateTime' })
    expect(objectListTextMetaConfigs.duration).toEqual({ id: 'duration', icon: 'duration' })
    expect(objectListTextMetaConfigs.documentSource).toEqual({ id: 'mediaType', icon: 'file' })
    expect(objectListTextMetaConfigs.fileName).toEqual({ id: 'fileName', icon: 'file' })
    expect(objectListTextMetaConfigs.uri).toEqual({ id: 'uri', icon: 'link' })
    expect(objectListTextMetaConfigs.chatMessages).toEqual({ id: 'messages', icon: 'chat' })
    expect(objectListTextMetaConfigs.chatPreview).toEqual({ id: 'preview', icon: 'chat' })
    expect(objectListTextCountMetaConfigs.chatMessages).toEqual({ singular: 'message', plural: 'messages' })
    expect(objectListTextCountLabel(undefined, objectListTextCountMetaConfigs.chatMessages)).toBe('')
    expect(objectListTextCountLabel(0, objectListTextCountMetaConfigs.chatMessages)).toBe('0 messages')
    expect(objectListTextCountLabel(1, objectListTextCountMetaConfigs.chatMessages)).toBe('1 message')
    expect(objectListTextMetaLabel(objectListTextMetaConfigs.noteTask, 'Follow up')).toBe('Task: Follow up')
    expect(objectListTextMetaEntry(objectListTextMetaConfigs.noteTask, 'Follow up')).toEqual({ config: objectListTextMetaConfigs.noteTask, label: 'Task: Follow up' })
    expect(objectListTextMetaLabel(objectListTextMetaConfigs.noteTask, '')).toBe('')
    expect(objectListTextMetaLabel(objectListTextMetaConfigs.noteTask, 'Follow up', { hidden: true })).toBe('')
    expect(objectListRelatedTextMetaLabel(objectListTextMetaConfigs.noteTask, 'Follow up', undefined, 'task', 'task_1')).toBe('Task: Follow up')
    expect(objectListRelatedTextMetaEntry(objectListTextMetaConfigs.noteTask, 'Follow up', undefined, 'task', 'task_1')).toEqual({ config: objectListTextMetaConfigs.noteTask, label: 'Task: Follow up' })
    expect(objectListRelatedTextMetaLabel(objectListTextMetaConfigs.noteTask, 'Follow up', { kind: 'task', id: 'task_1' }, 'task', 'task_1')).toBe('')
    expect(objectListRelatedTextMetaLabel(objectListTextMetaConfigs.noteTask, undefined, undefined, 'task', 'task_1')).toBe('')
    expect(objectListNoteTaskTextMetaEntry('Follow up', undefined, 'task_1')).toEqual({ config: objectListTextMetaConfigs.noteTask, label: 'Task: Follow up' })
    expect(objectListNoteTaskTextMetaEntry('Follow up', { kind: 'task', id: 'task_1' }, 'task_1')).toEqual({ config: objectListTextMetaConfigs.noteTask, label: '' })
    expect(objectListNotePreviewTextMetaEntries({
      taskLabel: 'Follow up',
      taskId: 'task_1',
      updatedAt: '2026-06-05',
    })).toEqual([
      { config: objectListTextMetaConfigs.noteTask, label: 'Task: Follow up' },
      { config: objectListTextMetaConfigs.updated, label: formatLocalDate('2026-06-05') },
    ])
    expect(objectListNotePreviewTextMetaEntries({
      taskLabel: 'Follow up',
      taskId: 'task_1',
      context: { kind: 'task', id: 'task_1' },
    })[0]).toEqual({ config: objectListTextMetaConfigs.noteTask, label: '' })
    expect(objectListProjectTextMetaEntry('Website')).toEqual({ config: objectListTextMetaConfigs.project, label: 'Website' })
    expect(objectListProjectRelatedTextMetaEntry('Website', undefined, 'project_1')).toEqual({ config: objectListTextMetaConfigs.project, label: 'Website' })
    expect(objectListProjectRelatedTextMetaEntry('Website', { kind: 'project', id: 'project_1' }, 'project_1')).toEqual({ config: objectListTextMetaConfigs.project, label: '' })
    expect(objectListTaskRelatedTextMetaEntry('Follow up', undefined, 'task_1')).toEqual({ config: objectListTextMetaConfigs.task, label: 'Follow up' })
    expect(objectListTaskRelatedTextMetaEntry('Follow up', { kind: 'task', id: 'task_1' }, 'task_1')).toEqual({ config: objectListTextMetaConfigs.task, label: '' })
    expect(objectListPaperPreviewTextMetaEntries({
      date: '2026-06-05',
      projectLabel: 'Website',
      projectId: 'project_1',
      taskLabel: 'Follow up',
      taskId: 'task_1',
    })).toEqual([
      { config: objectListTextMetaConfigs.date, label: formatLocalDate('2026-06-05', 'compactWeekdayDate') },
      { config: objectListTextMetaConfigs.project, label: 'Website' },
      { config: objectListTextMetaConfigs.task, label: 'Follow up' },
    ])
    expect(objectListPaperPreviewTextMetaEntries({
      projectLabel: 'Website',
      projectId: 'project_1',
      taskLabel: 'Follow up',
      taskId: 'task_1',
      context: { kind: 'project', id: 'project_1' },
    })[1]).toEqual({ config: objectListTextMetaConfigs.project, label: '' })
    expect(objectListParentProjectTextMetaLabel('Parent', undefined, 'project_parent')).toBe('Parent')
    expect(objectListParentProjectTextMetaLabel('Parent', { kind: 'project', id: 'project_parent' }, 'project_parent')).toBe('')
    expect(objectListParentProjectTextMetaEntry('Parent', undefined, 'project_parent')).toEqual({ config: objectListTextMetaConfigs.parentProject, label: 'Parent' })
    expect(objectListDateTextMetaLabel(objectListTextMetaConfigs.date, '2026-06-05')).toBe(formatLocalDate('2026-06-05', 'compactWeekdayDate'))
    expect(objectListDateTextMetaEntry(objectListTextMetaConfigs.date, '2026-06-05')).toEqual({ config: objectListTextMetaConfigs.date, label: formatLocalDate('2026-06-05', 'compactWeekdayDate') })
    expect(objectListDatePreviewTextMetaEntry('2026-06-05')).toEqual({ config: objectListTextMetaConfigs.date, label: formatLocalDate('2026-06-05', 'compactWeekdayDate') })
    expect(objectListDateTextMetaLabel(objectListTextMetaConfigs.updated, '2026-06-05')).toBe(formatLocalDate('2026-06-05'))
    expect(objectListUpdatedDateTextMetaEntry('2026-06-05')).toEqual({ config: objectListTextMetaConfigs.updated, label: formatLocalDate('2026-06-05') })
    expect(objectListChatUpdatedTextMetaEntry('2026-06-05')).toEqual({ config: objectListTextMetaConfigs.chatUpdated, label: formatLocalDate('2026-06-05', 'dateTime') })
    expect(objectListOptionalDateTextMetaLabel(objectListTextMetaConfigs.date, '2026-06-05', true)).toBe(formatLocalDate('2026-06-05', 'compactWeekdayDate'))
    expect(objectListOptionalDateTextMetaEntry(objectListTextMetaConfigs.date, '2026-06-05', true)).toEqual({ config: objectListTextMetaConfigs.date, label: formatLocalDate('2026-06-05', 'compactWeekdayDate') })
    expect(objectListOptionalDateTextMetaLabel(objectListTextMetaConfigs.date, '2026-06-05', false)).toBe('')
    expect(objectListOptionalDatePreviewTextMetaLabel('2026-06-05', true)).toBe(formatLocalDate('2026-06-05', 'compactWeekdayDate'))
    expect(objectListOptionalDatePreviewTextMetaEntry('2026-06-05', false)).toEqual({ config: objectListTextMetaConfigs.date, label: '' })
    expect(objectListTranscriptDurationLabel(0)).toBe('')
    expect(objectListTranscriptDurationLabel(bodyTextLength('   '))).toBe('')
    expect(objectListTranscriptDurationLabel(13)).toMatch(/\d/)
    expect(objectListTranscriptDurationMetaEntry(objectListTextMetaConfigs.duration, 13).label).toMatch(/\d/)
    expect(objectListTranscriptDurationTextMetaEntry(13).label).toMatch(/\d/)
    const transcriptPreviewTextEntries = objectListTranscriptPreviewTextMetaEntries({
      date: '2026-06-05',
      createdAt: '2026-06-04T12:00:00.000Z',
      transcriptLength: 13,
      includeDate: true,
    })
    expect(transcriptPreviewTextEntries[0]).toEqual({ config: objectListTextMetaConfigs.date, label: formatLocalDate('2026-06-05', 'compactWeekdayDate') })
    expect(transcriptPreviewTextEntries[1]?.config).toEqual(objectListTextMetaConfigs.duration)
    expect(transcriptPreviewTextEntries[1]?.label).toMatch(/\d/)
    expect(objectListTranscriptPreviewTextMetaEntries({
      date: undefined,
      createdAt: '2026-06-04T12:00:00.000Z',
      transcriptLength: 0,
      includeDate: false,
    })[0]).toEqual({ config: objectListTextMetaConfigs.date, label: '' })
    expect(objectListTranscriptPreviewMetaLabels({
      date: '2026-06-05',
      createdAt: '2026-06-04T12:00:00.000Z',
      participantNames: ['Alex', 'Grace'],
      transcriptLength: 13,
      includeDate: true,
    }).slice(0, 2)).toEqual([formatLocalDate('2026-06-05', 'compactWeekdayDate'), 'Alex, Grace'])
    expect(objectListTextCountMetaEntry(objectListTextMetaConfigs.chatMessages, 2, objectListTextCountMetaConfigs.chatMessages)).toEqual({ config: objectListTextMetaConfigs.chatMessages, label: '2 messages' })
    expect(objectListDocumentSourceTextMetaEntry('browser')).toEqual({ config: objectListTextMetaConfigs.documentSource, label: 'browser' })
    expect(objectListUriTextMetaEntry('https://example.com')).toEqual({ config: objectListTextMetaConfigs.uri, label: 'https://example.com' })
    expect(objectListDocumentPreviewTextMetaEntries({
      mediaType: 'PDF',
      originalFileName: 'notes/guide.pdf',
      canonicalUri: '',
      uri: '',
    }).map((entry) => entry.label)).toEqual(['PDF', 'guide.pdf', ''])
    expect(objectListDocumentPreviewTextMetaEntries({
      mediaType: 'browser',
      canonicalUri: 'https://canonical.example',
      uri: 'https://fallback.example',
    })).toEqual([
      { config: objectListTextMetaConfigs.documentSource, label: 'browser' },
      { config: objectListTextMetaConfigs.uri, label: 'https://canonical.example' },
    ])
    expect(objectListDocumentPreviewTextMetaEntries({
      mediaType: undefined,
      canonicalUri: '',
      uri: 'https://fallback.example',
    })[1]).toEqual({ config: objectListTextMetaConfigs.uri, label: 'https://fallback.example' })
    expect(objectListChatMessageCountTextMetaEntry(2)).toEqual({ config: objectListTextMetaConfigs.chatMessages, label: '2 messages' })
    expect(objectListChatPreviewTextMetaEntry('Hello')).toEqual({ config: objectListTextMetaConfigs.chatPreview, label: 'Hello' })
    expect(objectListChatPreviewTextMetaEntries({
      updatedAt: '2026-06-05',
      projectLabel: 'Website',
      messageCount: 0,
      preview: 'Hello',
    })).toEqual([
      { config: objectListTextMetaConfigs.chatUpdated, label: formatLocalDate('2026-06-05', 'dateTime') },
      { config: objectListTextMetaConfigs.project, label: 'Website' },
      { config: objectListTextMetaConfigs.chatMessages, label: '0 messages' },
      { config: objectListTextMetaConfigs.chatPreview, label: 'Hello' },
    ])
  })

  it('owns mechanical list preview text separators', () => {
    expect(objectListMetaTextConfig).toEqual({
      itemSeparator: ' · ',
      nameSeparator: ', ',
    })
    expect(joinObjectListMetaText(['Owner', '', 'Project', false, undefined, '2 tasks'])).toBe('Owner · Project · 2 tasks')
    expect(joinObjectListNameText(['Alex', 'Grace'])).toBe('Alex, Grace')
  })

  it('owns hidden-preview filtering helpers', () => {
    const context = { kind: 'person' as const, id: 'person_alex' }
    const records = [
      { id: 'person_alex', name: 'Alex' },
      { id: 'person_grace', name: 'Grace' },
      { id: 'person_katherine', name: 'Katherine' },
    ]

    expect(isHiddenPreviewReference(context, 'person', 'person_alex')).toBe(true)
    expect(isHiddenPreviewReference(context, 'project', 'person_alex')).toBe(false)
    expect(isHiddenPreviewReference(context, 'person', undefined)).toBe(false)
    expect(isVisiblePreviewReference(context, 'person', 'person_grace')).toBe(true)
    expect(visiblePreviewIds(['person_alex', 'person_grace', 'person_katherine'], context, 'person', { excludeId: 'person_katherine' })).toEqual(['person_grace'])
    expect(visiblePreviewRecords(records, context, 'person', { excludeId: 'person_katherine' })).toEqual([{ id: 'person_grace', name: 'Grace' }])
  })

  it('owns project member preview filtering helpers', () => {
    const context = { kind: 'person' as const, id: 'person_alex' }
    const members = [
      { id: 'person_alex', name: 'Alex' },
      { id: 'person_grace', name: 'Grace' },
      { id: 'person_katherine', name: 'Katherine' },
    ]

    expect(projectMemberPreviewIds(members.map((member) => member.id), context, 'person_katherine')).toEqual(['person_grace'])
    expect(objectListProjectMemberPreviewIds(members.map((member) => member.id), context, 'person_katherine')).toEqual(['person_grace'])
    expect(objectListProjectMemberPreviewLabels(members.map((member) => member.id), context, 'person_katherine', (ids) => ids.map((id) => `name ${id}`))).toEqual(['name person_grace'])
    expect(objectListProjectMemberPreviewResolvedMetaEntries(members.map((member) => member.id), undefined, 'person_alex', (ids, limit) => ids.slice(0, limit).map((id) => ({ id, label: `ref ${id}` })))).toEqual({
      config: objectListPersonReferenceMetaConfigs.participant,
      refs: [{ id: 'person_grace', label: 'ref person_grace' }],
      totalCount: 2,
    })
    expect(projectMemberPreviewRecords(members, context, 'person_katherine')).toEqual([{ id: 'person_grace', name: 'Grace' }])
    expect(projectMemberPreviewNames(members, context, 'person_katherine')).toEqual(['Grace'])
    expect(objectListProjectMemberPreviewNames(members, context, 'person_katherine')).toEqual(['Grace'])
    expect(objectListProjectMemberPreviewMetaEntries(members, context, 'person_katherine')).toEqual({
      config: objectListPersonReferenceMetaConfigs.participant,
      refs: [{ id: 'person_grace', label: 'Grace' }],
      totalCount: 1,
    })
  })

  it('owns read-model reference option kinds for list filters', () => {
    expect(objectListReferenceOptionKinds).toEqual(['person', 'project', 'task', 'transcript'])
  })

  it('owns read-model option output aliases for derived filtered lists', () => {
    expect(taskReadModelFilterOptionOutputConfigs).toEqual([
      { sourceKey: 'projectIds', outputKey: 'taskListProjectOptions' },
      { sourceKey: 'assigneeIds', outputKey: 'taskListAssigneeOptions' },
    ])
    expect(Object.fromEntries(objectListReferenceOptionKinds.map((kind) => [kind, objectListReferenceOptionOutputKey(kind)]))).toEqual({
      project: 'listProjectOptions',
      person: 'listPersonOptions',
      task: 'listTaskOptions',
      transcript: 'listTranscriptOptions',
    })
  })

  it('owns chat read-model list behavior metadata', () => {
    expect(chatReadModelQueryFilters('list')).toEqual({ archive: 'active' })
    expect(chatReadModelQueryFilters('list', { archive: 'withArchived', projectId: 'project_chat' })).toEqual({
      archive: 'withArchived',
      projectId: 'project_chat',
    })
    expect(chatReadModelQueryFilters('reference')).toEqual({ archive: 'withArchived' })
    expect(chatReadModelListSort()).toEqual([{ field: 'updatedAt', direction: 'desc' }])
    expect(chatReadModelDefaultLimit('reference')).toBe(500)
    expect(chatReadModelDefaultLimit('list')).toBeUndefined()
  })

  it('owns normal object-list bundle kinds for derived filtered lists', () => {
    expect([...bundledReadModelObjectListKinds].sort()).toEqual(objectKinds.filter((kind) => kind !== 'task').sort())
    expect(bundledReadModelObjectListKinds).toEqual(expect.arrayContaining(['note', 'person', 'project', 'transcript', 'paper', 'source', 'routine', 'report', 'card']))
  })

  it('owns related-list filter control routing metadata', () => {
    expect(relatedTaskFilterControls.byParent.get('person')).toEqual(['archive', 'status', 'priority', 'project', 'due', 'sort', 'direction'])
    expect([...relatedFilterControlsByKind.keys()].sort()).toEqual(['note', 'project', 'task'])
    expect(relatedTaskControlsForParent('project')).toEqual(['archive', 'status', 'priority', 'assignee', 'due', 'sort', 'direction'])
    expect(relatedControlsFor('paper', 'task')).toEqual(relatedTaskFilterControls.default)
    expect(relatedControlsFor('person', 'note')).toBe(relatedNoteFilterControls)
    expect(relatedControlsFor('person', 'project')).toBe(relatedProjectFilterControls)
    expect(relatedControlsFor('person', 'source')).toEqual([])
    expect(relatedFilterControlEnabled(relatedTaskControlsForParent('person'), 'project')).toBe(true)
    expect(relatedFilterControlEnabled(relatedTaskControlsForParent('person'), 'assignee')).toBe(false)
  })

  it('owns main list filter control routing metadata', () => {
    const byKind = Object.fromEntries(objectListMainFilterControlConfigs.map((config) => [config.kind, `${config.control}:${config.label}`]))
    expect(objectListMainFilterControlConfigs.map((config) => config.kind)).toEqual(objectKinds)
    expect(byKind).toMatchObject({
      task: 'task:Task', transcript: 'recorded:Transcript', paper: 'recorded:Paper', person: 'person:People',
      project: 'project:Project', note: 'note:Note', source: 'source:Source',
    })
    expect(objectListMainFilterControlId('task')).toBe('task')
    expect(objectListMainFilterControlId('transcript')).toBe('recorded')
    expect(objectListMainFilterControlId('paper')).toBe('recorded')
    expect(objectListMainFilterControlId('project')).toBe('project')
    expect(objectListMainFilterLabel('person')).toBe('People')
    expect(objectListMainFilterLabel('paper')).toBe('Paper')
    expect(objectListMainFilterGroupLabel('person')).toBe('People list filters')
    expect(objectListMainFilterGroupLabel('paper')).toBe('Paper list filters')
  })

  it('every kind has a main filter control, from TOML or archive', () => {
    const fromToml = ['task', 'transcript', 'paper', 'person', 'project', 'note', 'source']
    for (const kind of objectKinds) {
      const control = objectListMainFilterControlId(kind)
      expect(control, kind).toBeDefined()
      if (!fromToml.includes(kind)) expect(control, kind).toBe('archive')
    }
  })

  it("person's group is labelled People", () => {
    expect(objectListMainFilterLabel('person')).toBe('People')
    expect(objectListMainFilterLabel('learnday')).toBe(objectKindDisplayName('learnday'))
  })

  it('owns field-to-control routing for related filter controls', () => {
    expect(relatedNoteFilterFieldControls).toEqual({
      projectId: 'noteProject',
      taskId: 'noteTask',
      personId: 'notePerson',
      transcriptId: 'noteTranscript',
      updatedFrom: 'noteUpdatedFrom',
      updatedTo: 'noteUpdatedTo',
    })
    expect(relatedNoteControlForField('taskId')).toBe('noteTask')
    expect(relatedNoteControlForField('updatedTo')).toBe('noteUpdatedTo')
    expect(relatedBooleanPresenceControlForField('project', 'hasOpenTasks')).toBe('projectHasOpenTasks')
    expect(relatedBooleanPresenceControlForField('project', 'hasNotes')).toBe('projectHasNotes')
    expect(relatedBooleanPresenceControlForField('person', 'hasOpenTasks')).toBeUndefined()
  })
})
