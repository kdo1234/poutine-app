import { describe, expect, it } from 'vitest'
import { createTask } from './markdown'
import { mergeTasks } from './mergeTasks'
import { normalizedTags, tagsPatch } from './taskNoteTags'

describe('task and note tags', () => {
  it('ignores a value that is not text', () => {
    expect(normalizedTags(['a', undefined, 3, ' #B ', null])).toEqual(['a', 'b'])
  })

  it('stores each tag once, in lower case, without its #', () => {
    expect(normalizedTags(['#Home', 'home', ' Garden ', '', '##work'])).toEqual(['home', 'garden', 'work'])
    expect(tagsPatch([])).toEqual({})
    expect(createTask('Buy milk', { tags: ['Shop', 'shop'] }).tags).toEqual(['shop'])
    expect(createTask('Buy milk')).not.toHaveProperty('tags')
  })

  it('keeps every merged task\'s tags on the survivor', () => {
    const now = '2026-10-31T00:00:00.000Z'
    const base = { createdAt: now, updatedAt: now }
    const merged = mergeTasks({
      tasks: [createTask('A', { id: 'task_a', tags: ['home'], ...base }), createTask('B', { id: 'task_b', tags: ['garden', 'home'], ...base })],
      allObjects: [],
      now,
    })
    expect(merged.survivor.tags).toEqual(['home', 'garden'])
  })
})
