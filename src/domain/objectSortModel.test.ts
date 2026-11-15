import { describe, expect, it } from 'vitest'
import { applySortDirection, compareBooleanFirst, comparePinnedFirst } from './objectSortModel'

describe('ObjectSortModel', () => {
  it('applies sort direction to a comparator result', () => {
    expect(applySortDirection(3, 'asc')).toBe(3)
    expect(applySortDirection(3, 'desc')).toBe(-3)
  })

  it('sorts pinned records first', () => {
    expect([{ id: 'plain' }, { id: 'pinned', pinned: true }].sort(comparePinnedFirst).map((item) => item.id)).toEqual(['pinned', 'plain'])
  })

  it('sorts truthy flags first', () => {
    expect(compareBooleanFirst(true, false)).toBe(-1)
    expect(compareBooleanFirst(false, true)).toBe(1)
    expect(compareBooleanFirst(false, undefined)).toBe(0)
  })
})
