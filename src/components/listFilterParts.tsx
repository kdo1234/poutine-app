import type { ReactNode } from 'react'
import { DateInput, SelectInput } from './FormAtoms'
import { TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE, TASK_ASSIGNEE_NONE_FILTER_VALUE } from '../domain/taskListFilters'
import { assigneeFilterOptionLabel } from '../app/teamReferences'
import { sortByText } from '../domain/appLocale'
import {
  archiveFilterOptions,
  booleanPresenceFilterOptions,
  objectListBooleanPresenceFiltersForKind,
  sortDirectionOptions,
  type ArchiveListFilter,
  type NoteListFilters,
  type SelectOption,
} from '../domain/objectListConfig'
import type { SortDirection } from '../domain/objectSortModel'
import type { ObjectKind } from '../domain/types'
import { TextInput } from './TextInput'
import { normalizedTags } from '../domain/taskNoteTags'

function FilterSelectControl<Value extends string>({ ariaLabel, value, onChange, children }: { ariaLabel: string; value: Value; onChange: (value: Value) => void; children: ReactNode }) {
  return (
    <SelectInput controlClassName="field-control text-input-control list-filter-select-control" label={ariaLabel} value={value} onChange={(next) => onChange(next as Value)}>
      {children}
    </SelectInput>
  )
}

export function ConfigSelectFilter<Value extends string>({ label, ariaLabel, value, onChange, options, className = '' }: {
  label: string
  ariaLabel: string
  value: Value
  onChange: (value: Value) => void
  options: readonly SelectOption<Value>[]
  className?: string
}) {
  return (
    <div className={`object-list-filter${className ? ` ${className}` : ''}`}>{label}
      <FilterSelectControl ariaLabel={ariaLabel} value={value} onChange={onChange}>
        {options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
      </FilterSelectControl>
    </div>
  )
}

export function BooleanFilter({ label, ariaLabel, value, onChange }: { label: string; ariaLabel: string; value: 'all' | 'yes'; onChange: (value: 'all' | 'yes') => void }) {
  return <ConfigSelectFilter label={label} ariaLabel={ariaLabel} value={value} onChange={onChange} options={booleanPresenceFilterOptions} />
}

export function BooleanPresenceFilterControls<T extends Record<string, unknown>>({ kind, ariaPrefix, filters, setFilter }: {
  kind: ObjectKind
  ariaPrefix: string
  filters: T
  setFilter: (key: keyof T, value: 'all' | 'yes') => void
}) {
  return objectListBooleanPresenceFiltersForKind(kind).map((config) => (
    <BooleanFilter
      key={config.key}
      label={config.label}
      ariaLabel={`${ariaPrefix} ${config.ariaLabelSuffix}`}
      value={(filters[config.key] as 'all' | 'yes' | undefined) ?? 'all'}
      onChange={(value) => setFilter(config.key, value)}
    />
  ))
}

export function TaskProjectFilter({ ariaLabel, value, onChange, taskListProjectOptions, taskListProjectLabel }: {
  ariaLabel: string
  value: string
  onChange: (value: string) => void
  taskListProjectOptions: string[]
  taskListProjectLabel: (id: string) => string
}) {
  return (
    <div className="object-list-filter">Project
      <FilterSelectControl ariaLabel={ariaLabel} value={value} onChange={onChange}>
        <option value="">Any</option>
        {sortByText(taskListProjectOptions, taskListProjectLabel).map((projectId) => <option value={projectId} key={projectId}>{taskListProjectLabel(projectId)}</option>)}
      </FilterSelectControl>
    </div>
  )
}

export function TaskAssigneeFilter({ ariaLabel, value, onChange, taskListAssigneeOptions, personLabel, teamLabel }: {
  ariaLabel: string
  value: string
  onChange: (value: string) => void
  taskListAssigneeOptions: string[]
  personLabel: (id: string) => string
  teamLabel?: (id: string) => string
}) {
  const assigneeLabel = (id: string) => assigneeFilterOptionLabel(id, personLabel, teamLabel ?? (() => ''))
  return (
    <div className="object-list-filter">Assignee
      <FilterSelectControl ariaLabel={ariaLabel} value={value} onChange={onChange}>
        <option value="">Any</option>
        <option value={TASK_ASSIGNEE_NONE_FILTER_VALUE}>None</option>
        <option value={TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE}>My teams</option>
        {sortByText(taskListAssigneeOptions, assigneeLabel).map((id) => <option value={id} key={id}>{assigneeLabel(id)}</option>)}
      </FilterSelectControl>
    </div>
  )
}

export function NoteReferenceFilterControls({ ariaPrefix, filters, setFilter, listProjectOptions, listTaskOptions, listPersonOptions, listTranscriptOptions, projectSelectLabel, taskSelectLabel, personLabel, transcriptSelectLabel }: {
  ariaPrefix: string
  filters: Pick<NoteListFilters, 'projectId' | 'taskId' | 'personId' | 'transcriptId'>
  setFilter: (key: 'projectId' | 'taskId' | 'personId' | 'transcriptId', value: string) => void
  listProjectOptions: string[]
  listTaskOptions: string[]
  listPersonOptions: string[]
  listTranscriptOptions: string[]
  projectSelectLabel: (id: string) => string
  taskSelectLabel: (id: string) => string
  personLabel: (id: string) => string
  transcriptSelectLabel: (id: string) => string
}) {
  return (
    <>
      <SelectFilter label="Project" ariaLabel={`${ariaPrefix} project filter`} value={filters.projectId} onChange={(value) => setFilter('projectId', value)} options={listProjectOptions} optionLabel={projectSelectLabel} />
      <SelectFilter label="Task" ariaLabel={`${ariaPrefix} task filter`} value={filters.taskId} onChange={(value) => setFilter('taskId', value)} options={listTaskOptions} optionLabel={taskSelectLabel} />
      <SelectFilter label="Person" ariaLabel={`${ariaPrefix} person filter`} value={filters.personId} onChange={(value) => setFilter('personId', value)} options={listPersonOptions} optionLabel={personLabel} />
      <SelectFilter label="Transcript" ariaLabel={`${ariaPrefix} transcript filter`} value={filters.transcriptId} onChange={(value) => setFilter('transcriptId', value)} options={listTranscriptOptions} optionLabel={transcriptSelectLabel} />
    </>
  )
}

export function NoteUpdatedDateFilterControls({ ariaPrefix, filters, setFilter }: {
  ariaPrefix: string
  filters: Pick<NoteListFilters, 'updatedFrom' | 'updatedTo'>
  setFilter: (key: 'updatedFrom' | 'updatedTo', value: string) => void
}) {
  return (
    <>
      <DateFilter label="Updated from" ariaLabel={`${ariaPrefix} updated from filter`} value={filters.updatedFrom} onChange={(value) => setFilter('updatedFrom', value)} />
      <DateFilter label="Updated to" ariaLabel={`${ariaPrefix} updated to filter`} value={filters.updatedTo} onChange={(value) => setFilter('updatedTo', value)} />
    </>
  )
}

export function SelectFilter({ label, ariaLabel, value, onChange, options, optionLabel }: { label: string; ariaLabel: string; value: string; onChange: (value: string) => void; options: string[]; optionLabel: (id: string) => string }) {
  return (
    <div className="object-list-filter">{label}
      <FilterSelectControl ariaLabel={ariaLabel} value={value} onChange={onChange}>
        <option value="">Any</option>
        {sortByText(options, optionLabel).map((id) => <option value={id} key={id}>{optionLabel(id)}</option>)}
      </FilterSelectControl>
    </div>
  )
}

export function DateFilter({ label, ariaLabel, value, onChange }: { label: string; ariaLabel: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="object-list-filter">{label}
      <DateInput controlClassName="field-control text-input-control date-picker-control list-filter-date-control" label={ariaLabel} value={value} onChange={onChange} />
    </div>
  )
}

/** One tag (case-insensitive, # optional): a tag pill in the list fills it; clearing it shows every tag. */
export function TagFilter({ ariaLabel, value, onChange }: { ariaLabel: string; value: string | undefined; onChange: (value: string) => void }) {
  return (
    <div className="object-list-filter">Tag
      <TextInput label={ariaLabel} placeholder="Any tag" value={value ?? ''} onChange={(next) => onChange(normalizedTags([next])[0] ?? '')} />
    </div>
  )
}

export function SortDirectionFilter({ ariaLabel, value, onChange }: { ariaLabel: string; value: SortDirection; onChange: (value: SortDirection) => void }) {
  return <ConfigSelectFilter label="Direction" ariaLabel={ariaLabel} value={value} onChange={onChange} options={sortDirectionOptions} />
}

/** `labelled` false drops the visible "Archive" word where the choices say it alone (the chat list's toolbar); the select keeps `ariaLabel`. */
export function ArchiveFilter({ value, onChange, ariaLabel = 'Archive filter', labelled = true }: { value: ArchiveListFilter; onChange: (value: ArchiveListFilter) => void; ariaLabel?: string; labelled?: boolean }) {
  return <ConfigSelectFilter label={labelled ? 'Archive' : ''} ariaLabel={ariaLabel} value={value} onChange={onChange} options={archiveFilterOptions} />
}
