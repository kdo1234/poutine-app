import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  microphoneLevelPublishHz,
  publishMicrophoneLevel,
  resetMicrophoneLevel,
  subscribeMicrophoneLevel,
  useMicrophoneLevel,
} from './microphoneLevelStore'

describe('microphone level store', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetMicrophoneLevel()
    vi.advanceTimersByTime(1_000)
  })
  afterEach(() => {
    resetMicrophoneLevel()
    vi.useRealTimers()
  })

  it('publishes a 60 fps level stream to subscribers at about 12 Hz', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeMicrophoneLevel(listener)
    for (let frame = 0; frame < 60; frame += 1) {
      publishMicrophoneLevel(frame % 2 === 0 ? 0.2 : 0.8)
      vi.advanceTimersByTime(1_000 / 60)
    }
    vi.advanceTimersByTime(200)
    unsubscribe()
    expect(microphoneLevelPublishHz).toBe(12)
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(10)
    expect(listener.mock.calls.length).toBeLessThanOrEqual(13)
  })

  it('delivers the latest level after the throttle window and resets to 0 immediately', () => {
    const { result } = renderHook(() => useMicrophoneLevel())
    act(() => { publishMicrophoneLevel(0.4) })
    expect(result.current).toBeCloseTo(0.4)
    act(() => {
      publishMicrophoneLevel(0.5)
      publishMicrophoneLevel(0.9)
    })
    expect(result.current).toBeCloseTo(0.4)
    act(() => { vi.advanceTimersByTime(100) })
    expect(result.current).toBeCloseTo(0.9)
    act(() => { resetMicrophoneLevel() })
    expect(result.current).toBe(0)
  })

  it('ignores changes smaller than the meter can show', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeMicrophoneLevel(listener)
    publishMicrophoneLevel(0.5)
    vi.advanceTimersByTime(200)
    publishMicrophoneLevel(0.505)
    vi.advanceTimersByTime(200)
    unsubscribe()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
