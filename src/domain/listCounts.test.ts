import { describe, expect, it } from 'vitest'
import { countLabel, countLabelWithZero, linksHereLabel } from './listCounts'

describe('list count labels', () => {
  it('omits zero counts when requested', () => {
    expect(countLabel(0, 'task')).toBe('')
    expect(countLabel(1, 'task')).toBe('1 task')
    expect(countLabel(2, 'task')).toBe('2 tasks')
  })

  it('can include zero counts', () => {
    expect(countLabelWithZero(0, 'subtask')).toBe('0 subtasks')
    expect(countLabelWithZero(1, 'subtask')).toBe('1 subtask')
  })
})

describe('delete link warnings', () => {
  it('names dependents with the catalog plural', () => {
    expect(linksHereLabel([{ count: 3, singular: 'Note', plural: 'Notes' }])).toBe('3 notes link here')
    expect(linksHereLabel([{ count: 1, singular: 'Note', plural: 'Notes' }])).toBe('1 note links here')
    expect(linksHereLabel([{ count: 2, singular: 'Person', plural: 'People' }])).toBe('2 people link here')
    expect(linksHereLabel([
      { count: 1, singular: 'Task', plural: 'Tasks' },
      { count: 2, singular: 'Note', plural: 'Notes' },
      { count: 1, singular: 'Attachment', plural: 'Attachments' },
    ])).toBe('1 attachment, 2 notes, and 1 task link here')
    expect(linksHereLabel([])).toBe('')
    expect(linksHereLabel([{ count: 0, singular: 'Note', plural: 'Notes' }])).toBe('')
  })
})
