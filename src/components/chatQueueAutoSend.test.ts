import { afterEach, describe, expect, it, vi } from 'vitest'
import { scheduleQueuedPromptAutoSend } from './chatQueueAutoSend'

describe('scheduleQueuedPromptAutoSend', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('marks one send pending and runs it on the next tick', () => {
    vi.useFakeTimers()
    const pending = { current: false }
    const send = vi.fn()

    scheduleQueuedPromptAutoSend(pending, send)
    expect(pending.current).toBe(true)
    vi.runAllTimers()

    expect(send).toHaveBeenCalledTimes(1)
  })

  // A dependency change re-runs the effect before the timer fires: the cancelled send must
  // not leave the queue thinking one is still coming.
  it('clears the pending mark when it is cancelled before the send starts, so the next run schedules again', () => {
    vi.useFakeTimers()
    const pending = { current: false }
    const send = vi.fn()

    const cancel = scheduleQueuedPromptAutoSend(pending, send)
    cancel()
    expect(pending.current).toBe(false)
    if (!pending.current) scheduleQueuedPromptAutoSend(pending, send)
    vi.runAllTimers()

    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps the pending mark of a send that has already started', () => {
    vi.useFakeTimers()
    const pending = { current: false }
    const cancel = scheduleQueuedPromptAutoSend(pending, () => undefined)

    vi.runAllTimers()
    cancel()

    expect(pending.current).toBe(true)
  })
})
