import { describe, expect, it, vi } from 'vitest'
import { watchComponentStatus } from './componentStatusWatch'

describe('watchComponentStatus', () => {
  it('reads at once, again on every change, and stops applying after the stop function', async () => {
    let value = 1
    let notify = () => {}
    const unsubscribe = vi.fn()
    const apply = vi.fn()
    const stop = watchComponentStatus(() => Promise.resolve(value), apply, (refresh) => { notify = refresh; return unsubscribe })
    await vi.waitFor(() => expect(apply).toHaveBeenLastCalledWith(1))
    value = 2
    notify()
    await vi.waitFor(() => expect(apply).toHaveBeenLastCalledWith(2))
    let finish = () => {}
    const inFlight = new Promise<number>((resolve) => { finish = () => resolve(3) })
    watchComponentStatus(() => inFlight, apply)()
    stop()
    finish()
    await inFlight
    await Promise.resolve()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(2)
  })

  it('keeps the last status when a read fails', async () => {
    let notify = () => {}
    const apply = vi.fn()
    const failing = Promise.reject<string>(new Error('offline'))
    const reads: Array<Promise<string>> = [Promise.resolve('ready'), failing]
    watchComponentStatus(() => reads.shift(), apply, (refresh) => { notify = refresh; return () => {} })
    await vi.waitFor(() => expect(apply.mock.lastCall).toEqual(['ready']))
    notify()
    await failing.catch(() => undefined)
    await Promise.resolve()
    expect(apply.mock.calls).toEqual([['ready']])
    expect(apply.mock.lastCall).toEqual(['ready'])
  })

  it('does nothing when the host has no read', async () => {
    const apply = vi.fn()
    watchComponentStatus(() => undefined, apply)
    await Promise.resolve()
    expect(apply.mock.calls).toEqual([])
  })
})
