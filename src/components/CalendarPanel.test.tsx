import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { calendarKindLabel, calendarKinds, calendarKindToggles } from '../app/calendarKinds'
import { kindHookIfDeclared } from '../app/kindHooks/kindHooks'
import { uiHooks } from '../app/kindHooks/uiHooks.generated'
import { CalendarFilters, CalendarPanel } from './CalendarPanel'

describe('CalendarFilters', () => {
  it('the toggles are each calendar kind, and Open tasks only where that kind inserts it', () => {
    render(<CalendarFilters filters={{ kinds: calendarKindToggles(true), openTasksOnly: true }} onChange={vi.fn()} />)
    const labels = calendarKinds.flatMap((kind) => [
      calendarKindLabel(kind),
      ...(kindHookIfDeclared(uiHooks, kind, 'calendarFilterExtra') ? ['Open tasks only'] : []),
    ])
    expect(screen.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent)).toEqual(labels)
  })
})

describe('CalendarPanel truncation note', () => {
  it('shows a month list cut off at the cap as the panel\'s inline notice', () => {
    render(
      <CalendarPanel
        monthLabel="March" calendarMode="list" onSetMode={vi.fn()} onPrevMonth={vi.fn()} onNextMonth={vi.fn()} searchControl={null}
        filters={{ kinds: calendarKindToggles(true), openTasksOnly: false }} onFilterChange={vi.fn()} workspaceReady visibleDates={[]}
        currentMonth={2} calendarEntriesByDate={{}} isDateVisible={() => true} onOpenDate={vi.fn()} onDayContextMenu={vi.fn()}
        listView={null} truncatedKinds={[calendarKinds[0] ?? 'task']}
      />,
    )
    expect(screen.getByRole('status')).toHaveClass('inline-notice')
  })
})
