import { afterEach, describe, expect, it, vi } from 'vitest'
import { whenVaultActivityIdle } from '../services/vaultActivity'
import { createDeferredVaultRefreshScheduler } from './deferredVaultRefresh'

describe('createDeferredVaultRefreshScheduler', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('flushes after the normal refresh delay when refresh is not deferred', () => {
    vi.useFakeTimers()
    const flush = vi.fn()
    const scheduler = createDeferredVaultRefreshScheduler({
      setTimeout: window.setTimeout,
      clearTimeout: window.clearTimeout,
      shouldDefer: () => false,
      flush,
      refreshDelayMs: 80,
    })

    scheduler.schedule()
    vi.advanceTimersByTime(79)
    expect(flush).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('keeps retrying without flushing while refresh should be deferred', () => {
    vi.useFakeTimers()
    let shouldDefer = true
    const flush = vi.fn()
    const scheduler = createDeferredVaultRefreshScheduler({
      setTimeout: window.setTimeout,
      clearTimeout: window.clearTimeout,
      shouldDefer: () => shouldDefer,
      flush,
      refreshDelayMs: 80,
    })

    scheduler.schedule()
    vi.advanceTimersByTime(80)
    expect(flush).not.toHaveBeenCalled()
    vi.advanceTimersByTime(249)
    expect(flush).not.toHaveBeenCalled()

    shouldDefer = false
    vi.advanceTimersByTime(1)
    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('coalesces repeated schedules and cancels pending refreshes', () => {
    vi.useFakeTimers()
    const flush = vi.fn()
    const scheduler = createDeferredVaultRefreshScheduler({
      setTimeout: window.setTimeout,
      clearTimeout: window.clearTimeout,
      shouldDefer: () => false,
      flush,
      refreshDelayMs: 80,
    })

    scheduler.schedule()
    vi.advanceTimersByTime(40)
    scheduler.schedule()
    vi.advanceTimersByTime(79)
    expect(flush).not.toHaveBeenCalled()
    scheduler.cancel()
    vi.advanceTimersByTime(80)
    expect(flush).not.toHaveBeenCalled()
  })

  it('stays busy until the deferred refresh has flushed', async () => {
    vi.useFakeTimers()
    let flushed = false
    const scheduler = createDeferredVaultRefreshScheduler({
      setTimeout: window.setTimeout,
      clearTimeout: window.clearTimeout,
      shouldDefer: () => false,
      flush: () => { flushed = true },
      refreshDelayMs: 80,
    })
    scheduler.schedule()
    let settled = false
    const idle = whenVaultActivityIdle().then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(80)
    await idle
    expect(flushed).toBe(true)
    expect(settled).toBe(true)
  })
})
