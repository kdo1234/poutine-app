import { describe, expect, it, vi } from 'vitest'
import { createChangeSignal, createExternalStore } from './externalStore'

describe('createExternalStore', () => {
  it('holds a value, notifies on a change and not on the same value', () => {
    const store = createExternalStore(1)
    const listener = vi.fn()
    store.subscribe(listener)
    store.set(1)
    expect(listener).not.toHaveBeenCalled()
    store.set(2)
    store.update((current) => current + 1)
    expect(store.get()).toBe(3)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('stops notifying after unsubscribe and after clear', () => {
    const store = createExternalStore('a')
    const first = vi.fn()
    const second = vi.fn()
    const off = store.subscribe(first)
    store.subscribe(second)
    off()
    store.set('b')
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1])
    store.clear()
    store.set('c')
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('notify forces a notification for a value changed in place', () => {
    const list: number[] = []
    const store = createExternalStore(list)
    const listener = vi.fn()
    store.subscribe(listener)
    list.push(1)
    store.notify()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('createChangeSignal', () => {
  it('a listener that unsubscribes while notified does not skip the next one', () => {
    const signal = createChangeSignal()
    const calls: string[] = []
    const off = signal.subscribe(() => { calls.push('a'); off() })
    signal.subscribe(() => calls.push('b'))
    signal.notify()
    signal.notify()
    expect(calls).toEqual(['a', 'b', 'b'])
  })
})
