// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { activeDateSet, countsByDate, dailyStreak, dayPoints, heatLevel, heatmapColumns, heatmapKeyTarget, weekdayOf } from './activityLog'
import { addDaysToDateKey } from '../../domain/dateKeys'
import { at } from '../../test/at';

const days = (...keys: string[]) => new Set(keys)

describe('countsByDate', () => {
  it('sums devices per day and ignores bad rows', () => {
    const byDate = countsByDate([
      { date: '2026-10-01', answers: 4, correct: 3, pages: 1, solved: 0 },
      { date: '2026-10-01', answers: '2', correct: '2', pages: 0, solved: 1 },
      { date: 'not-a-date', answers: 9 },
      { answers: 9 },
    ])
    expect([...byDate.keys()]).toEqual(['2026-10-01'])
    expect(byDate.get('2026-10-01')).toEqual({ answers: 6, correct: 5, pages: 1, solved: 1 })
    expect(dayPoints(byDate.get('2026-10-01')!)).toBe(6 + 3 + 3)
  })
})

describe('date keys', () => {
  it('shifts across months and years', () => {
    expect(addDaysToDateKey('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDaysToDateKey('2026-12-31', 1)).toBe('2027-01-01')
    expect(weekdayOf('2026-10-04')).toBe(0) // a Sunday
  })
})

describe('dailyStreak', () => {
  const today = '2026-10-10'
  it('counts consecutive active days up to today', () => {
    expect(dailyStreak(days('2026-10-08', '2026-10-09', '2026-10-10'), today)).toMatchObject({ current: 3, activeToday: true })
  })

  it('does not break because today is not done yet', () => {
    expect(dailyStreak(days('2026-10-08', '2026-10-09'), today)).toMatchObject({ current: 2, activeToday: false })
  })

  it('forgives one missed day per week', () => {
    // 10th active, 9th missed (rest), 8th and 7th active.
    expect(dailyStreak(days('2026-10-07', '2026-10-08', '2026-10-10'), today)).toMatchObject({ current: 3, restUsedRecently: true })
  })

  it('ends on two missed days in a row', () => {
    expect(dailyStreak(days('2026-10-06', '2026-10-07', '2026-10-10'), today)).toMatchObject({ current: 1, restUsedRecently: false })
  })

  it('ends on a second missed day within a week', () => {
    // misses on the 9th and the 6th (3 days apart)
    const active = days('2026-10-04', '2026-10-05', '2026-10-07', '2026-10-08', '2026-10-10')
    expect(dailyStreak(active, today).current).toBe(3)
  })

  it('allows another rest day a week later', () => {
    // misses on the 9th and the 2nd (7 days apart)
    const active = new Set<string>()
    for (let d = 1; d <= 10; d += 1) if (d !== 9 && d !== 2) active.add(`2026-10-${String(d).padStart(2, '0')}`)
    expect(dailyStreak(active, today).current).toBe(8)
  })

  it('reports the longest run anywhere in history', () => {
    const active = days('2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-10-10')
    expect(dailyStreak(active, today)).toMatchObject({ current: 1, longest: 4 })
  })

  it('is zero with no activity', () => {
    expect(dailyStreak(new Set(), today)).toMatchObject({ current: 0, longest: 0 })
  })
})

describe('heatmap', () => {
  it('maps points to five levels', () => {
    expect([0, 1, 5, 10, 20].map(heatLevel)).toEqual([0, 1, 2, 3, 4])
  })

  it('builds Sunday-to-Saturday columns ending with this week, future days empty', () => {
    const byDate = countsByDate([{ date: '2026-10-07', answers: 12 }, { date: '2026-10-12', answers: 5 }])
    const columns = heatmapColumns(byDate, '2026-10-07', 2)
    expect(columns).toHaveLength(2)
    expect(columns.every((column) => column.length === 7)).toBe(true)
    expect(at(at(columns, 0), 0).date).toBe('2026-09-27')
    expect(at(at(columns, 1), 6).date).toBe('2026-10-10')
    const today = at(columns, 1)[3]
    expect(today).toMatchObject({ date: '2026-10-07', points: 12, level: 3, future: false })
    expect(at(columns, 1)[4]).toMatchObject({ future: true, level: 0 })
  })

  it('treats only days with points as active', () => {
    const byDate = countsByDate([{ date: '2026-10-01', answers: 0 }, { date: '2026-10-02', answers: 1 }])
    expect([...activeDateSet(byDate)]).toEqual(['2026-10-02'])
  })
})

describe('heatmapKeyTarget', () => {
  const first = '2025-09-28'
  const today = '2026-10-03'
  it('moves a day with Up/Down and a week with Left/Right', () => {
    expect(heatmapKeyTarget('ArrowUp', '2026-09-15', first, today)).toBe('2026-09-14')
    expect(heatmapKeyTarget('ArrowDown', '2026-09-15', first, today)).toBe('2026-09-16')
    expect(heatmapKeyTarget('ArrowLeft', '2026-09-15', first, today)).toBe('2026-09-08')
    expect(heatmapKeyTarget('ArrowRight', '2026-09-15', first, today)).toBe('2026-09-22')
  })
  it('jumps to the first day and to today with Home/End', () => {
    expect(heatmapKeyTarget('Home', '2026-09-15', first, today)).toBe(first)
    expect(heatmapKeyTarget('End', '2026-09-15', first, today)).toBe(today)
  })
  it('stays within the days shown (never a future day)', () => {
    expect(heatmapKeyTarget('ArrowRight', '2026-09-30', first, today)).toBe(today)
    expect(heatmapKeyTarget('ArrowDown', today, first, today)).toBe(today)
    expect(heatmapKeyTarget('ArrowLeft', '2025-10-01', first, today)).toBe(first)
  })
  it('ignores keys that do not navigate', () => {
    expect(heatmapKeyTarget('Enter', '2026-09-15', first, today)).toBeNull()
  })
})
