import { describe, expect, it } from 'vitest'
import { daySummary } from './daySummary'

describe('daySummary', () => {
  it('joins the counts that are not zero and pluralises them', () => {
    expect(daySummary({ pages: 1, answers: 1, correct: 1, solved: 0 })).toBe('1 page · 1 answer (1 right)')
    expect(daySummary({ pages: 2, answers: 3, correct: 2, solved: 4 })).toBe('2 pages · 3 answers (2 right) · 4 solved')
  })

  it('says so when nothing happened', () => {
    expect(daySummary({ pages: 0, answers: 0, correct: 0, solved: 0 })).toBe('No activity')
  })
})
