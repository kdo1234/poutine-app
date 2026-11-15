import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocalDateKey } from './useLocalDateKey'

const newYork = 'America/New_York'

describe('useLocalDateKey', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    // 2026-10-12 23:59:30 Eastern (UTC-4) is already 2026-10-13 in UTC.
    { rollover: 'local midnight', dayStartHour: undefined, at: '2026-10-13T03:59:30.000Z' },
    // Learn's day starts at 4 (LR13): 03:59:30 Eastern is still the 12th.
    { rollover: 'the day-start hour', dayStartHour: 4, at: '2026-10-13T07:59:30.000Z' },
  ])('reports the local day and rolls over at $rollover', ({ dayStartHour, at }) => {
    vi.setSystemTime(new Date(at))
    const { result } = renderHook(() => useLocalDateKey({ timeZone: newYork, dayStartHour }))
    expect(result.current).toBe('2026-10-12')

    act(() => { vi.advanceTimersByTime(29_000) })
    expect(result.current).toBe('2026-10-12')

    act(() => { vi.advanceTimersByTime(2_000) })
    expect(result.current).toBe('2026-10-13')
  })

  it('re-reads the day when the window regains focus after a sleep', () => {
    vi.setSystemTime(new Date('2026-10-13T03:00:00.000Z'))
    const { result } = renderHook(() => useLocalDateKey({ timeZone: newYork }))
    expect(result.current).toBe('2026-10-12')

    // The machine slept through midnight: the clock jumped without the timer firing.
    vi.setSystemTime(new Date('2026-10-13T15:00:00.000Z'))
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(result.current).toBe('2026-10-13')
  })
})
