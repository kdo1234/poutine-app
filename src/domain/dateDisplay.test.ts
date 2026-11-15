import { describe, expect, it } from 'vitest'
import { daysBetween, daysSinceWeekStart, formatLocalDate, formatLocalMessageTimestamp, formatSidebarClock, formatWeekdayName, localDateKeyInZone, msUntilNextZonedMidnight } from './dateDisplay'
import { appFirstWeekday, appLocale, compareText, setSystemLocale, sortByText, type SystemLocale } from './appLocale'
import { datesForCompactDateLabel } from './references'

describe('formatLocalDate', () => {
  it('formats the fullscreen sidebar clock as compact local date and time', () => {
    expect(formatSidebarClock(new Date(2026, 4, 24, 7, 53))).toBe('Sun, May 24, 7:53 AM')
  })

  it('formats date-only values as local calendar dates', () => {
    const now = new Date('2026-05-01T12:00:00')
    expect(formatLocalDate('2026-05-20', 'date', now)).toBe(new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
    }).format(new Date('2026-05-20T12:00:00')))
    expect(formatLocalDate('2027-05-20', 'date', now)).toBe(new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date('2027-05-20T12:00:00')))
  })

  it('formats all visible date variants through one helper', () => {
    const date = new Date('2026-05-20T15:45:00.000Z')
    const now = new Date('2026-05-01T12:00:00')

    expect(formatLocalDate(date, 'time')).toBe(new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date))
    expect(formatLocalDate(date, 'dateTime', now)).toBe(new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date))
    expect(formatLocalDate(date, 'dateTimeSeconds', now)).toBe(new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    }).format(date))
    expect(formatLocalDate(date, 'compactDateTime', now)).toBe('Wed 11:45 AM')
    expect(formatLocalDate(date, 'weekdayDate', now)).toBe(new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    }).format(date))
    expect(formatLocalDate(date, 'compactWeekdayDate', now)).toBe('Wed, May 20, 26')
    expect(formatLocalDate(date, 'monthYear', now)).toBe(new Intl.DateTimeFormat(undefined, {
      month: 'long',
    }).format(date))
  })

  it('keeps the year for visible dates outside the current year', () => {
    const date = new Date('2027-05-20T15:45:00.000Z')
    const now = new Date('2026-05-01T12:00:00')

    expect(formatLocalDate(date, 'dateTime', now)).toBe(new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date))
    expect(formatLocalDate(date, 'weekdayDate', now)).toBe(new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(date))
    expect(formatLocalDate(date, 'monthYear', now)).toBe(new Intl.DateTimeFormat(undefined, {
      month: 'long',
      year: 'numeric',
    }).format(date))
  })

  it('uses relative labels for visible dates in this week and next week', () => {
    const now = new Date('2026-05-20T09:00:00')

    expect(formatLocalDate('2026-05-20', 'date', now)).toBe('Today')
    expect(formatLocalDate('2026-05-21', 'date', now)).toBe('Tomorrow')
    expect(formatLocalDate('2026-05-22', 'date', now)).toBe('Friday')
    expect(formatLocalDate('2026-05-24', 'date', now)).toBe('Next Sunday')
    expect(formatLocalDate('2026-05-30', 'date', now)).toBe('Next Saturday')
    expect(formatLocalDate('2026-05-20', 'compactWeekdayDate', now)).toBe('Wed, May 20, 26')
  })

  it('keeps times when date-time values use relative date labels', () => {
    const now = new Date('2026-05-20T09:00:00')
    const today = new Date('2026-05-20T15:45:12')
    const nextMonday = new Date('2026-05-25T08:05:06')

    expect(formatLocalDate(today, 'dateTime', now)).toBe(`Today, ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(today)}`)
    expect(formatLocalDate(nextMonday, 'dateTimeSeconds', now)).toBe(`Next Monday, ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(nextMonday)}`)
  })

  it('names a weekday in the user locale', () => {
    const date = new Date(2026, 6, 6, 9, 0)
    expect(formatWeekdayName(date)).toBe(new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(date))
    expect(formatWeekdayName('2026-07-06')).toBe(formatWeekdayName(date))
    expect(formatWeekdayName('')).toBe('')
    expect(formatWeekdayName('not-a-date')).toBe('')
  })

  it('formats message timestamps with a date only for non-today local days', () => {
    const now = new Date(2026, 4, 16, 14, 30)
    const today = new Date(2026, 4, 16, 9, 5)
    const yesterday = new Date(2026, 4, 15, 23, 45)

    expect(formatLocalMessageTimestamp(today, now)).toBe(formatLocalDate(today, 'time'))
    expect(formatLocalMessageTimestamp(yesterday, now)).toBe(formatLocalDate(yesterday, 'dateTime'))
  })
})

describe('daysBetween (CH10: the one days-between)', () => {
  it.each([
    { from: '2026-07-01', to: '2026-07-11', days: 10 },
    { from: '2026-03-01', to: '2026-03-31', days: 30 },
    { from: '2026-07-11', to: '2026-07-01', days: -10 },
    { from: new Date(2026, 6, 1, 23, 59), to: new Date(2026, 6, 2, 0, 1), days: 1 },
    // A DST week is still whole days: local midnights, rounded.
    { from: new Date(2026, 2, 7, 12), to: '2026-03-09', days: 2 },
    { from: 'bad', to: '2026-03-31', days: 0 },
    { from: 'x2026-07-01', to: '2026-07-03', days: 0 },
    { from: '2026-07-01', to: '2026-07-03x', days: 0 },
    { from: new Date(Number.NaN), to: '2026-07-03', days: 0 },
  ])('counts $days local days from $from to $to', ({ from, to, days }) => {
    expect(daysBetween(from, to)).toBe(days)
  })
})

describe('an explicit IANA zone', () => {
  it('names the day in that zone without reading the process zone', () => {
    expect(localDateKeyInZone(new Date('2026-10-13T04:30:00.000Z'), 'America/Los_Angeles')).toBe('2026-10-12')
    expect(msUntilNextZonedMidnight(new Date('2026-10-13T03:59:30.000Z'), 'America/New_York')).toBe(30_000)
  })
})

describe('app locale dates and text order (D3/D4/D6)', () => {
  const withSystemLocale = <T>(system: string | SystemLocale, run: () => T): T => {
    const holder = globalThis as { poutine?: unknown }
    const previous = holder.poutine
    holder.poutine = { systemLocale: typeof system === 'string' ? { tag: system } : system }
    try {
      return run()
    } finally {
      holder.poutine = previous
    }
  }

  it.each([
    ['en_US', 'en-US-u-ca-gregory-nu-latn', 0, 'Fri, Feb 5, 27', 'Fri, Feb 5, 3:53 PM'],
    ['en-GB', 'en-GB-u-ca-gregory-nu-latn', 1, 'Fri, 5 Feb 27', 'Fri 5 Feb, 15:53'],
    ['de-DE', 'en-DE-u-ca-gregory-nu-latn', 1, 'Fri, 5 Feb 27', 'Fri, 5 Feb, 15:53'],
    ['fa-IR', 'en-IR-u-ca-gregory-nu-latn', 6, 'Fri, Feb 5, 27', 'Fri, Feb 5, 3:53 PM'],
  ])('%s formats every date as one English Gregorian call in the OS region', (tag, locale, firstWeekday, compact, clock) => {
    withSystemLocale(tag, () => {
      expect(appLocale()).toBe(locale)
      expect(appFirstWeekday()).toBe(firstWeekday)
      expect(formatLocalDate('2027-02-05', 'compactWeekdayDate')).toBe(compact)
      expect(formatSidebarClock(new Date(2027, 1, 5, 15, 53))).toBe(clock)
      expect(['item10', 'Item9', 'émile', 'Emile', 'item2'].sort(compareText)).toEqual(['émile', 'Emile', 'item2', 'Item9', 'item10'])
      expect(datesForCompactDateLabel(compact)).toEqual(['2027-02-05'])
    })
  })

  it.each([
    [{ tag: 'en_US', hourCycle: 'h23' }, 'en-US-u-ca-gregory-hc-h23-nu-latn', 0, '15:53'],
    [{ tag: 'en-GB', hourCycle: 'h12', firstWeekday: 1 }, 'en-GB-u-ca-gregory-fw-sun-hc-h12-nu-latn', 0, '3:53'],
    [{ tag: 'en_US', firstWeekday: 2 }, 'en-US-u-ca-gregory-fw-mon-nu-latn', 1, '3:53'],
    [{ tag: 'en_US', hourCycle: 'h24', firstWeekday: 9 }, 'en-US-u-ca-gregory-nu-latn', 0, '3:53'],
  ] as const)('takes the OS hour cycle and first weekday as -u-hc and -u-fw (%o)', (system, locale, firstWeekday, clock) => {
    withSystemLocale(system as SystemLocale, () => {
      expect(appLocale()).toBe(locale)
      expect(appFirstWeekday()).toBe(firstWeekday)
      expect(formatSidebarClock(new Date(2027, 1, 5, 15, 53))).toContain(clock)
    })
  })

  it('reads the iOS device locale set from native when no preload sent one', () => {
    setSystemLocale({ tag: 'en_GB', hourCycle: 'h23', firstWeekday: 2 })
    try {
      expect(appLocale()).toBe('en-GB-u-ca-gregory-fw-mon-hc-h23-nu-latn')
    } finally {
      setSystemLocale(undefined)
    }
  })

  it('starts the week on the locale first weekday', () => {
    const now = new Date(2026, 4, 18, 12)
    // Sunday May 24: this week for an en-US (Sunday-first) user, next week for an en-GB one.
    expect(formatLocalDate('2026-05-24', 'date', now)).toBe('Next Sunday')
    expect(withSystemLocale('en-GB', () => formatLocalDate('2026-05-24', 'date', now))).toBe('Sunday')
    expect(withSystemLocale('en-GB', () => daysSinceWeekStart(new Date(2026, 4, 10)))).toBe(6)
    expect(daysSinceWeekStart(new Date(2026, 4, 10))).toBe(0)
  })

  it('re-sorts a one-page list by its displayed text, ties in input order', () => {
    const labels: Record<string, string> = { project_b: 'item10', project_a: 'Émile', project_c: 'item9', project_d: 'emile' }
    expect(sortByText(Object.keys(labels), (id) => labels[id] ?? '')).toEqual(['project_a', 'project_d', 'project_c', 'project_b'])
  })

  it('reads ISO vault dates only', () => {
    expect(formatLocalDate('May 20 2026')).toBe('May 20 2026')
    expect(formatLocalDate('2026-05-20T10:00:00Z')).not.toBe('2026-05-20T10:00:00Z')
  })
})
