import { describe, expect, it } from 'vitest'
import abbreviations from '../../shared/contracts/dates/abbreviations.json' with { type: 'json' }
import { dateKeywordAbbreviations, resolveTaskDueDateKeyword } from './slashDates'

describe('dateKeywordAbbreviations', () => {
  it('is the shared abbreviation table', () => {
    expect(dateKeywordAbbreviations).toEqual(abbreviations)
    expect(dateKeywordAbbreviations.tom).toBe('tomorrow')
    expect(dateKeywordAbbreviations.fri).toBe('friday')
  })
})

describe('resolveTaskDueDateKeyword', () => {
  const wednesday = new Date(2026, 4, 13, 9, 30)

  it('resolves relative task due date keywords using the local calendar date', () => {
    expect(resolveTaskDueDateKeyword('today', wednesday)).toBe('2026-05-13')
    expect(resolveTaskDueDateKeyword('tomorrow', wednesday)).toBe('2026-05-14')
    expect(resolveTaskDueDateKeyword('this week', wednesday)).toBe('2026-05-15')
  })

  it('resolves weekday names to the next matching local calendar date including today', () => {
    expect(resolveTaskDueDateKeyword('sunday', wednesday)).toBe('2026-05-17')
    expect(resolveTaskDueDateKeyword('monday', wednesday)).toBe('2026-05-18')
    expect(resolveTaskDueDateKeyword('tuesday', wednesday)).toBe('2026-05-19')
    expect(resolveTaskDueDateKeyword('wednesday', wednesday)).toBe('2026-05-13')
    expect(resolveTaskDueDateKeyword('thursday', wednesday)).toBe('2026-05-14')
    expect(resolveTaskDueDateKeyword('friday', wednesday)).toBe('2026-05-15')
    expect(resolveTaskDueDateKeyword('saturday', wednesday)).toBe('2026-05-16')
  })

  it('resolves common date abbreviations', () => {
    expect(resolveTaskDueDateKeyword('tod', wednesday)).toBe('2026-05-13')
    expect(resolveTaskDueDateKeyword('ton', wednesday)).toBe('2026-05-13')
    expect(resolveTaskDueDateKeyword('tou', wednesday)).toBe('2026-05-13')
    expect(resolveTaskDueDateKeyword('tow', wednesday)).toBe('2026-05-13')
    expect(resolveTaskDueDateKeyword('tom', wednesday)).toBe('2026-05-14')
    expect(resolveTaskDueDateKeyword('mon', wednesday)).toBe('2026-05-18')
    expect(resolveTaskDueDateKeyword('tues', wednesday)).toBe('2026-05-19')
    expect(resolveTaskDueDateKeyword('tue', wednesday)).toBe('2026-05-19')
    expect(resolveTaskDueDateKeyword('wed', wednesday)).toBe('2026-05-13')
    expect(resolveTaskDueDateKeyword('thu', wednesday)).toBe('2026-05-14')
    expect(resolveTaskDueDateKeyword('thurs', wednesday)).toBe('2026-05-14')
    expect(resolveTaskDueDateKeyword('fri', wednesday)).toBe('2026-05-15')
    expect(resolveTaskDueDateKeyword('sat', wednesday)).toBe('2026-05-16')
    expect(resolveTaskDueDateKeyword('sun', wednesday)).toBe('2026-05-17')
  })

  it('uses fuzzy matching for simple date keyword typos', () => {
    expect(resolveTaskDueDateKeyword('tommorow', wednesday)).toBe('2026-05-14')
    expect(resolveTaskDueDateKeyword('thurday', wednesday)).toBe('2026-05-14')
    expect(resolveTaskDueDateKeyword('frday', wednesday)).toBe('2026-05-15')
    expect(resolveTaskDueDateKeyword('mondy', wednesday)).toBe('2026-05-18')
  })

  it('keeps explicit and unknown values unchanged', () => {
    expect(resolveTaskDueDateKeyword('2026-05-20', wednesday)).toBe('2026-05-20')
    expect(resolveTaskDueDateKeyword('next sprint', wednesday)).toBe('next sprint')
    expect(resolveTaskDueDateKeyword('fun', wednesday)).toBe('fun')
  })
})
