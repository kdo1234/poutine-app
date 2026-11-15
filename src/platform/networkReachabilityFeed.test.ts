import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentReachability, resetReachabilityForTests } from '../domain/networkReachability'
import { startNetworkReachabilityFeed } from './networkReachabilityFeed'

function fakeWindow(online: boolean) {
  const target = new EventTarget()
  const navigator = { onLine: online }
  return {
    navigator: navigator as Navigator,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    go(next: boolean) {
      navigator.onLine = next
      target.dispatchEvent(new Event(next ? 'online' : 'offline'))
    },
  }
}

let stop: (() => void) | undefined

afterEach(() => {
  stop?.()
  stop = undefined
  resetReachabilityForTests()
})

describe('the renderer reachability feed (D2)', () => {
  it('reads the web view online flag now and on each online/offline event', () => {
    const win = fakeWindow(true)
    stop = startNetworkReachabilityFeed(null, win)
    expect(currentReachability()).toBe('online')
    win.go(false)
    expect(currentReachability()).toBe('offline')
    win.go(true)
    expect(currentReachability()).toBe('online')
  })

  it('takes the native path monitor instead when the platform has one (iOS), and starts once', () => {
    const win = fakeWindow(true)
    let push: ((state: 'online' | 'offline' | 'unknown') => void) | undefined
    const unsubscribe = vi.fn()
    const api = { onNetworkReachability: vi.fn((callback: typeof push) => { push = callback; return unsubscribe }) }
    stop = startNetworkReachabilityFeed(api, win)
    expect(startNetworkReachabilityFeed(api, win)).toBe(stop)
    expect(api.onNetworkReachability).toHaveBeenCalledTimes(1)
    expect(currentReachability()).toBe('unknown')
    push?.('offline')
    expect(currentReachability()).toBe('offline')
    win.go(true)
    expect(currentReachability()).toBe('offline')
    stop()
    stop = undefined
    expect(unsubscribe).toHaveBeenCalled()
  })
})
