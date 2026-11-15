// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { parseSurfaceCount, startSurfaceGuard, surfaceGuardLimit } from './surfaceGuard'

describe('WindowServer surface guard', () => {
  it('reads the IOSurface count from ioclasscount output', () => {
    expect(parseSurfaceCount('IOSurface = 1431\n')).toBe(1431)
    expect(parseSurfaceCount('')).toBeNull()
  })

  it('allows 1500 surfaces of growth over the starting count, never past an absolute ceiling', () => {
    expect(surfaceGuardLimit(600, {})).toBe(2100)
    // Surfaces WindowServer kept after earlier runs count against the same budget.
    expect(surfaceGuardLimit(5500, {})).toBe(6000)
    expect(surfaceGuardLimit(7857, {})).toBe(6000)
    expect(surfaceGuardLimit(600, { POUTINE_SURFACE_GUARD_GROWTH: '500' })).toBe(1100)
    expect(surfaceGuardLimit(600, { POUTINE_SURFACE_GUARD_GROWTH: 'off' })).toBe(Number.POSITIVE_INFINITY)
  })

  it('trips once when the count passes the limit and stops polling', () => {
    vi.useFakeTimers()
    const counts = [600, 900, 2200, 2300]
    const onTrip = vi.fn()
    const stop = startSurfaceGuard({ read: () => counts.shift() ?? 2300, env: {}, intervalMs: 1000, onTrip })
    vi.advanceTimersByTime(5000)
    expect(onTrip).toHaveBeenCalledTimes(1)
    expect(onTrip).toHaveBeenCalledWith(2200, 2100)
    stop()
    vi.useRealTimers()
  })

  it('trips immediately when the system already starts above the ceiling', () => {
    vi.useFakeTimers()
    const onTrip = vi.fn()
    const stop = startSurfaceGuard({ read: () => 7857, env: {}, intervalMs: 1000, onTrip })
    expect(onTrip).toHaveBeenCalledWith(7857, 6000)
    stop()
    vi.useRealTimers()
  })

  it('does nothing where the count cannot be read (not macOS)', () => {
    vi.useFakeTimers()
    const onTrip = vi.fn()
    const stop = startSurfaceGuard({ read: () => null, env: {}, intervalMs: 1000, onTrip })
    vi.advanceTimersByTime(5000)
    expect(onTrip).not.toHaveBeenCalled()
    stop()
    vi.useRealTimers()
  })
})
