import { describe, expect, it } from 'vitest'
import { calendarTruncationNote } from './calendarTruncationNote'

describe('calendarTruncationNote', () => {
  it('lists one, two or three kinds in prose', () => {
    expect(calendarTruncationNote(['task'])).toBe('Some tasks are not shown. This month has more than 1,000.')
    expect(calendarTruncationNote(['task', 'note'])).toBe('Some tasks and notes are not shown. This month has more than 1,000.')
    expect(calendarTruncationNote(['task', 'note', 'project'])).toBe('Some tasks, notes and projects are not shown. This month has more than 1,000.')
  })

  it('falls back to "items" with no kind and keeps an unknown kind as written', () => {
    expect(calendarTruncationNote([])).toContain('Some items are not shown')
    expect(calendarTruncationNote(['mystery'])).toContain('Some mystery are not shown')
  })
})
