import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { defaultGlobalSearchFilters, defaultObjectListFilters, objectListFilterKinds } from '../domain/objectListConfig'
import { useListFilters } from './useListFilters'

describe('useListFilters', () => {
  it('initializes object list filters from the shared object-list config', () => {
    const { result } = renderHook(() => useListFilters())

    for (const kind of objectListFilterKinds) {
      expect(result.current.objectListFiltersByKind[kind]).toBe(defaultObjectListFilters(kind))
    }
  })

  it('resets all object list filters through the shared defaults map', () => {
    const { result } = renderHook(() => useListFilters())

    act(() => {
      result.current.setObjectListFiltersForKind('note', (current) => ({ ...current, projectId: 'project_alpha' }))
      result.current.setObjectListFiltersForKind('project', (current) => ({ ...current, pinned: 'yes' }))
      result.current.setObjectListFiltersForKind('task', (current) => ({ ...current, status: 'done' }))
    })

    expect(result.current.objectListFiltersByKind.note.projectId).toBe('project_alpha')
    expect(result.current.objectListFiltersByKind.project.pinned).toBe('yes')
    expect(result.current.objectListFiltersByKind.task.status).toBe('done')

    act(() => {
      result.current.resetListFilters()
    })

    expect(result.current.objectListFiltersByKind.note).toBe(defaultObjectListFilters('note'))
    expect(result.current.objectListFiltersByKind.project).toBe(defaultObjectListFilters('project'))
    expect(result.current.objectListFiltersByKind.task).toBe(defaultObjectListFilters('task'))
  })

  it('keeps panel-keyed task filters separate from the main task list filters', () => {
    const { result } = renderHook(() => useListFilters())

    act(() => {
      result.current.setObjectListFiltersForKind('task', (current) => ({ ...current, status: 'done' }))
      result.current.setScopedTaskFiltersForKey('tasks:panel:a', (current) => ({ ...current, status: 'open' }))
    })

    expect(result.current.objectListFiltersByKind.task.status).toBe('done')
    expect(result.current.scopedTaskFiltersForKey('tasks:panel:a').status).toBe('open')
    expect(result.current.scopedTaskFiltersForKey('tasks:panel:b')).toBe(defaultObjectListFilters('task'))
    expect(result.current.objectListFilterActiveChecks.task()).toBe(true)
    expect(result.current.scopedTaskFiltersAreActiveForKey('tasks:panel:a')).toBe(true)

    act(() => {
      result.current.resetListFilters()
    })

    expect(result.current.objectListFiltersByKind.task).toBe(defaultObjectListFilters('task'))
    expect(result.current.scopedTaskFiltersForKey('tasks:panel:a')).toBe(defaultObjectListFilters('task'))
    expect(result.current.objectListFilterActiveChecks.task()).toBe(false)
  })

  it('keeps each list panel instance\'s filters, search and selection under its own key (APP-2)', () => {
    const { result } = renderHook(() => useListFilters())

    act(() => {
      result.current.setScopedObjectListFiltersForKey('project', 'main:list:projects:2', (current) => ({ ...current, pinned: 'yes' }))
      result.current.setTaskListSearchForKey('main:list:projects:2', 'alpha')
      result.current.setListSelectionForKey('main:list:projects:2', 'project_alpha')
    })

    expect(result.current.scopedObjectListFiltersForKey('project', 'main:list:projects:2').pinned).toBe('yes')
    expect(result.current.scopedObjectListFiltersForKey('project', 'main:list:projects:3')).toBe(defaultObjectListFilters('project'))
    expect(result.current.objectListFiltersByKind.project).toBe(defaultObjectListFilters('project'))
    expect(result.current.scopedObjectListFiltersAreActiveForKey('project', 'main:list:projects:2')).toBe(true)
    expect(result.current.scopedObjectListFiltersAreActiveForKey('project', 'main:list:projects:3')).toBe(false)
    expect(result.current.taskListSearchForKey('main:list:projects:3')).toBe('')
    expect(result.current.listSelectionForKey('main:list:projects:2')).toBe('project_alpha')
    expect(result.current.listSelectionForKey('main:list:projects:3')).toBe('')

    act(() => {
      result.current.resetListFilters()
    })

    expect(result.current.scopedObjectListFiltersForKey('project', 'main:list:projects:2')).toBe(defaultObjectListFilters('project'))
    expect(result.current.listSelectionForKey('main:list:projects:2')).toBe('')
  })

  it('keeps a search list panel instance\'s filters under its own key, apart from the shared search (APP-2)', () => {
    const { result } = renderHook(() => useListFilters())

    act(() => { result.current.setScopedSearchFiltersForKey('main:list:search:2', (current) => ({ ...current, archive: 'archived' })) })

    expect(result.current.scopedSearchFiltersForKey('main:list:search:2').archive).toBe('archived')
    expect(result.current.scopedSearchFiltersAreActiveForKey('main:list:search:2')).toBe(true)
    expect(result.current.scopedSearchFiltersForKey('main:list:search:3')).toBe(defaultGlobalSearchFilters)
    expect(result.current.globalSearchFilters).toBe(defaultGlobalSearchFilters)
    act(() => { result.current.resetListFilters() })
    expect(result.current.scopedSearchFiltersAreActiveForKey('main:list:search:2')).toBe(false)
  })
})
