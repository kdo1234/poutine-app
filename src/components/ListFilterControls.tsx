import type { Dispatch, ReactNode, SetStateAction } from 'react'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { X } from 'lucide-react'
import { uiHooks } from '../app/kindHooks/uiHooks.generated'
import type { LooseHooks, RelatedFilterControlContext } from '../app/kindHooks/kindHooks'
import { ObjectFilterPopover } from './ObjectList'
import { CheckboxInput, EmptyState } from './FormAtoms'
import { useMotionPresenceValue } from './motionHooks'
import { objectSearchFiltersAreActive } from '../domain/objectFilterModel'
import { defaultTaskListFilters, type TaskListFilters } from '../domain/taskListFilters'
import {
  defaultGlobalSearchFilters,
  type ArchiveListFilter,
  type GlobalSearchFilters,
  type PaperListFilters,
  type TranscriptListFilters,
} from '../domain/objectListConfig'
import {
  defaultObjectListFilters,
  globalSearchKindOptions,
  objectListFiltersAreActive,
  objectListMainFilterGroupLabel,
  objectListMainFilterLabel,
  objectListMainFilterControlConfigs,
  objectListMainFilterControlId,
  objectListUsesScopedFilters,
  objectListSortChoicesForKind,
  objectListSortOptionsForKind,
  pinnedFilterOptions,
  recordedObjectFilterConfigs,
  relatedControlsFor,
  searchSortOptions,
  sortDirectionOptions,
  taskDueFilterOptions,
  taskModeFilterOptionsFor,
  taskPriorityFilterOptions,
  taskStatusFilterOptions,
  type ObjectListFiltersByKind,
  type ObjectListMainFilterControlId,
  type RecordedObjectFilterKind,
} from '../domain/objectListConfig'
import type { SortDirection } from '../domain/objectSortModel'
import type { WorkspaceSearchKind } from '../services/sqliteIndex'
import type { ObjectKind } from '../domain/types'
import { isObjectKind } from '../domain/objectKindConfig'
import type { RelatedFiltersApi } from '../app/contexts/WorkspaceContext'
import type { ListFilterPopoverState } from './useContextMenus'
import {
  patchRelatedFilterState,
  resetRelatedFilterState,
  relatedFiltersAreActive,
  type RelatedListFilterState,
} from '../app/relatedListFilters'
import { sourceOriginFilterChoices, sourceTypeFilterChoices } from '../app/sourcePanelModel'
import { TextButton } from './TextButton'
import { ArchiveFilter, BooleanFilter, BooleanPresenceFilterControls, ConfigSelectFilter, DateFilter, NoteReferenceFilterControls, NoteUpdatedDateFilterControls, SelectFilter, SortDirectionFilter, TagFilter, TaskAssigneeFilter, TaskProjectFilter } from './listFilterParts'

export type { ListFilterPopoverState } from './useContextMenus'

export type ListFilterControlsProps = {
  popover: ListFilterPopoverState
  onClose: () => void
  objectListFiltersByKind: ObjectListFiltersByKind
  setObjectListFiltersForKind: <K extends ObjectKind>(kind: K, action: SetStateAction<ObjectListFiltersByKind[K]>) => void
  scopedTaskFiltersByKey?: Record<string, TaskListFilters>
  setScopedTaskFiltersForKey?: (key: string, action: SetStateAction<TaskListFilters>) => void
  /** A list panel instance's own filters by its state key (APP-2; popover `scoped`). */
  scopedObjectListFiltersForKey?: <K extends ObjectKind>(kind: K, key: string) => ObjectListFiltersByKind[K]
  setScopedObjectListFiltersForKey?: <K extends ObjectKind>(kind: K, key: string, action: SetStateAction<ObjectListFiltersByKind[K]>) => void
  globalSearchFilters: GlobalSearchFilters
  setGlobalSearchFilters: Dispatch<SetStateAction<GlobalSearchFilters>>
  /** A search list panel instance's own filters by its state key (APP-2; popover `scoped`). */
  scopedSearchFiltersForKey?: (key: string) => GlobalSearchFilters
  setScopedSearchFiltersForKey?: (key: string, action: SetStateAction<GlobalSearchFilters>) => void
  relatedFilters: RelatedFiltersApi
  listProjectOptions: string[]
  listPersonOptions: string[]
  listTaskOptions: string[]
  listTranscriptOptions: string[]
  listOptionsError: string
  taskListProjectOptions: string[]
  taskListAssigneeOptions: string[]
  projectSelectLabel: (id: string) => string
  personLabel: (id: string) => string
  /** Team names for owning-team options in the task assignee filter. */
  teamLabel?: (id: string) => string
  taskSelectLabel: (id: string) => string
  transcriptSelectLabel: (id: string) => string
  taskListProjectLabel: (id: string) => string
}

/** A kind's related list controls (its `relatedFilterControls` hook); none for a kind without. */
function relatedFilterControlsFor(kind: string) {
  return isObjectKind(kind) ? (uiHooks as LooseHooks)[kind]?.relatedFilterControls as ((ctx: RelatedFilterControlContext) => ReactNode) | undefined : undefined
}

function update<T, Key extends keyof T>(setter: Dispatch<SetStateAction<T>>, key: Key, value: T[Key]) {
  setter((current) => ({ ...current, [key]: value }))
}

type SortableArchiveFilters = { archive: ArchiveListFilter; sort: string; direction: SortDirection }
type SortableArchiveState = { filters: SortableArchiveFilters; set: Dispatch<SetStateAction<SortableArchiveFilters>> }


type RecordedObjectFilters = TranscriptListFilters | PaperListFilters

function RecordedObjectControls({ label, kind, filters, setFilters, listProjectOptions, listPersonOptions, projectSelectLabel, personLabel }: {
  label: string
  kind: RecordedObjectFilterKind
  filters: RecordedObjectFilters
  setFilters: Dispatch<SetStateAction<RecordedObjectFilters>>
  listProjectOptions: string[]
  listPersonOptions: string[]
  projectSelectLabel: (id: string) => string
  personLabel: (id: string) => string
}) {
  return (
    <div className="object-list-controls" role="group" aria-label={objectListMainFilterGroupLabel(kind)}>
      <ArchiveFilter value={filters.archive} ariaLabel={`${label} archive filter`} onChange={(value) => update(setFilters, 'archive', value)} />
      <SelectFilter label="Project" ariaLabel={`${label} project filter`} value={filters.projectId} onChange={(value) => update(setFilters, 'projectId', value)} options={listProjectOptions} optionLabel={projectSelectLabel} />
      <SelectFilter label="Participant" ariaLabel={`${label} participant filter`} value={filters.participantId} onChange={(value) => update(setFilters, 'participantId', value)} options={listPersonOptions} optionLabel={personLabel} />
      <DateFilter label="From" ariaLabel={`${label} date from filter`} value={filters.dateFrom} onChange={(value) => update(setFilters, 'dateFrom', value)} />
      <DateFilter label="To" ariaLabel={`${label} date to filter`} value={filters.dateTo} onChange={(value) => update(setFilters, 'dateTo', value)} />
      <BooleanFilter label="Has open tasks" ariaLabel={`${label} has linked open tasks filter`} value={filters.hasOpenTasks} onChange={(value) => update(setFilters, 'hasOpenTasks', value)} />
      <BooleanFilter label="Has urgent open tasks" ariaLabel={`${label} has linked urgent open tasks filter`} value={filters.hasUrgentOpenTasks} onChange={(value) => update(setFilters, 'hasUrgentOpenTasks', value)} />
      <ConfigSelectFilter label="Sort" ariaLabel={`${label} sort`} value={filters.sort} onChange={(value) => update(setFilters, 'sort', value)} options={objectListSortOptionsForKind(kind)} />
      <SortDirectionFilter ariaLabel={`${label} sort direction`} value={filters.direction} onChange={(value) => update(setFilters, 'direction', value)} />
    </div>
  )
}

function objectFilterStateForKind(
  props: ListFilterControlsProps,
  popover: ListFilterPopoverState,
  scopedTaskListFilters: TaskListFilters,
  setScopedTaskListFilters: Dispatch<SetStateAction<TaskListFilters>>,
  kind: ObjectKind,
) {
  if (objectListUsesScopedFilters(kind, 'main')) return { filters: scopedTaskListFilters, set: setScopedTaskListFilters }
  // A list panel instance edits its own filters, keyed by its popover key (APP-2).
  if (popover?.scoped && popover.kind === kind && props.scopedObjectListFiltersForKey && props.setScopedObjectListFiltersForKey) {
    const scopedFor = props.scopedObjectListFiltersForKey
    const setScopedFor = props.setScopedObjectListFiltersForKey
    return {
      filters: scopedFor(kind, popover.key),
      set: (action: SetStateAction<ObjectListFiltersByKind[typeof kind]>) => setScopedFor(kind, popover.key, action),
    }
  }
  return {
    filters: props.objectListFiltersByKind[kind],
    set: (action: SetStateAction<ObjectListFiltersByKind[typeof kind]>) => props.setObjectListFiltersForKind(kind, action),
  }
}

function objectFilterStatesForProps(
  props: ListFilterControlsProps,
  popover: ListFilterPopoverState,
  scopedTaskListFilters: TaskListFilters,
  setScopedTaskListFilters: Dispatch<SetStateAction<TaskListFilters>>,
) {
  return Object.fromEntries(
    Object.keys(props.objectListFiltersByKind).map((kind) => [kind, objectFilterStateForKind(props, popover, scopedTaskListFilters, setScopedTaskListFilters, kind as ObjectKind)]),
  ) as { [K in ObjectKind]: { filters: ObjectListFiltersByKind[K]; set: Dispatch<SetStateAction<ObjectListFiltersByKind[K]>> } }
}

export function ListFilterControls(props: ListFilterControlsProps) {
  const {
    popover, onClose,
    objectListFiltersByKind, setObjectListFiltersForKind,
    scopedTaskFiltersByKey = {},
    setScopedTaskFiltersForKey,
    relatedFilters,
    listProjectOptions, listPersonOptions, listTaskOptions, listTranscriptOptions, listOptionsError,
    taskListProjectOptions, taskListAssigneeOptions,
    projectSelectLabel, personLabel, teamLabel, taskSelectLabel, transcriptSelectLabel, taskListProjectLabel,
  } = props

  const { taskListModes } = usePlatformUiPolicy()
  const popoverPresence = useMotionPresenceValue(popover)
  const currentPopover = popoverPresence.present
  if (!currentPopover) return null
  const scopedTaskFiltersActive = isObjectKind(currentPopover.kind) && objectListUsesScopedFilters(currentPopover.kind, currentPopover.scope)
  const scopedTaskListFilters = scopedTaskFiltersActive
    ? scopedTaskFiltersByKey[currentPopover.key] ?? defaultTaskListFilters
    : objectListFiltersByKind.task
  const setScopedTaskListFilters: Dispatch<SetStateAction<TaskListFilters>> = setScopedTaskFiltersForKey && scopedTaskFiltersActive
    ? (action) => setScopedTaskFiltersForKey(currentPopover.key, action)
    : (action) => setObjectListFiltersForKind('task', action)
  const objectFilterStates = objectFilterStatesForProps(props, currentPopover, scopedTaskListFilters, setScopedTaskListFilters)
  // A search list panel instance edits its own filters, keyed by its popover key (APP-2).
  const scopedSearch = currentPopover.kind === 'search' && currentPopover.scoped && props.scopedSearchFiltersForKey && props.setScopedSearchFiltersForKey
    ? { filters: props.scopedSearchFiltersForKey(currentPopover.key), set: props.setScopedSearchFiltersForKey }
    : null
  const globalSearchFilters = scopedSearch ? scopedSearch.filters : props.globalSearchFilters
  const setGlobalSearchFilters: Dispatch<SetStateAction<GlobalSearchFilters>> = scopedSearch
    ? (action) => scopedSearch.set(currentPopover.key, action)
    : props.setGlobalSearchFilters
  const peopleFilterState = objectFilterStates.person
  const projectFilterState = objectFilterStates.project
  const noteFilterState = objectFilterStates.note
  const sourceFilterState = objectFilterStates.source

  const taskControls = (
    <div className="object-list-controls" role="group" aria-label={objectListMainFilterGroupLabel('task')}>
      <ArchiveFilter value={scopedTaskListFilters.archive} ariaLabel="Task archive filter" onChange={(value) => update(setScopedTaskListFilters, 'archive', value)} />
      <ConfigSelectFilter label="Mode" ariaLabel="Task mode" value={scopedTaskListFilters.mode} onChange={(value) => update(setScopedTaskListFilters, 'mode', value)} options={taskModeFilterOptionsFor(taskListModes)} />
      <ConfigSelectFilter label="Status" ariaLabel="Task status filter" value={scopedTaskListFilters.status} onChange={(value) => update(setScopedTaskListFilters, 'status', value)} options={taskStatusFilterOptions} />
      <ConfigSelectFilter label="Due" ariaLabel="Task due filter" value={scopedTaskListFilters.due} onChange={(value) => update(setScopedTaskListFilters, 'due', value)} options={taskDueFilterOptions} />
      <ConfigSelectFilter label="Priority" ariaLabel="Task priority filter" value={scopedTaskListFilters.priority} onChange={(value) => update(setScopedTaskListFilters, 'priority', value)} options={taskPriorityFilterOptions} />
      <TaskProjectFilter ariaLabel="Task project filter" value={scopedTaskListFilters.projectId} onChange={(value) => update(setScopedTaskListFilters, 'projectId', value)} taskListProjectOptions={taskListProjectOptions} taskListProjectLabel={taskListProjectLabel} />
      <TaskAssigneeFilter ariaLabel="Task assignee filter" value={scopedTaskListFilters.assigneeId} onChange={(value) => update(setScopedTaskListFilters, 'assigneeId', value)} taskListAssigneeOptions={taskListAssigneeOptions} personLabel={personLabel} teamLabel={teamLabel} />
      <TagFilter ariaLabel="Task tag filter" value={scopedTaskListFilters.tag} onChange={(value) => update(setScopedTaskListFilters, 'tag', value)} />
      <ConfigSelectFilter label="Sort" ariaLabel="Task sort" value={scopedTaskListFilters.sort} onChange={(value) => update(setScopedTaskListFilters, 'sort', value)} options={objectListSortOptionsForKind('task')} />
      <SortDirectionFilter ariaLabel="Task sort direction" value={scopedTaskListFilters.direction} onChange={(value) => update(setScopedTaskListFilters, 'direction', value)} />
    </div>
  )

  const recordedObjectControlsByKind = Object.fromEntries(recordedObjectFilterConfigs.map((config) => {
    const state = objectFilterStates[config.kind]
    const label = objectListMainFilterLabel(config.kind)
    return [config.kind, (
      <RecordedObjectControls
        key={config.kind}
        label={label}
        kind={config.kind}
        filters={state.filters}
        setFilters={state.set}
        listProjectOptions={listProjectOptions}
        listPersonOptions={listPersonOptions}
        projectSelectLabel={projectSelectLabel}
        personLabel={personLabel}
      />
    )]
  })) as Record<RecordedObjectFilterKind, ReactNode>

  const peopleControls = (
    <div className="object-list-controls" role="group" aria-label={objectListMainFilterGroupLabel('person')}>
      <ArchiveFilter value={peopleFilterState.filters.archive} ariaLabel="People archive filter" onChange={(value) => update(peopleFilterState.set, 'archive', value)} />
      <BooleanPresenceFilterControls kind="person" ariaPrefix="People" filters={peopleFilterState.filters} setFilter={(key, value) => update(peopleFilterState.set, key, value)} />
      <ConfigSelectFilter label="Sort" ariaLabel="People sort" value={peopleFilterState.filters.sort} onChange={(value) => update(peopleFilterState.set, 'sort', value)} options={objectListSortOptionsForKind('person')} />
      <SortDirectionFilter ariaLabel="People sort direction" value={peopleFilterState.filters.direction} onChange={(value) => update(peopleFilterState.set, 'direction', value)} />
    </div>
  )

  const projectControls = (
    <div className="object-list-controls" role="group" aria-label={objectListMainFilterGroupLabel('project')}>
      <ArchiveFilter value={projectFilterState.filters.archive} ariaLabel="Project archive filter" onChange={(value) => update(projectFilterState.set, 'archive', value)} />
      <SelectFilter label="Member/owner" ariaLabel="Project member participant owner filter" value={projectFilterState.filters.personId} onChange={(value) => update(projectFilterState.set, 'personId', value)} options={listPersonOptions} optionLabel={personLabel} />
      <BooleanPresenceFilterControls kind="project" ariaPrefix="Project" filters={projectFilterState.filters} setFilter={(key, value) => update(projectFilterState.set, key, value)} />
      <ConfigSelectFilter label="Pinned" ariaLabel="Project pinned filter" value={projectFilterState.filters.pinned} onChange={(value) => update(projectFilterState.set, 'pinned', value)} options={pinnedFilterOptions} />
      <ConfigSelectFilter label="Sort" ariaLabel="Project sort" value={projectFilterState.filters.sort} onChange={(value) => update(projectFilterState.set, 'sort', value)} options={objectListSortOptionsForKind('project')} />
      <SortDirectionFilter ariaLabel="Project sort direction" value={projectFilterState.filters.direction} onChange={(value) => update(projectFilterState.set, 'direction', value)} />
    </div>
  )

  const noteControls = (
    <div className="object-list-controls" role="group" aria-label={objectListMainFilterGroupLabel('note')}>
      <ArchiveFilter value={noteFilterState.filters.archive} ariaLabel="Note archive filter" onChange={(value) => update(noteFilterState.set, 'archive', value)} />
      <NoteReferenceFilterControls ariaPrefix="Note" filters={noteFilterState.filters} setFilter={(key, value) => update(noteFilterState.set, key, value)} listProjectOptions={listProjectOptions} listTaskOptions={listTaskOptions} listPersonOptions={listPersonOptions} listTranscriptOptions={listTranscriptOptions} projectSelectLabel={projectSelectLabel} taskSelectLabel={taskSelectLabel} personLabel={personLabel} transcriptSelectLabel={transcriptSelectLabel} />
      <NoteUpdatedDateFilterControls ariaPrefix="Note" filters={noteFilterState.filters} setFilter={(key, value) => update(noteFilterState.set, key, value)} />
      <TagFilter ariaLabel="Note tag filter" value={noteFilterState.filters.tag} onChange={(value) => update(noteFilterState.set, 'tag', value)} />
      <ConfigSelectFilter label="Sort" ariaLabel="Note sort" value={noteFilterState.filters.sort} onChange={(value) => update(noteFilterState.set, 'sort', value)} options={objectListSortOptionsForKind('note')} />
      <SortDirectionFilter ariaLabel="Note sort direction" value={noteFilterState.filters.direction} onChange={(value) => update(noteFilterState.set, 'direction', value)} />
    </div>
  )

  const sourceControls = (
    <div className="object-list-controls" role="group" aria-label={objectListMainFilterGroupLabel('source')}>
      <ArchiveFilter value={sourceFilterState.filters.archive} ariaLabel="Source archive filter" onChange={(value) => update(sourceFilterState.set, 'archive', value)} />
      <ConfigSelectFilter label="Type" ariaLabel="Source type filter" value={sourceFilterState.filters.mediaType} onChange={(value) => update(sourceFilterState.set, 'mediaType', value)} options={sourceTypeFilterChoices} />
      <ConfigSelectFilter label="From" ariaLabel="Source origin filter" value={sourceFilterState.filters.fromChats} onChange={(value) => update(sourceFilterState.set, 'fromChats', value)} options={sourceOriginFilterChoices} />
      <ConfigSelectFilter label="Sort" ariaLabel="Source sort" value={sourceFilterState.filters.sort} onChange={(value) => update(sourceFilterState.set, 'sort', value)} options={objectListSortOptionsForKind('source')} />
      <SortDirectionFilter ariaLabel="Source sort direction" value={sourceFilterState.filters.direction} onChange={(value) => update(sourceFilterState.set, 'direction', value)} />
    </div>
  )

  const archiveOnlyControls = (kind: ObjectKind) => {
    const state = objectFilterStates[kind] as SortableArchiveState
    const label = objectListMainFilterLabel(kind)
    const sortOptions = objectListSortChoicesForKind(kind)
    return (
      <div className="object-list-controls" role="group" aria-label={objectListMainFilterGroupLabel(kind)}>
        <ArchiveFilter value={state.filters.archive} ariaLabel={`${label} archive filter`} onChange={(value) => update(state.set, 'archive', value)} />
        {sortOptions.length > 0 ? (
          <>
            <ConfigSelectFilter label="Sort" ariaLabel={`${label} sort`} value={state.filters.sort} onChange={(value) => update(state.set, 'sort', value)} options={sortOptions} />
            <SortDirectionFilter ariaLabel={`${label} sort direction`} value={state.filters.direction} onChange={(value) => update(state.set, 'direction', value)} />
          </>
        ) : null}
      </div>
    )
  }

  // The control id is not a kind, so these cases are not per-kind branches.
  function controlsForMainFilter(control: ObjectListMainFilterControlId, kind: ObjectKind): ReactNode {
    switch (control) {
      case 'task': return taskControls
      case 'recorded': return recordedObjectControlsByKind[kind as RecordedObjectFilterKind]
      case 'person': return peopleControls
      case 'project': return projectControls
      case 'note': return noteControls
      case 'source': return sourceControls
      case 'archive': return archiveOnlyControls(kind)
    }
  }

  const mainObjectControlsByKind = Object.fromEntries(objectListMainFilterControlConfigs.map((config) => [
    config.kind,
    controlsForMainFilter(config.control, config.kind),
  ])) as Record<ObjectKind, ReactNode>

  const toggleGlobalSearchKind = (kind: WorkspaceSearchKind) => {
    setGlobalSearchFilters((current) => {
      const kinds = current.kinds.includes(kind)
        ? current.kinds.filter((item) => item !== kind)
        : [...current.kinds, kind]
      return { ...current, kinds }
    })
  }

  const searchControls = (
    <div className="search-filter-controls" role="group" aria-label="Search filters">
      <div className="search-kind-filter" role="group" aria-label="Search object types">
        {globalSearchKindOptions().map((option) => (
          <CheckboxInput
            controlClassName="search-kind-filter-option"
            key={option.kind}
            label={`Search ${option.label}`}
            checked={globalSearchFilters.kinds.includes(option.kind)}
            onChange={() => toggleGlobalSearchKind(option.kind)}
          >
            {option.label}
          </CheckboxInput>
        ))}
      </div>
      <div className="search-filter-sort-row">
        <ArchiveFilter value={globalSearchFilters.archive} ariaLabel="Search archive filter" onChange={(value) => update(setGlobalSearchFilters, 'archive', value)} />
        <ConfigSelectFilter label="Sort" ariaLabel="Search sort" value={globalSearchFilters.sort} onChange={(value) => update(setGlobalSearchFilters, 'sort', value)} options={searchSortOptions} />
        <ConfigSelectFilter label="" ariaLabel="Search sort direction" value={globalSearchFilters.direction} onChange={(value) => update(setGlobalSearchFilters, 'direction', value)} options={sortDirectionOptions} className="search-direction-filter" />
      </div>
    </div>
  )

  const relatedParentKind = currentPopover.scope === 'related' ? currentPopover.parentKind : undefined
  const relatedParentId = currentPopover.scope === 'related' ? currentPopover.parentId : undefined
  const relatedRecord = relatedParentKind && relatedParentId && currentPopover.kind !== 'search'
    ? relatedFilters.get(relatedParentKind, currentPopover.kind)
    : undefined
  const relatedControls = relatedParentKind && currentPopover.kind !== 'search'
    ? relatedControlsFor(relatedParentKind, currentPopover.kind)
    : []
  const updateRelated = (patch: RelatedListFilterState) => {
    if (!relatedParentKind || !relatedParentId || currentPopover.kind === 'search') return
    relatedFilters.set(relatedParentKind, currentPopover.kind, patchRelatedFilterState(relatedParentId, patch))
  }
  const relatedFilterContext: RelatedFilterControlContext = {
    relatedControls, relatedRecord, relatedParentId, updateRelated,
    taskListProjectOptions, taskListAssigneeOptions, listPersonOptions, listProjectOptions, listTaskOptions, listTranscriptOptions,
    projectSelectLabel, personLabel, teamLabel, taskSelectLabel, transcriptSelectLabel, taskListProjectLabel,
  }
  const mainObjectControls = currentPopover.scope === 'main' && isObjectKind(currentPopover.kind)
    ? objectListMainFilterControlId(currentPopover.kind)
      ? mainObjectControlsByKind[currentPopover.kind]
      : undefined
    : undefined
  const hasMainObjectFilters = Boolean(mainObjectControls)
  const hasSearchFilters = currentPopover.kind === 'search' && currentPopover.scope === 'main'
  const hasRelatedFilters = currentPopover.scope === 'related' && relatedControls.length > 0
  const relatedObjectControls = hasRelatedFilters && currentPopover.kind !== 'search'
    ? relatedFilterControlsFor(currentPopover.kind)?.(relatedFilterContext)
    : undefined
  const hasFilters = hasMainObjectFilters || hasSearchFilters || hasRelatedFilters
  const mainObjectFilterKind = currentPopover.scope === 'main' && isObjectKind(currentPopover.kind)
    ? currentPopover.kind
    : undefined
  const mainObjectFilterEntry = mainObjectFilterKind
    ? objectFilterStates[mainObjectFilterKind]
    : undefined
  const filtersActive = mainObjectFilterEntry && mainObjectFilterKind
    ? objectListFiltersAreActive(mainObjectFilterKind, mainObjectFilterEntry.filters as never)
    : hasSearchFilters
      ? objectSearchFiltersAreActive(globalSearchFilters, defaultGlobalSearchFilters)
      : hasRelatedFilters && relatedRecord && relatedParentId && currentPopover.kind !== 'search'
        ? relatedFiltersAreActive(relatedRecord, relatedParentId, currentPopover.kind)
        : false
  const clearFilters = mainObjectFilterEntry && mainObjectFilterKind
    ? () => mainObjectFilterEntry.set(defaultObjectListFilters(mainObjectFilterKind) as never)
    : hasSearchFilters
      ? () => setGlobalSearchFilters(defaultGlobalSearchFilters)
      : hasRelatedFilters && relatedParentKind && relatedParentId && currentPopover.kind !== 'search'
        ? () => relatedFilters.set(relatedParentKind, currentPopover.kind as ObjectKind, resetRelatedFilterState(relatedParentId))
        : undefined
  return (
    <ObjectFilterPopover
      kind={currentPopover.kind}
      label={currentPopover.label}
      x={currentPopover.x}
      y={currentPopover.y}
      motionState={popoverPresence.state}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="list-filter-popover-header">
        <strong>Filters</strong>
        <button type="button" className="button-base button-icon-inline button-subtle button-x" aria-label="Close filters" data-tooltip="Close" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      {listOptionsError ? <EmptyState className="list-filter-empty">{listOptionsError}</EmptyState> : null}
      {mainObjectControls ?? (hasSearchFilters ? searchControls : relatedObjectControls ?? (
        <EmptyState className="list-filter-empty">No filters</EmptyState>
      ))}
      <TextButton
        className="button-subtle list-filter-clear"
        disabled={!hasFilters || !filtersActive}
        onClick={clearFilters}
      >
        Reset
      </TextButton>
    </ObjectFilterPopover>
  )
}
