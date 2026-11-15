import { describe, expect, it } from 'vitest'

import { formatTaskRecurrence, nextRecurrenceDate, parseTaskRecurrence, validateTaskRecurrence } from './taskRecurrence'

describe('parseTaskRecurrence', () => {
  it('parses daily', () => {
    expect(parseTaskRecurrence('daily')).toEqual({ freq: 'daily' })
    expect(parseTaskRecurrence('  DAILY  ')).toEqual({ freq: 'daily' })
  })

  it('parses weekly day lists with names and numbers', () => {
    expect(parseTaskRecurrence('weekly:mon,wed,fri')).toEqual({ freq: 'weekly', days: [1, 3, 5] })
    expect(parseTaskRecurrence('weekly:0,6')).toEqual({ freq: 'weekly', days: [0, 6] })
    expect(parseTaskRecurrence('weekly:sunday')).toEqual({ freq: 'weekly', days: [0] })
    expect(parseTaskRecurrence('weekly:fri,mon')).toEqual({ freq: 'weekly', days: [1, 5] })
  })

  it('parses monthly day', () => {
    expect(parseTaskRecurrence('monthly:15')).toEqual({ freq: 'monthly', day: 15 })
    expect(parseTaskRecurrence('monthly:31')).toEqual({ freq: 'monthly', day: 31 })
    // No separate last-day form: day 31 is the last day of every month.
    expect(parseTaskRecurrence('monthly:last')).toBeNull()
  })

  it('parses weekdays, every N days and yearly (FR25)', () => {
    expect(parseTaskRecurrence('weekdays')).toEqual({ freq: 'weekdays' })
    expect(parseTaskRecurrence('every:3')).toEqual({ freq: 'every', days: 3 })
    expect(parseTaskRecurrence('every:1')).toEqual({ freq: 'every', days: 1 })
    expect(parseTaskRecurrence('yearly')).toEqual({ freq: 'yearly' })
    expect(parseTaskRecurrence('every:0')).toBeNull()
    expect(parseTaskRecurrence('every:1000')).toBeNull()
    expect(parseTaskRecurrence('monthly:last:2')).toBeNull()
  })

  it('rejects invalid rules', () => {
    expect(parseTaskRecurrence('')).toBeNull()
    expect(parseTaskRecurrence('hourly')).toBeNull()
    expect(parseTaskRecurrence('weekly:')).toBeNull()
    expect(parseTaskRecurrence('weekly:xyz')).toBeNull()
    expect(parseTaskRecurrence('weekly:8')).toBeNull()
    expect(parseTaskRecurrence('monthly:0')).toBeNull()
    expect(parseTaskRecurrence('monthly:32')).toBeNull()
    expect(parseTaskRecurrence('monthly:15:2')).toBeNull()
    expect(parseTaskRecurrence('daily:1')).toBeNull()
  })
})

describe('formatTaskRecurrence', () => {
  it('round-trips through parse', () => {
    for (const text of ['daily', 'weekdays', 'weekly:mon,wed,fri', 'weekly:sun', 'monthly:15', 'monthly:31', 'every:3', 'yearly']) {
      const rule = parseTaskRecurrence(text)
      expect(rule).not.toBeNull()
      expect(formatTaskRecurrence(rule!)).toBe(text)
    }
  })
})

describe('validateTaskRecurrence', () => {
  it('accepts empty and valid values', () => {
    expect(validateTaskRecurrence('')).toBe('')
    expect(validateTaskRecurrence('daily')).toBe('')
    expect(validateTaskRecurrence('weekly:tue')).toBe('')
    expect(validateTaskRecurrence('yearly')).toBe('')
    expect(validateTaskRecurrence('weekdays')).toBe('')
    expect(validateTaskRecurrence('every:14')).toBe('')
    expect(validateTaskRecurrence('monthly:last')).not.toBe('')
  })

  it('reports invalid values', () => {
    expect(validateTaskRecurrence('hourly')).toContain('Recurrence is invalid: "hourly"')
    // FR24: a word that merely starts with a day name is no day.
    expect(validateTaskRecurrence('weekly:monkey')).toContain('Recurrence is invalid')
    expect(parseTaskRecurrence('weekly:monday,THU')).toEqual({ freq: 'weekly', days: [1, 4] })
  })
})

describe('nextRecurrenceDate', () => {
  it('advances daily rules by one day', () => {
    expect(nextRecurrenceDate({ freq: 'daily' }, '2026-07-06')).toBe('2026-07-07')
    expect(nextRecurrenceDate({ freq: 'daily' }, '2026-12-31')).toBe('2027-01-01')
  })

  it('finds the next listed weekday strictly after the date', () => {
    // 2026-07-06 is a Monday.
    expect(nextRecurrenceDate({ freq: 'weekly', days: [1] }, '2026-07-06')).toBe('2026-07-13')
    expect(nextRecurrenceDate({ freq: 'weekly', days: [1, 3] }, '2026-07-06')).toBe('2026-07-08')
    expect(nextRecurrenceDate({ freq: 'weekly', days: [0] }, '2026-07-06')).toBe('2026-07-12')
  })

  it('advances monthly rules within and across months', () => {
    expect(nextRecurrenceDate({ freq: 'monthly', day: 15 }, '2026-07-06')).toBe('2026-07-15')
    expect(nextRecurrenceDate({ freq: 'monthly', day: 15 }, '2026-07-15')).toBe('2026-08-15')
    expect(nextRecurrenceDate({ freq: 'monthly', day: 15 }, '2026-07-20')).toBe('2026-08-15')
  })

  it('clamps monthly day 31 to the end of shorter months', () => {
    expect(nextRecurrenceDate({ freq: 'monthly', day: 31 }, '2026-08-31')).toBe('2026-09-30')
    expect(nextRecurrenceDate({ freq: 'monthly', day: 31 }, '2026-01-31')).toBe('2026-02-28')
    expect(nextRecurrenceDate({ freq: 'monthly', day: 31 }, '2028-01-31')).toBe('2028-02-29')
  })

  it('handles year boundaries for monthly rules', () => {
    expect(nextRecurrenceDate({ freq: 'monthly', day: 1 }, '2026-12-15')).toBe('2027-01-01')
  })

  it('steps weekdays, every N days, the last day of the month and yearly (FR25)', () => {
    // 2026-07-06 is a Monday. Friday's next weekday is the following Monday.
    expect(nextRecurrenceDate({ freq: 'weekdays' }, '2026-07-06')).toBe('2026-07-07')
    expect(nextRecurrenceDate({ freq: 'weekdays' }, '2026-07-10')).toBe('2026-07-13')
    expect(nextRecurrenceDate({ freq: 'every', days: 3 }, '2026-07-06')).toBe('2026-07-09')
    // Day 31 is the last day of every month: a day the month lacks lands on its last day.
    expect(nextRecurrenceDate({ freq: 'monthly', day: 31 }, '2026-07-06')).toBe('2026-07-31')
    expect(nextRecurrenceDate({ freq: 'monthly', day: 31 }, '2026-07-31')).toBe('2026-08-31')
    expect(nextRecurrenceDate({ freq: 'monthly', day: 31 }, '2026-01-31')).toBe('2026-02-28')
    expect(nextRecurrenceDate({ freq: 'monthly', day: 31 }, '2026-02-28')).toBe('2026-03-31')
    expect(nextRecurrenceDate({ freq: 'yearly' }, '2026-07-06')).toBe('2027-07-06')
    expect(nextRecurrenceDate({ freq: 'yearly' }, '2024-02-29')).toBe('2025-02-28')
    expect(nextRecurrenceDate({ freq: 'yearly' }, '2028-02-29')).toBe('2029-02-28')
  })
})
