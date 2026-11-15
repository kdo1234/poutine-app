import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import {
  defaultGlobalSearchFilters,
  type GlobalSearchFilters,
  type TaskListFilters,
} from '../domain/objectListConfig'
import { objectSearchFiltersAreActive } from '../domain/objectFilterModel'
import {
  defaultObjectListFilters,
  defaultObjectListFiltersByKind,
  defaultWorkspaceSearchState,
  objectListFilterKinds,
  objectListFiltersAreActive,
  type ObjectListFiltersByKind,
} from '../domain/objectListConfig'
import type { ObjectKind } from '../domain/types'
import type { WorkspaceSection } from '../app/types'

const defaultWorkspaceSearch = defaultWorkspaceSearchState() as Record<WorkspaceSection, string>

function objectListFilterSetter<K extends ObjectKind>(
  kind: K,
  setObjectListFiltersByKind: Dispatch<SetStateAction<ObjectListFiltersByKind>>,
) {
  return (action: SetStateAction<ObjectListFiltersByKind[K]>) => {
    setObjectListFiltersByKind((current) => {
      const previous = current[kind]
      const next = typeof action === 'function'
        ? action(previous)
        : action
      return next === previous ? current : { ...current, [kind]: next }
    })
  }
}

function objectListFiltersAreActiveCheck<K extends ObjectKind>(kind: K, filters: ObjectListFiltersByKind[K]) {
  return (nextFilters: ObjectListFiltersByKind[K] = filters) => {
    return objectListFiltersAreActive(kind, nextFilters)
  }
}

type ObjectListFilterSetter<K extends ObjectKind> = Dispatch<SetStateAction<ObjectListFiltersByKind[K]>>

function objectListFilterSettersByKind(
  setObjectListFiltersByKind: Dispatch<SetStateAction<ObjectListFiltersByKind>>,
) {
  return Object.fromEntries(
    objectListFilterKinds.map((kind) => [kind, objectListFilterSetter(kind, setObjectListFiltersByKind)]),
  ) as { [K in ObjectKind]: ObjectListFilterSetter<K> }
}

function objectListFilterActiveChecksByKind(filtersByKind: ObjectListFiltersByKind) {
  return Object.fromEntries(
    objectListFilterKinds.map((kind) => [kind, objectListFiltersAreActiveCheck(kind, filtersByKind[kind] as never)]),
  ) as { [K in ObjectKind]: (nextFilters?: ObjectListFiltersByKind[K]) => boolean }
}

export function useListFilters() {
  const [workspaceSearch, setWorkspaceSearch] = useState<Record<WorkspaceSection, string>>(defaultWorkspaceSearch)
  const [objectListFiltersByKind, setObjectListFiltersByKind] = useState<ObjectListFiltersByKind>(() => defaultObjectListFiltersByKind())
  const [taskListSearchByKey, setTaskListSearchByKey] = useState<Record<string, string>>({})
  const [scopedTaskFiltersByKey, setScopedTaskFiltersByKey] = useState<Record<string, TaskListFilters>>({})
  // A list panel instance's own filters and selected row, by its state key (APP-2,
  // src/app/listPanelInstances.ts); its search is in the per-key search map above.
  const [scopedObjectListFiltersByKey, setScopedObjectListFiltersByKey] = useState<Record<string, ObjectListFiltersByKind[ObjectKind]>>({})
  const [listSelectionByKey, setListSelectionByKey] = useState<Record<string, string>>({})
  // A search list panel instance's own filters, by its state key (APP-2).
  const [scopedSearchFiltersByKey, setScopedSearchFiltersByKey] = useState<Record<string, GlobalSearchFilters>>({})
  const [globalSearchDraft, setGlobalSearchDraft] = useState('')
  const [globalSearchQuery, setGlobalSearchQuery] = useState('')
  const [globalSearchFilters, setGlobalSearchFilters] = useState<GlobalSearchFilters>(defaultGlobalSearchFilters)

  const objectListFilterSetters = useMemo(() => objectListFilterSettersByKind(setObjectListFiltersByKind), [])
  const setObjectListFiltersForKind = useCallback(<K extends ObjectKind>(
    kind: K,
    action: SetStateAction<ObjectListFiltersByKind[K]>,
  ) => {
    objectListFilterSetter(kind, setObjectListFiltersByKind)(action)
  }, [])
  const taskListSearchForKey = useCallback((key: string) => taskListSearchByKey[key] ?? '', [taskListSearchByKey])
  const setTaskListSearchForKey = useCallback((key: string, value: string) => {
    setTaskListSearchByKey((current) => current[key] === value ? current : { ...current, [key]: value })
  }, [])
  const scopedTaskFiltersForKey = useCallback((key: string) => scopedTaskFiltersByKey[key] ?? defaultObjectListFilters('task'), [scopedTaskFiltersByKey])
  const setScopedTaskFiltersForKey = useCallback((key: string, action: SetStateAction<TaskListFilters>) => {
    setScopedTaskFiltersByKey((current) => {
      const previous = current[key] ?? defaultObjectListFilters('task')
      const next = typeof action === 'function' ? action(previous) : action
      return next === previous ? current : { ...current, [key]: next }
    })
  }, [])
  const scopedTaskFiltersAreActiveForKey = useCallback((key: string) => {
    return objectListFiltersAreActive('task', scopedTaskFiltersByKey[key] ?? defaultObjectListFilters('task'))
  }, [scopedTaskFiltersByKey])
  const scopedObjectListFiltersForKey = useCallback(<K extends ObjectKind>(kind: K, key: string): ObjectListFiltersByKind[K] => (
    (scopedObjectListFiltersByKey[key] as ObjectListFiltersByKind[K] | undefined) ?? defaultObjectListFilters(kind)
  ), [scopedObjectListFiltersByKey])
  const setScopedObjectListFiltersForKey = useCallback(<K extends ObjectKind>(kind: K, key: string, action: SetStateAction<ObjectListFiltersByKind[K]>) => {
    setScopedObjectListFiltersByKey((current) => {
      const previous = (current[key] as ObjectListFiltersByKind[K] | undefined) ?? defaultObjectListFilters(kind)
      const next = typeof action === 'function' ? action(previous) : action
      return next === previous ? current : { ...current, [key]: next }
    })
  }, [])
  const scopedObjectListFiltersAreActiveForKey = useCallback((kind: ObjectKind, key: string) => {
    return objectListFiltersAreActive(kind, (scopedObjectListFiltersByKey[key] as never) ?? defaultObjectListFilters(kind))
  }, [scopedObjectListFiltersByKey])
  const listSelectionForKey = useCallback((key: string) => listSelectionByKey[key] ?? '', [listSelectionByKey])
  const setListSelectionForKey = useCallback((key: string, id: string) => {
    setListSelectionByKey((current) => current[key] === id ? current : { ...current, [key]: id })
  }, [])
  const scopedSearchFiltersForKey = useCallback((key: string) => scopedSearchFiltersByKey[key] ?? defaultGlobalSearchFilters, [scopedSearchFiltersByKey])
  const setScopedSearchFiltersForKey = useCallback((key: string, action: SetStateAction<GlobalSearchFilters>) => {
    setScopedSearchFiltersByKey((current) => {
      const previous = current[key] ?? defaultGlobalSearchFilters
      const next = typeof action === 'function' ? action(previous) : action
      return next === previous ? current : { ...current, [key]: next }
    })
  }, [])
  const scopedSearchFiltersAreActiveForKey = useCallback((key: string) => (
    objectSearchFiltersAreActive(scopedSearchFiltersByKey[key] ?? defaultGlobalSearchFilters, defaultGlobalSearchFilters)
  ), [scopedSearchFiltersByKey])
  const objectListFilterActiveChecks = useMemo(() => objectListFilterActiveChecksByKind(objectListFiltersByKind), [objectListFiltersByKind])
  const globalSearchFiltersAreActive = useCallback((filters = globalSearchFilters) => {
    return objectSearchFiltersAreActive(filters, defaultGlobalSearchFilters)
  }, [globalSearchFilters])

  const resetListFilters = useCallback(() => {
    setWorkspaceSearch(defaultWorkspaceSearch)
    setObjectListFiltersByKind(defaultObjectListFiltersByKind())
    setTaskListSearchByKey({})
    setScopedTaskFiltersByKey({})
    setScopedObjectListFiltersByKey({})
    setListSelectionByKey({})
    setScopedSearchFiltersByKey({})
    setGlobalSearchDraft('')
    setGlobalSearchQuery('')
    setGlobalSearchFilters(defaultGlobalSearchFilters)
  }, [])

  return useMemo(() => ({
    workspaceSearch,
    setWorkspaceSearch,
    objectListFiltersByKind,
    setObjectListFiltersByKind,
    setObjectListFiltersForKind,
    objectListFilterSetters,
    objectListFilterActiveChecks,
    taskListSearchByKey,
    taskListSearchForKey,
    setTaskListSearchForKey,
    scopedTaskFiltersByKey,
    scopedTaskFiltersForKey,
    setScopedTaskFiltersForKey,
    scopedTaskFiltersAreActiveForKey,
    scopedObjectListFiltersByKey,
    scopedObjectListFiltersForKey,
    setScopedObjectListFiltersForKey,
    scopedObjectListFiltersAreActiveForKey,
    listSelectionForKey,
    setListSelectionForKey,
    scopedSearchFiltersForKey,
    setScopedSearchFiltersForKey,
    scopedSearchFiltersAreActiveForKey,
    globalSearchDraft,
    setGlobalSearchDraft,
    globalSearchQuery,
    setGlobalSearchQuery,
    globalSearchFilters,
    setGlobalSearchFilters,
    globalSearchFiltersAreActive,
    resetListFilters,
  }), [
    workspaceSearch,
    objectListFiltersByKind,
    setObjectListFiltersForKind,
    objectListFilterSetters,
    objectListFilterActiveChecks,
    taskListSearchByKey,
    taskListSearchForKey,
    scopedTaskFiltersByKey,
    scopedTaskFiltersForKey,
    globalSearchDraft,
    globalSearchQuery,
    globalSearchFilters,
    scopedTaskFiltersAreActiveForKey,
    scopedObjectListFiltersByKey,
    scopedObjectListFiltersForKey,
    setScopedObjectListFiltersForKey,
    scopedObjectListFiltersAreActiveForKey,
    listSelectionForKey,
    setListSelectionForKey,
    scopedSearchFiltersForKey,
    setScopedSearchFiltersForKey,
    scopedSearchFiltersAreActiveForKey,
    setTaskListSearchForKey,
    setScopedTaskFiltersForKey,
    globalSearchFiltersAreActive,
    resetListFilters,
  ])
}
