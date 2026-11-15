import { describe, expect, it } from 'vitest'

import { zonedDateParts, zonedWallTime } from './dateKeys'
import { cronMatches, cronWhenLabel, formatCronPreset, isValidCronExpression, nextCronRun, parseCronExpression, parseCronPreset, previousCronRun, validateCronExpression } from './cron'
import { routineRunDecision } from './routineDue'

const local = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  new Date(year, month - 1, day, hour, minute)

describe('parseCronExpression', () => {
  it('parses a plain five-field expression', () => {
    const schedule = parseCronExpression('0 5 * * *')
    expect(schedule.minute.values).toEqual([0])
    expect(schedule.hour.values).toEqual([5])
    expect(schedule.dayOfMonth.wildcard).toBe(true)
    expect(schedule.month.wildcard).toBe(true)
    expect(schedule.dayOfWeek.wildcard).toBe(true)
  })

  it('parses ranges, lists, and steps', () => {
    const schedule = parseCronExpression('*/15 9-17 1,15 * mon-fri')
    expect(schedule.minute.values).toEqual([0, 15, 30, 45])
    expect(schedule.minute.wildcard).toBe(true)
    expect(schedule.hour.values).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect(schedule.dayOfMonth.values).toEqual([1, 15])
    expect(schedule.dayOfWeek.values).toEqual([1, 2, 3, 4, 5])
  })

  it('parses ranges with steps and open steps', () => {
    expect(parseCronExpression('1-10/3 * * * *').minute.values).toEqual([1, 4, 7, 10])
    expect(parseCronExpression('5/10 * * * *').minute.values).toEqual([5, 15, 25, 35, 45, 55])
  })

  it('parses month and day names case-insensitively', () => {
    const schedule = parseCronExpression('0 0 * JAN,jul SUN')
    expect(schedule.month.values).toEqual([1, 7])
    expect(schedule.dayOfWeek.values).toEqual([0])
  })

  it('normalizes day-of-week 7 to sunday', () => {
    expect(parseCronExpression('0 0 * * 7').dayOfWeek.values).toEqual([0])
    expect(parseCronExpression('0 0 * * 5-7').dayOfWeek.values).toEqual([0, 5, 6])
  })

  it('expands keywords', () => {
    expect(parseCronExpression('@daily').hour.values).toEqual([0])
    expect(parseCronExpression('@hourly').hour.wildcard).toBe(true)
    expect(parseCronExpression('@weekly').dayOfWeek.values).toEqual([0])
    expect(parseCronExpression('@monthly').dayOfMonth.values).toEqual([1])
    expect(parseCronExpression('@yearly').month.values).toEqual([1])
  })

  it('rejects invalid expressions', () => {
    expect(isValidCronExpression('')).toBe(false)
    expect(isValidCronExpression('* * * *')).toBe(false)
    expect(isValidCronExpression('* * * * * *')).toBe(false)
    expect(isValidCronExpression('60 * * * *')).toBe(false)
    expect(isValidCronExpression('* 24 * * *')).toBe(false)
    expect(isValidCronExpression('* * 0 * *')).toBe(false)
    expect(isValidCronExpression('* * 32 * *')).toBe(false)
    expect(isValidCronExpression('* * * 13 *')).toBe(false)
    expect(isValidCronExpression('* * * * 8')).toBe(false)
    expect(isValidCronExpression('@fortnightly')).toBe(false)
    expect(isValidCronExpression('5-1 * * * *')).toBe(false)
    expect(isValidCronExpression('*/0 * * * *')).toBe(false)
    expect(isValidCronExpression('a * * * *')).toBe(false)
    expect(isValidCronExpression('1,, * * * *')).toBe(false)
    expect(isValidCronExpression('1/2/3 * * * *')).toBe(false)
  })

  it('reports readable validation errors', () => {
    expect(validateCronExpression('0 5 * * *')).toBe('')
    expect(validateCronExpression('61 * * * *')).toContain('minute')
    expect(validateCronExpression('* * * *')).toContain('5 fields')
  })
})

describe('cronMatches', () => {
  it('matches minute and hour in local time', () => {
    const schedule = parseCronExpression('30 6 * * *')
    expect(cronMatches(schedule, local(2026, 7, 6, 6, 30))).toBe(true)
    expect(cronMatches(schedule, local(2026, 7, 6, 6, 31))).toBe(false)
    expect(cronMatches(schedule, local(2026, 7, 6, 7, 30))).toBe(false)
  })

  it('restricts by day-of-week only when day-of-month is a wildcard', () => {
    const schedule = parseCronExpression('0 9 * * mon')
    expect(cronMatches(schedule, local(2026, 7, 6, 9, 0))).toBe(true) // Monday
    expect(cronMatches(schedule, local(2026, 7, 7, 9, 0))).toBe(false) // Tuesday
  })

  it('restricts by day-of-month only when day-of-week is a wildcard', () => {
    const schedule = parseCronExpression('0 9 15 * *')
    expect(cronMatches(schedule, local(2026, 7, 15, 9, 0))).toBe(true)
    expect(cronMatches(schedule, local(2026, 7, 16, 9, 0))).toBe(false)
  })

  it('uses OR semantics when both day fields are restricted', () => {
    const schedule = parseCronExpression('0 9 15 * mon')
    expect(cronMatches(schedule, local(2026, 7, 15, 9, 0))).toBe(true) // 15th (a Wednesday)
    expect(cronMatches(schedule, local(2026, 7, 13, 9, 0))).toBe(true) // a Monday
    expect(cronMatches(schedule, local(2026, 7, 14, 9, 0))).toBe(false) // Tuesday the 14th
  })

  it('respects the month field', () => {
    const schedule = parseCronExpression('0 0 1 jan *')
    expect(cronMatches(schedule, local(2026, 1, 1, 0, 0))).toBe(true)
    expect(cronMatches(schedule, local(2026, 2, 1, 0, 0))).toBe(false)
  })
})

describe('nextCronRun', () => {
  it('finds the next run later the same day', () => {
    const schedule = parseCronExpression('0 5 * * *')
    expect(nextCronRun(schedule, local(2026, 7, 6, 3, 0))).toEqual(local(2026, 7, 6, 5, 0))
  })

  it('rolls to the next day when the time has passed', () => {
    const schedule = parseCronExpression('0 5 * * *')
    expect(nextCronRun(schedule, local(2026, 7, 6, 5, 0))).toEqual(local(2026, 7, 7, 5, 0))
    expect(nextCronRun(schedule, local(2026, 7, 6, 23, 59))).toEqual(local(2026, 7, 7, 5, 0))
  })

  it('is strictly after the given instant even mid-minute', () => {
    const schedule = parseCronExpression('30 6 * * *')
    const after = new Date(2026, 6, 6, 6, 30, 15)
    expect(nextCronRun(schedule, after)).toEqual(local(2026, 7, 7, 6, 30))
  })

  it('finds the next matching weekday', () => {
    const schedule = parseCronExpression('0 9 * * fri')
    expect(nextCronRun(schedule, local(2026, 7, 6, 12, 0))).toEqual(local(2026, 7, 10, 9, 0))
  })

  it('handles month boundaries', () => {
    const schedule = parseCronExpression('0 0 1 * *')
    expect(nextCronRun(schedule, local(2026, 7, 15, 0, 0))).toEqual(local(2026, 8, 1, 0, 0))
  })

  it('handles day-of-month 31 by skipping short months', () => {
    const schedule = parseCronExpression('0 12 31 * *')
    expect(nextCronRun(schedule, local(2026, 9, 30, 23, 0))).toEqual(local(2026, 10, 31, 12, 0))
  })

  it('finds february 29 in the next leap year', () => {
    const schedule = parseCronExpression('0 0 29 feb *')
    expect(nextCronRun(schedule, local(2026, 3, 1, 0, 0))).toEqual(local(2028, 2, 29, 0, 0))
  })

  it('picks the earliest of dom/dow with OR semantics', () => {
    const schedule = parseCronExpression('0 9 15 * mon')
    expect(nextCronRun(schedule, local(2026, 7, 10, 0, 0))).toEqual(local(2026, 7, 13, 9, 0))
    expect(nextCronRun(schedule, local(2026, 7, 13, 10, 0))).toEqual(local(2026, 7, 15, 9, 0))
  })

  it('ANDs a starred step with a weekday: */2 and Monday after 2026-07-01 is July 13', () => {
    const schedule = parseCronExpression('0 0 */2 * mon')
    expect(schedule.dayOfMonth.wildcard).toBe(true)
    expect(nextCronRun(schedule, local(2026, 7, 1, 0, 0))).toEqual(local(2026, 7, 13, 0, 0))
  })

  it('returns null when the day never exists (30 or 31 February)', () => {
    expect(nextCronRun(parseCronExpression('0 0 30 feb *'), local(2026, 1, 1))).toBeNull()
    expect(nextCronRun(parseCronExpression('0 0 31 feb *'), local(2026, 1, 1))).toBeNull()
  })

  it('iterates lists of minutes and hours in order', () => {
    const schedule = parseCronExpression('15,45 8,20 * * *')
    expect(nextCronRun(schedule, local(2026, 7, 6, 8, 15))).toEqual(local(2026, 7, 6, 8, 45))
    expect(nextCronRun(schedule, local(2026, 7, 6, 9, 0))).toEqual(local(2026, 7, 6, 20, 15))
    expect(nextCronRun(schedule, local(2026, 7, 6, 20, 45))).toEqual(local(2026, 7, 7, 8, 15))
  })

  describe('DST spring-forward', () => {
    const zone = 'America/New_York'
    const at = (year: number, month: number, day: number, hour = 0, minute = 0) => zonedWallTime(year, month, day, hour, minute, zone)!

    it('fires at the first valid instant after a skipped wall-clock hour, instead of skipping the day', () => {
      // 2026-03-08 is the US spring-forward date: 2:00-3:00 local does not exist.
      const schedule = parseCronExpression('30 2 * * *')
      const next = nextCronRun(schedule, at(2026, 3, 7, 12, 0), zone)
      // 2:30 does not exist; the zoned clock lands on the same real instant as 3:30.
      expect(next).toEqual(at(2026, 3, 8, 3, 30))
    })

    it('still returns the exact wall-clock time on a non-DST day', () => {
      const schedule = parseCronExpression('30 2 * * *')
      expect(nextCronRun(schedule, at(2026, 3, 9, 3, 0), zone)).toEqual(at(2026, 3, 10, 2, 30))
    })

    it('keeps one fall-back slot: New York 2026-11-01 after 1:00 is 2:00 EST', () => {
      const after = zonedWallTime(2026, 11, 1, 1, 0, zone)
      const next = nextCronRun(parseCronExpression('0 * * * *'), after!, zone)
      expect(next?.toISOString()).toBe('2026-11-01T07:00:00.000Z')
      expect(zonedDateParts(next!, zone)).toMatchObject({ hour: 2, minute: 0, day: 1 })
    })
  })
})

describe('previousCronRun', () => {
  it('is the latest matching minute at or before the instant', () => {
    const schedule = parseCronExpression('0 5 * * *')
    expect(previousCronRun(schedule, local(2026, 7, 6, 5, 0))).toEqual(local(2026, 7, 6, 5, 0))
    expect(previousCronRun(schedule, local(2026, 7, 6, 4, 59))).toEqual(local(2026, 7, 5, 5, 0))
    expect(previousCronRun(parseCronExpression('15 9,17 * * 1-5'), local(2026, 7, 6, 12, 0))).toEqual(local(2026, 7, 6, 9, 15))
  })
})

// The missed-run policy (routineDue.ts) in the zones the sweep checked (P1, P6, P13): the
// routine runs at its wall-clock time in the runner's zone, so each case is the same in every zone.
describe.each(['America/New_York', 'Pacific/Auckland'])('routine missed-run policy in %s', (timeZone) => {
  const at = (year: number, month: number, day: number, hour = 0, minute = 0) => zonedWallTime(year, month, day, hour, minute, timeZone)!
  const daily = { cron: '0 5 * * *', enabled: true }

  it('P1/LR1: a wake at 04:59 after a missed day skips the catch-up, then 05:00 runs: exactly one run', () => {
    expect(routineRunDecision(daily, at(2026, 10, 19, 5).toISOString(), at(2026, 10, 21, 4, 59), timeZone)).toMatchObject({ action: 'skip', occurrence: at(2026, 10, 20, 5) })
    expect(routineRunDecision(daily, at(2026, 10, 20, 5).toISOString(), at(2026, 10, 21, 5, 0), timeZone)).toMatchObject({ action: 'run', trigger: 'scheduled', occurrence: at(2026, 10, 21, 5) })
  })

  it('P6/LR2: created Off on Monday and turned on Wednesday 14:00, it does not run Tuesday\'s slot', () => {
    expect(routineRunDecision({ ...daily, enabledAt: at(2026, 10, 21, 14).toISOString() }, undefined, at(2026, 10, 21, 14, 1), timeZone)).toBeNull()
  })

  it('P13/LR3: asleep Oct 12 to Oct 21 14:00, the catch-up is Oct 21 05:00, not Oct 13', () => {
    expect(routineRunDecision(daily, at(2026, 10, 12, 5).toISOString(), at(2026, 10, 21, 14), timeZone)).toEqual({ action: 'run', trigger: 'catch-up', occurrence: at(2026, 10, 21, 5) })
  })
})


describe('routine When presets (B15)', () => {
  it.each([
    ['0 5 * * *', { freq: 'daily', hour: 5, minute: 0 }],
    ['30 7 * * 1-5', { freq: 'weekdays', hour: 7, minute: 30 }],
    ['15 9 * * 1,3,5', { freq: 'weekly', days: [1, 3, 5], hour: 9, minute: 15 }],
    ['0 18 28 * *', { freq: 'monthly', day: 28, hour: 18, minute: 0 }],
  ] as const)('reads %s as a preset and writes it back unchanged', (cron, preset) => {
    expect(parseCronPreset(cron)).toEqual(preset)
    expect(formatCronPreset(preset as never)).toBe(cron)
  })

  it.each(['@daily', '*/15 * * * *', '0 5 31 * *', '0 5 * 1 *', '0 9-17 * * *', '0 5 * * 5,1', '0 5 1 * 1'])('leaves %s to Advanced (cron)', (cron) => {
    expect(parseCronPreset(cron)).toBeNull()
  })

  it('validates a When that never runs inline (LR15), and a real Feb 29 still runs', () => {
    expect(validateCronExpression('0 0 30 2 *')).toMatch(/never runs/)
    expect(validateCronExpression('0 0 31 4,6 *')).toMatch(/never runs/)
    expect(validateCronExpression('0 0 29 2 *')).toBe('')
    expect(validateCronExpression('0 0 30 2 1')).toBe('')
  })
})

describe('cronWhenLabel', () => {
  it('says a preset in words and shows any other cron as written', () => {
    expect(cronWhenLabel('0 8 * * *')).toBe('Every day at 8:00 AM')
    expect(cronWhenLabel('30 17 * * 1-5')).toBe('Weekdays at 5:30 PM')
    expect(cronWhenLabel('0 0 * * 1,3')).toBe('Mon, Wed at 12:00 AM')
    expect(cronWhenLabel('15 9 3 * *')).toBe('Monthly on day 3 at 9:15 AM')
    expect(cronWhenLabel('*/5 * * * *')).toBe('*/5 * * * *')
  })
})
