import { describe, expect, it } from 'vitest'
import { arrayFilterChanged, filtersAreActive, objectSearchFiltersAreActive } from './objectFilterModel'

describe('ObjectFilterModel', () => {
  it('detects scalar filter changes against defaults', () => {
    const defaults = { sort: 'updated', direction: 'desc', projectId: '' }

    expect(filtersAreActive(defaults, defaults)).toBe(false)
    expect(filtersAreActive({ ...defaults, projectId: 'project_1' }, defaults)).toBe(true)
  })

  it('detects ordered array filter changes', () => {
    expect(arrayFilterChanged(['note', 'task'], ['note', 'task'])).toBe(false)
    expect(arrayFilterChanged(['task', 'note'], ['note', 'task'])).toBe(true)
    expect(arrayFilterChanged(['note'], ['note', 'task'])).toBe(true)
  })

  it('detects object search filter changes including kinds', () => {
    const defaults = { kinds: ['chat', 'person', 'project', 'task', 'note', 'transcript', 'paper', 'source'], sort: 'updated', direction: 'desc' }

    expect(objectSearchFiltersAreActive(defaults, defaults)).toBe(false)
    expect(objectSearchFiltersAreActive({ ...defaults, kinds: ['note'] }, defaults)).toBe(true)
    expect(objectSearchFiltersAreActive({ ...defaults, direction: 'asc' }, defaults)).toBe(true)
  })
})
