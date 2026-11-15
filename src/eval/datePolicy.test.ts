// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { normalizeDueDatePhrase } from './datePolicy'
import dueDateContract from '../../shared/contracts/dates/due-phrases.json' with { type: 'json' }
import fuzzyKeywords from '../../shared/contracts/dates/fuzzy-keywords.json' with { type: 'json' }
import { expandDateAbbreviations } from '../domain/slashDates'

describe('date policy', () => {
  it.each(dueDateContract.dueDateCases)('shared contract: $name', (item) => {
    const got = normalizeDueDatePhrase(item.phrase, item.currentDate)
    expect(got.dueDate).toBe((item as { dueDate?: string }).dueDate)
    expect(got.reason).toBe(item.reason)
  })

  it.each(fuzzyKeywords)('fuzzy keyword %s from the shared table is kept by expansion', (keyword) => {
    expect(expandDateAbbreviations(keyword)).toBe(keyword)
  })

  it.each([
    ['today', '2026-05-14'],
    ['EOD', '2026-05-14'],
    ['COB', '2026-05-14'],
    ['tomorrow', '2026-05-15'],
    ['this week', '2026-05-15'],
    ['end of this week', '2026-05-15'],
    ['by the end of the week', '2026-05-15'],
    ['next week', '2026-05-22'],
    ['by next week', '2026-05-22'],
    ['end of next week', '2026-05-22'],
    ['by Friday', '2026-05-15'],
    ['Friday of this week', '2026-05-15'],
    ['Thursday of this week', '2026-05-14'],
    ['next Friday', '2026-05-22'],
    ['Sunday next week', '2026-05-24'],
    ['Monday of next week', '2026-05-18'],
    ['this weekend', '2026-05-17'],
    ['next weekend', '2026-05-24'],
    ['early next week', '2026-05-18'],
    ['mid next week', '2026-05-20'],
    ['late next week', '2026-05-22'],
    ['in 2 days', '2026-05-16'],
    ['in 3 days', '2026-05-17'],
    ['in a week', '2026-05-21'],
    ['within a week', '2026-05-21'],
    ['on the 18th', '2026-05-18'],
    ['by the 20th', '2026-05-20'],
    ['on May 20', '2026-05-20'],
    ['by May 20', '2026-05-20'],
    ['end of this month', '2026-05-31'],
    ['by next month', '2026-06-30'],
  ])('normalizes %s from the policy anchor date', (phrase, dueDate) => {
    expect(normalizeDueDatePhrase(phrase, '2026-05-14').dueDate).toBe(dueDate)
  })

  it.each([
    // exact abbreviations
    ['tod', '2026-05-14'],
    ['tom', '2026-05-15'],
    ['fri', '2026-05-15'],
    ['mon', '2026-05-18'],
    ['by fri', '2026-05-15'],
    ['next fri', '2026-05-22'],
    ['fri of this week', '2026-05-15'],
    ['next tue', '2026-05-19'],
    // typos (fuzzy via Levenshtein)
    ['tommorow', '2026-05-15'],
    ['thurday', '2026-05-14'], // anchor is a Thursday, so "this thursday" is today
    ['frday', '2026-05-15'],
    ['by mondy', '2026-05-18'],
  ])('normalizes %s via abbreviation and fuzzy expansion', (phrase, dueDate) => {
    expect(normalizeDueDatePhrase(phrase, '2026-05-14').dueDate).toBe(dueDate)
  })

  it('treats vague urgency phrases as unresolved dates', () => {
    expect(normalizeDueDatePhrase('ASAP', '2026-05-14')).toEqual({ reason: 'vague timing' })
    expect(normalizeDueDatePhrase('next few days', '2026-05-14')).toEqual({ reason: 'vague timing' })
    expect(normalizeDueDatePhrase('end of sprint', '2026-05-14')).toEqual({ reason: 'vague timing' })
  })

  it('does not resolve standalone past day-of-month phrases', () => {
    expect(normalizeDueDatePhrase('on the 3rd', '2026-05-14')).toEqual({ reason: 'ambiguous day-of-month' })
  })

})
