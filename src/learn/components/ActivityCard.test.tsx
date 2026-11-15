import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { activeDateSet, countsByDate, dailyStreak, EMPTY_DAY } from '../activity/activityLog'
import { ActivityCard } from './ActivityCard'
import { daySummary } from './daySummary'

function activityFor(rows: Array<{ date: string; answers?: number; correct?: number; pages?: number; solved?: number }>, todayKey = '2026-10-03') {
  const byDate = countsByDate(rows)
  return { byDate, todayKey, today: byDate.get(todayKey) ?? EMPTY_DAY, streak: dailyStreak(activeDateSet(byDate), todayKey) }
}

describe('ActivityCard', () => {
  it('shows today against the goal, the streak, and a year of days', () => {
    render(<ActivityCard activity={activityFor([{ date: '2026-10-02', answers: 3, correct: 3 }, { date: '2026-10-03', answers: 4, correct: 3, pages: 1 }])} />)
    expect(screen.getByRole('meter', { name: 'Daily goal' })).toHaveAttribute('aria-valuenow', '7')
    expect(screen.getByText('2 days')).toBeInTheDocument()
    expect(screen.getAllByRole('gridcell')).toHaveLength(53 * 7)
    expect(screen.getByText(/1 page · 4 answers \(3 right\)/)).toBeInTheDocument()
  })

  it('shows what you did on a tapped day', () => {
    render(<ActivityCard activity={activityFor([{ date: '2026-10-01', solved: 2 }])} />)
    fireEvent.click(screen.getByRole('gridcell', { name: 'Oct 1, 2026: 6 points' }))
    expect(screen.getByText(/2 solved/)).toBeInTheDocument()
  })

  // 11 px squares can't each be a 44 pt touch target, so the grid is one control: no square is a
  // button, the grid is the only tab stop, and it names the selected day.
  it('is one control whose squares are not buttons', () => {
    render(<ActivityCard activity={activityFor([])} />)
    const grid = screen.getByRole('grid', { name: 'Activity over the last year' })
    expect(grid).toHaveAttribute('tabindex', '0')
    expect(grid.querySelectorAll('button, [tabindex]:not([role="grid"])')).toHaveLength(0)
    const active = document.getElementById(grid.getAttribute('aria-activedescendant') ?? '')
    expect(active).toHaveAccessibleName('Oct 3, 2026: 0 points')
    expect(active).toHaveAttribute('aria-selected', 'true')
  })

  it('picks the nearest day for a tap between squares', () => {
    render(<ActivityCard activity={activityFor([{ date: '2026-09-29', pages: 1 }])} />)
    const grid = screen.getByRole('grid', { name: 'Activity over the last year' })
    // Lay the squares out as on screen: 14 px apart, a column per week, a row per weekday.
    const columns = [...grid.querySelectorAll<HTMLElement>('[role="row"]')]
    columns.forEach((column, x) => {
      ;[...column.querySelectorAll<HTMLElement>('[data-date]')].forEach((cell, y) => {
        cell.getBoundingClientRect = () => new DOMRect(x * 14, y * 14, 11, 11)
      })
    })
    // Tuesday Sep 29, 2026 is in the last column (x = 52, today's week), row 2: centre (733.5, 33.5).
    // A tap in the gap below-right of it still picks it.
    fireEvent.click(grid, { clientX: 738, clientY: 39 })
    expect(screen.getByText('Sep 29, 2026')).toBeInTheDocument()
    expect(screen.getByText(/: 1 page$/)).toBeInTheDocument()
  })

  it('moves the selected day with the arrow keys', () => {
    render(<ActivityCard activity={activityFor([{ date: '2026-09-26', answers: 2, correct: 1 }])} />)
    const grid = screen.getByRole('grid', { name: 'Activity over the last year' })
    fireEvent.keyDown(grid, { key: 'ArrowLeft' })
    expect(document.getElementById(grid.getAttribute('aria-activedescendant') ?? '')).toHaveAccessibleName('Sep 26, 2026: 2 points')
    expect(screen.getByText(/2 answers \(1 right\)/)).toBeInTheDocument()
    fireEvent.keyDown(grid, { key: 'ArrowDown' })
    expect(document.getElementById(grid.getAttribute('aria-activedescendant') ?? '')).toHaveAccessibleName('Sep 27, 2026: 0 points')
    fireEvent.keyDown(grid, { key: 'End' })
    expect(document.getElementById(grid.getAttribute('aria-activedescendant') ?? '')).toHaveAccessibleName('Oct 3, 2026: 0 points')
  })

  it('summarizes an empty day plainly', () => {
    expect(daySummary(EMPTY_DAY)).toBe('No activity')
  })
})
