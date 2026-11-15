import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLearnActivity } from './useLearnActivity'

describe('useLearnActivity', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('moves today to the next Learn day at the day boundary without a re-render', () => {
    // Learn's day starts at 4 (LR13): 03:59:30 local is still the 11th.
    vi.setSystemTime(new Date(2026, 9, 12, 3, 59, 30))
    const { result } = renderHook(() => useLearnActivity(null))
    expect(result.current.todayKey).toBe('2026-10-11')
    act(() => { vi.advanceTimersByTime(29_000) })
    expect(result.current.todayKey).toBe('2026-10-11')
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(result.current.todayKey).toBe('2026-10-12')
  })
})
