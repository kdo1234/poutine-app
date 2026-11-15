import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useCalendarView } from './useCalendarView'

describe('useCalendarView', () => {
  it('keeps a calendar list panel instance\'s mode, filters and month under its own key, apart from the section\'s (APP-2)', () => {
    const { result } = renderHook(() => useCalendarView())
    const shared = { mode: result.current.calendarMode, filters: result.current.calendarFilters }

    act(() => { result.current.updateCalendarViewForKey('main:list:calendar:2', { mode: 'list', filters: { ...shared.filters, kinds: { ...shared.filters.kinds, note: false } } }) })

    expect(result.current.calendarViewForKey('main:list:calendar:2')).toMatchObject({ mode: 'list', filters: { kinds: { note: false } } })
    expect(result.current.calendarViewForKey('main:list:calendar:3')).toMatchObject({ mode: 'calendar', filters: { kinds: { note: true } } })
    expect(result.current.calendarMode).toBe(shared.mode)
    expect(result.current.calendarFilters).toBe(shared.filters)

    act(() => { result.current.resetCalendarViewFilters() })
    expect(result.current.calendarViewForKey('main:list:calendar:2')).toMatchObject({ mode: 'calendar', filters: { kinds: { note: true } } })
  })
})
