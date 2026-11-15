import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDebouncedSave, pendingSavesSettled, startScheduledSaves } from './pendingSaves'
import { at } from '../test/at';

describe('debounced saves (pendingSaves.ts, D#1)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it.each([
    ['restarts its wait on each schedule', {}, [0, 0, 1]],
    ['keeps the first deadline with keepFirstDeadline, so a stream still writes', { keepFirstDeadline: true }, [0, 1, 1]],
  ])('%s', (_label, options, writesAfter) => {
    const run = vi.fn()
    const save = createDebouncedSave(100, run, options)
    save.schedule()
    vi.advanceTimersByTime(60)
    save.schedule()
    expect(run).toHaveBeenCalledTimes(at(writesAfter, 0))
    vi.advanceTimersByTime(60)
    expect(run).toHaveBeenCalledTimes(at(writesAfter, 1))
    vi.advanceTimersByTime(60)
    expect(run).toHaveBeenCalledTimes(at(writesAfter, 2))
  })

  it('a flush writes a scheduled save once, at once, and waits for the write', async () => {
    let finished = false
    const run = vi.fn(() => new Promise<void>((resolve) => { setTimeout(() => { finished = true; resolve() }, 10) }))
    const save = createDebouncedSave(1_000, run)
    save.schedule()
    startScheduledSaves()
    expect(run).toHaveBeenCalledTimes(1)
    const settled = pendingSavesSettled()
    await vi.advanceTimersByTimeAsync(10)
    await settled
    expect(finished).toBe(true)
    await save.flush()
    vi.advanceTimersByTime(2_000)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a failed write settles the flush; the save reports its own failure', async () => {
    const save = createDebouncedSave(100, () => Promise.reject(new Error('disk full')))
    save.schedule()
    await expect(save.flush()).resolves.toBeUndefined()
  })
})
