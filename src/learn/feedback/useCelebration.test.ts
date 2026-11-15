import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useCelebration } from './useCelebration'

describe('useCelebration', () => {
  it('starts quiet and bumps the burst key for each celebration', () => {
    const { result } = renderHook(() => useCelebration())
    expect(result.current.burst.burstKey).toBe(0)
    act(() => result.current.show({ celebrate: 'streak', milestone: 7 }))
    expect(result.current.burst).toEqual({ burstKey: 1, kind: 'streak', milestone: 7 })
    act(() => result.current.show('step'))
    expect(result.current.burst).toEqual({ burstKey: 2, kind: 'step', milestone: null })
  })

  it('ignores feedback that celebrates nothing', () => {
    const { result } = renderHook(() => useCelebration())
    act(() => result.current.show({ celebrate: null, milestone: null }))
    expect(result.current.burst.burstKey).toBe(0)
  })
})
