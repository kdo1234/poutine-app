import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addDaysToDateKey, addLocalDays, localDateFromKey, localDateKey, localDateKeyForDayStart, msUntilNextLocalMidnight, nowDate, nowIso, nowMs, setClockForTests, setTimeZoneForTests, zonedWallTime } from './dateKeys'

describe('local date keys in a negative-offset time zone', () => {
  beforeEach(() => {
    setTimeZoneForTests('America/Los_Angeles')
  })
  afterEach(() => {
    setTimeZoneForTests(null)
    vi.useRealTimers()
  })

  it('names the local day late in the evening, when the UTC day is already tomorrow', () => {
    // 2026-10-12 21:30 Pacific (UTC-7) is 2026-10-13 04:30 UTC.
    const lateEvening = new Date('2026-10-13T04:30:00.000Z')
    expect(lateEvening.toISOString().slice(0, 10)).toBe('2026-10-13')
    expect(localDateKey(lateEvening)).toBe('2026-10-12')
  })

  it('defaults to the current local day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-13T06:59:00.000Z'))
    expect(localDateKey()).toBe('2026-10-12')
    vi.setSystemTime(new Date('2026-10-13T07:00:00.000Z'))
    expect(localDateKey()).toBe('2026-10-13')
  })

  it('counts the time to the next local midnight', () => {
    expect(msUntilNextLocalMidnight(new Date('2026-10-13T06:59:00.000Z'))).toBe(60_000)
    // Spring-forward day (2026-03-08) is 23 hours long; midnight to midnight still lands on the next day.
    const springForwardStart = zonedWallTime(2026, 3, 8, 0, 0, 'America/Los_Angeles')!
    expect(localDateKey(new Date(springForwardStart.getTime() + msUntilNextLocalMidnight(springForwardStart)))).toBe('2026-03-09')
  })

  it('reads every date through the clock owner, which a test freezes and restores', () => {
    const frozen = new Date('2026-10-13T06:59:00.000Z')
    setClockForTests(frozen)
    try {
      expect(nowMs()).toBe(frozen.getTime())
      expect(nowDate().toISOString()).toBe('2026-10-13T06:59:00.000Z')
      expect(nowIso()).toBe('2026-10-13T06:59:00.000Z')
      expect(localDateKey()).toBe('2026-10-12')
      setClockForTests(() => frozen.getTime() + 60_000)
      expect(localDateKey()).toBe('2026-10-13')
    } finally {
      setClockForTests(null)
    }
    expect(Math.abs(nowMs() - Date.now())).toBeLessThan(1_000)
  })

  it.each([
    // A day that starts at 4 (LR13): 23:50 and 00:10 are one day; 04:00 starts the next.
    { at: '2026-10-13T06:50:00.000Z', startHour: 4, key: '2026-10-12', msToNext: 4 * 3_600_000 + 10 * 60_000 },
    { at: '2026-10-13T07:10:00.000Z', startHour: 4, key: '2026-10-12', msToNext: 3 * 3_600_000 + 50 * 60_000 },
    { at: '2026-10-13T11:00:00.000Z', startHour: 4, key: '2026-10-13', msToNext: 24 * 3_600_000 },
    { at: '2026-10-13T07:10:00.000Z', startHour: 0, key: '2026-10-13', msToNext: 23 * 3_600_000 + 50 * 60_000 },
  ])('keys $at by a day that starts at $startHour', ({ at, startHour, key, msToNext }) => {
    expect(localDateKeyForDayStart(new Date(at), startHour)).toBe(key)
    expect(msUntilNextLocalMidnight(new Date(at), startHour)).toBe(msToNext)
  })

  it('shifts keys by calendar days across DST changes and month/year ends', () => {
    expect(addDaysToDateKey('2026-03-07', 1)).toBe('2026-03-08')
    expect(addDaysToDateKey('2026-03-08', 1)).toBe('2026-03-09')
    expect(addDaysToDateKey('2026-11-01', 1)).toBe('2026-11-02')
    expect(addDaysToDateKey('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDaysToDateKey('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysToDateKey('not-a-date', 1)).toBe('not-a-date')
    expect(localDateKey(addLocalDays(zonedWallTime(2026, 3, 7, 23, 30, 'America/Los_Angeles')!, 1))).toBe('2026-03-08')
  })

  it('parses only real calendar days', () => {
    expect(localDateKey(localDateFromKey('2026-02-28') as Date)).toBe('2026-02-28')
    expect(localDateFromKey('2026-02-30')).toBeNull()
  })
})
