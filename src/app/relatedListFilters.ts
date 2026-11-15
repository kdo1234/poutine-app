import { relatedObjectListFilterDefaults, type NoteListFilters, type ProjectListFilters } from '../domain/objectListConfig'
import type { TaskListFilters } from '../domain/taskListFilters'
import type { ObjectKind } from '../domain/types'

export type RelatedListFilterState = Record<string, unknown>

const FILTER_STATE_SUFFIX = '::filters'

export function relatedFilterStateKey(parentId: string) {
  return `${parentId}${FILTER_STATE_SUFFIX}`
}

export function relatedSearchValue(record: Record<string, string>, parentId: string) {
  return record[parentId] ?? ''
}

function relatedFilterState(record: Record<string, string>, parentId: string): RelatedListFilterState {
  const raw = record[relatedFilterStateKey(parentId)]
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as RelatedListFilterState : {}
  } catch {
    // best-effort: a stored filter that does not parse is empty
    return {}
  }
}

export function patchRelatedSearch(parentId: string, value: string) {
  return (current: Record<string, string>) => ({ ...current, [parentId]: value })
}

export function patchRelatedFilterState(parentId: string, patch: RelatedListFilterState) {
  return (current: Record<string, string>) => {
    const nextState = { ...relatedFilterState(current, parentId), ...patch }
    return { ...current, [relatedFilterStateKey(parentId)]: JSON.stringify(nextState) }
  }
}

export function resetRelatedFilterState(parentId: string) {
  return (current: Record<string, string>) => {
    const next = { ...current }
    delete next[relatedFilterStateKey(parentId)]
    return next
  }
}

export function relatedTaskListFilters(record: Record<string, string>, parentId: string): TaskListFilters {
  return {
    ...relatedObjectListFilterDefaults('task'),
    ...(relatedFilterState(record, parentId) as Partial<TaskListFilters>),
  }
}

export function relatedNoteListFilters(record: Record<string, string>, parentId: string): NoteListFilters {
  return {
    ...relatedObjectListFilterDefaults('note'),
    ...(relatedFilterState(record, parentId) as Partial<NoteListFilters>),
  }
}

export function relatedProjectListFilters(record: Record<string, string>, parentId: string): ProjectListFilters {
  return {
    ...relatedObjectListFilterDefaults('project'),
    ...(relatedFilterState(record, parentId) as Partial<ProjectListFilters>),
  }
}

export function relatedFiltersAreActive(record: Record<string, string>, parentId: string, relatedKind: ObjectKind): boolean {
  const state = relatedFilterState(record, parentId)
  const defaults = relatedObjectListFilterDefaults(relatedKind) as Record<string, unknown>
  return Object.entries(state).some(([key, value]) => defaults[key] !== value)
}
