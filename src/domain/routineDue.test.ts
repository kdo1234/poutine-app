import { describe, expect, it } from 'vitest'

import { routineBaselineProblem, routineDueBaseline, routineNextRunAt, routineRunDecision } from './routineDue'

const daily = { cron: '0 5 * * *', enabled: true }
const at = (day: number, hour: number, minute = 0) => new Date(2026, 6, day, hour, minute)
const iso = (date: Date) => date.toISOString()

describe('routineRunDecision — on time and catch-up (K2, sweep 27 D1/D2)', () => {
  it('runs the slot on time within 2 minutes of it, then nothing until the next slot', () => {
    const lastRun = iso(at(5, 5))
    expect(routineRunDecision(daily, lastRun, at(6, 5))).toEqual({ action: 'run', trigger: 'scheduled', occurrence: at(6, 5) })
    expect(routineRunDecision(daily, lastRun, at(6, 5, 2))).toEqual({ action: 'run', trigger: 'scheduled', occurrence: at(6, 5) })
    expect(routineRunDecision(daily, iso(at(6, 5)), at(6, 5, 1))).toBeNull()
    expect(routineRunDecision(daily, iso(at(6, 5)), at(7, 4, 59))).toBeNull()
  })

  it('LR1: a wake at 4:59 after a missed day records the catch-up as skipped (next run soon), so 5:00 is the one run', () => {
    const lastRun = iso(at(5, 5))
    const wake = routineRunDecision(daily, lastRun, at(7, 4, 59))
    expect(wake).toEqual({ action: 'skip', trigger: 'catch-up', occurrence: at(6, 5), reason: 'next run soon' })
    // The skipped record is a run record of Tuesday's slot: the baseline moves to it.
    expect(routineRunDecision(daily, iso(at(6, 5)), at(7, 5))).toEqual({ action: 'run', trigger: 'scheduled', occurrence: at(7, 5) })
  })

  it('K2: "If the device that runs it was asleep: Skip" records the missed slot as skipped and still runs the next slot on time', () => {
    const lastRun = iso(at(5, 5))
    const skipping = { ...daily, missedRun: 'skip' as const }
    expect(routineRunDecision(skipping, lastRun, at(6, 14))).toEqual({ action: 'skip', trigger: 'catch-up', occurrence: at(6, 5), reason: 'set to skip missed runs' })
    expect(routineRunDecision(skipping, lastRun, at(6, 5))).toEqual({ action: 'run', trigger: 'scheduled', occurrence: at(6, 5) })
  })

  it('LR3/FR29: catch-up after 30 days runs the LATEST missed slot, once', () => {
    const lastRun = iso(new Date(2026, 5, 6, 5, 0))
    expect(routineRunDecision(daily, lastRun, at(6, 14))).toEqual({ action: 'run', trigger: 'catch-up', occurrence: at(6, 5) })
    expect(routineRunDecision(daily, iso(at(6, 5)), at(6, 14, 1))).toBeNull()
  })

  it('LR2: turning a routine on never back-fills a slot missed while it was off', () => {
    const turnedOn = { ...daily, enabledAt: iso(at(8, 14)) }
    expect(routineRunDecision(turnedOn, undefined, at(8, 14, 1))).toBeNull()
    expect(routineRunDecision(turnedOn, iso(at(1, 5)), at(8, 14, 1))).toBeNull()
    expect(routineRunDecision(turnedOn, undefined, at(9, 5))).toEqual({ action: 'run', trigger: 'scheduled', occurrence: at(9, 5) })
  })

  it('without a baseline only the on-time run happens (no catch-up, no special case)', () => {
    expect(routineRunDecision(daily, undefined, at(6, 5, 1))).toEqual({ action: 'run', trigger: 'scheduled', occurrence: at(6, 5) })
    expect(routineRunDecision(daily, undefined, at(6, 9))).toBeNull()
  })

  it('skips a catch-up within half the period for periods under 2 hours', () => {
    const halfHourly = { cron: '*/30 * * * *', enabled: true }
    const lastRun = iso(at(6, 8))
    expect(routineRunDecision(halfHourly, lastRun, at(6, 9, 10))).toEqual({ action: 'run', trigger: 'catch-up', occurrence: at(6, 9) })
    expect(routineRunDecision(halfHourly, lastRun, at(6, 9, 16))).toEqual({ action: 'skip', trigger: 'catch-up', occurrence: at(6, 9), reason: 'next run soon' })
  })

  it('never fires when disabled or when the cron expression is invalid', () => {
    expect(routineRunDecision({ ...daily, enabled: false }, undefined, at(6, 5))).toBeNull()
    expect(routineRunDecision({ ...daily, cron: 'not a cron' }, undefined, at(6, 5))).toBeNull()
  })
})

describe('routineDueBaseline', () => {
  it('is the newer of the last run occurrence and enabledAt, ignoring blank, invalid and future values', () => {
    const now = at(6, 9)
    expect(routineDueBaseline({ enabledAt: iso(at(4, 8)) }, iso(at(5, 5)), now)).toEqual(at(5, 5))
    expect(routineDueBaseline({ enabledAt: iso(at(5, 8)) }, iso(at(5, 5)), now)).toEqual(at(5, 8))
    expect(routineDueBaseline({ enabledAt: '  ' }, undefined, now)).toBeNull()
    expect(routineDueBaseline({ enabledAt: 'garbage' }, iso(at(5, 5)), now)).toEqual(at(5, 5))
    // A run stamped by a clock days ahead does not silence the routine.
    expect(routineDueBaseline({}, iso(at(9, 5)), now)).toBeNull()
  })

  it('FR28: an enabledAt that is not a time is a visible problem, never a silent never-runs', () => {
    expect(routineBaselineProblem({ enabledAt: 'garbage' })).toContain('not a valid time')
    expect(routineBaselineProblem({ enabledAt: iso(at(5, 5)) })).toBe('')
    expect(routineBaselineProblem({})).toBe('')
  })
})

describe('routineNextRunAt', () => {
  it('derives the next run from now', () => {
    expect(routineNextRunAt(daily, at(6, 4))).toEqual(at(6, 5))
    expect(routineNextRunAt(daily, at(6, 5))).toEqual(at(7, 5))
  })

  it('returns null for disabled or invalid routines', () => {
    expect(routineNextRunAt({ cron: daily.cron, enabled: false }, new Date())).toBeNull()
    expect(routineNextRunAt({ cron: 'bogus', enabled: true }, new Date())).toBeNull()
  })
})

describe('a routine read out of shape does not run', () => {
  it('an invalid When in the file gives no decision and no next run, whatever the cron reads as', () => {
    const invalid = { ...daily, invalidFields: { cron: { message: 'x' } } }
    expect(routineRunDecision(invalid, undefined, at(6, 5))).toBeNull()
    expect(routineNextRunAt(invalid, at(6, 4))).toBeNull()
  })
})
