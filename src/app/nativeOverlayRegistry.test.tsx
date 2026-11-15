import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isNativeOverlayOpen,
  registerNativeOverlay,
  resetNativeOverlayRegistryForTests,
  useNativeOverlayOpen,
  useRegisterNativeOverlay,
} from './nativeOverlayRegistry'

afterEach(() => {
  resetNativeOverlayRegistryForTests()
})

describe('registerNativeOverlay', () => {
  it('is closed with no registrations, open with one or more, and closes again once every registration releases', () => {
    expect(isNativeOverlayOpen()).toBe(false)
    const releaseA = registerNativeOverlay()
    expect(isNativeOverlayOpen()).toBe(true)
    const releaseB = registerNativeOverlay()
    expect(isNativeOverlayOpen()).toBe(true)
    releaseA()
    expect(isNativeOverlayOpen()).toBe(true)
    releaseB()
    expect(isNativeOverlayOpen()).toBe(false)
  })

  it('ignores a release called twice, so the count never goes negative', () => {
    const release = registerNativeOverlay()
    release()
    release()
    expect(isNativeOverlayOpen()).toBe(false)
    // A double release must not go negative and flip a later single overlay
    // back to "closed" prematurely.
    const releaseNext = registerNativeOverlay()
    expect(isNativeOverlayOpen()).toBe(true)
    releaseNext()
    expect(isNativeOverlayOpen()).toBe(false)
  })
})

describe('useRegisterNativeOverlay + useNativeOverlayOpen', () => {
  it('reports open while a consumer registers, and closed again after it stops', () => {
    const consumer = renderHook(({ active }: { active: boolean }) => useRegisterNativeOverlay(active), {
      initialProps: { active: false },
    })
    const observer = renderHook(() => useNativeOverlayOpen())
    expect(observer.result.current).toBe(false)

    act(() => consumer.rerender({ active: true }))
    expect(observer.result.current).toBe(true)

    act(() => consumer.rerender({ active: false }))
    expect(observer.result.current).toBe(false)
  })

  it('stays open while any of several consumers is registered', () => {
    const a = renderHook(({ active }: { active: boolean }) => useRegisterNativeOverlay(active), { initialProps: { active: true } })
    const b = renderHook(({ active }: { active: boolean }) => useRegisterNativeOverlay(active), { initialProps: { active: true } })
    const observer = renderHook(() => useNativeOverlayOpen())
    expect(observer.result.current).toBe(true)

    act(() => a.rerender({ active: false }))
    expect(observer.result.current).toBe(true)

    act(() => b.rerender({ active: false }))
    expect(observer.result.current).toBe(false)
  })

  it('releases registration on unmount', () => {
    const consumer = renderHook(() => useRegisterNativeOverlay(true))
    const observer = renderHook(() => useNativeOverlayOpen())
    expect(observer.result.current).toBe(true)
    act(() => consumer.unmount())
    expect(observer.result.current).toBe(false)
  })
})
