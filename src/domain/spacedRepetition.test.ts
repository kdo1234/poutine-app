import { describe, expect, it } from 'vitest'
import { addDaysToDateKey, isCardDue, reviewGradeForDigit, reviewGradeQuality, reviewGrades } from './spacedRepetition'
import { localDateKey } from './dateKeys'

describe('grade button mapping', () => {
  it('maps Again/Hard/Good/Easy to qualities 0/3/4/5', () => {
    expect(reviewGradeQuality).toEqual({ again: 0, hard: 3, good: 4, easy: 5 })
    expect(reviewGrades).toEqual(['again', 'hard', 'good', 'easy'])
  })

  it('maps keyboard digits 1-4 in button order', () => {
    expect(reviewGradeForDigit).toEqual({ 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' })
  })
})

describe('local date math', () => {
  it('formats local day keys and adds days deterministically across month and year ends', () => {
    expect(localDateKey(new Date(2026, 6, 7))).toBe('2026-07-07')
    expect(addDaysToDateKey('2026-07-07', 1)).toBe('2026-07-08')
    expect(addDaysToDateKey('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDaysToDateKey('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysToDateKey('2026-02-28', 6)).toBe('2026-03-06')
    expect(addDaysToDateKey('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDaysToDateKey('2026-07-07', 94)).toBe('2026-10-09')
    expect(addDaysToDateKey('not-a-date', 3)).toBe('not-a-date')
  })
})

describe('due checks', () => {
  it('treats past, today, and empty due dates as due; future and suspended as not due', () => {
    expect(isCardDue({ dueDate: '2026-07-06', suspended: false }, '2026-07-07')).toBe(true)
    expect(isCardDue({ dueDate: '2026-07-07', suspended: false }, '2026-07-07')).toBe(true)
    expect(isCardDue({ dueDate: '', suspended: false }, '2026-07-07')).toBe(true)
    expect(isCardDue({ dueDate: '2026-07-08', suspended: false }, '2026-07-07')).toBe(false)
    expect(isCardDue({ dueDate: '2026-07-01', suspended: true }, '2026-07-07')).toBe(false)
  })
})
