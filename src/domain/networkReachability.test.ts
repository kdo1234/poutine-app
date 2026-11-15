import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  currentReachability,
  isNetworkUnreachableError,
  isOfflineFor,
  reportOsReachability,
  reportRequestAnswered,
  reportRequestFailed,
  resetReachabilityForTests,
  subscribeReachability,
  waitUntilOnline,
  fetchWhenOnline,
} from './networkReachability'

const fetchFailed = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.example.com'), { code: 'ENOTFOUND' }) })

afterEach(() => {
  resetReachabilityForTests()
})

describe('network reachability (D2, V9)', () => {
  it('starts unknown and follows the OS signal, telling each listener once per change', () => {
    const seen: string[] = []
    subscribeReachability((state) => seen.push(state))
    expect(currentReachability()).toBe('unknown')
    reportOsReachability('online')
    reportOsReachability('online')
    reportOsReachability('offline')
    reportOsReachability('online')
    expect(seen).toEqual(['online', 'offline', 'online'])
  })

  it('turns a failed internet request into unknown until a request gets an answer', () => {
    reportOsReachability('online')
    reportRequestFailed('https://api.example.com/v1', fetchFailed)
    expect(currentReachability()).toBe('unknown')
    reportRequestAnswered('https://api.example.com/v1')
    expect(currentReachability()).toBe('online')
  })

  it.each([
    ['this device', 'http://localhost:11434', fetchFailed],
    ['the local network', 'http://192.168.1.20:11434', fetchFailed],
    ['an HTTP answer, not a connection failure', 'https://api.example.com', new Error('401 Unauthorized')],
  ])('takes no evidence from %s', (_name, url, error) => {
    reportOsReachability('online')
    reportRequestFailed(url, error)
    expect(currentReachability()).toBe('online')
  })

  it('is offline only for internet hosts, and a new OS signal starts the evidence over', () => {
    reportOsReachability('offline')
    expect(isOfflineFor('https://api.anthropic.com')).toBe(true)
    expect(isOfflineFor('http://127.0.0.1:11434')).toBe(false)
    reportRequestFailed('https://api.example.com', fetchFailed)
    reportOsReachability('online')
    expect(currentReachability()).toBe('online')
  })

  it('stops calling a listener that unsubscribed', () => {
    const listener = vi.fn()
    const stop = subscribeReachability(listener)
    stop()
    reportOsReachability('offline')
    expect(listener).not.toHaveBeenCalled()
  })

  it.each([
    [fetchFailed, true],
    [new TypeError('Failed to fetch'), true],
    [new Error('net::ERR_INTERNET_DISCONNECTED'), true],
    [Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }), true],
    [new Error('HTTP 500'), false],
    [new DOMException('The operation was aborted.', 'AbortError'), false],
  ])('tells a connection failure from other errors: %s', (error, expected) => {
    expect(isNetworkUnreachableError(error)).toBe(expected)
  })

  it('waitUntilOnline resolves at once online or for a local host, defers offline, and an abort rejects', async () => {
    await expect(waitUntilOnline()).resolves.toBeUndefined()
    reportOsReachability('offline')
    await expect(waitUntilOnline({ url: 'http://127.0.0.1:11434' })).resolves.toBeUndefined()
    let done = false
    const waiting = waitUntilOnline({ url: 'https://api.example.com' }).then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    reportOsReachability('online')
    await waiting
    expect(done).toBe(true)
    reportOsReachability('offline')
    const controller = new AbortController()
    const aborted = waitUntilOnline({ signal: controller.signal })
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('fetchWhenOnline sends an internet request only once the network is back, and a local one at once (R22)', async () => {
    const inner = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok'))
    const fetchImpl = fetchWhenOnline(inner)
    reportOsReachability('offline')
    await fetchImpl('http://127.0.0.1:11434/api')
    expect(inner).toHaveBeenCalledTimes(1)
    const pending = fetchImpl('https://registry.example.com/blob')
    await Promise.resolve()
    expect(inner).toHaveBeenCalledTimes(1)
    reportOsReachability('online')
    await pending
    expect(inner).toHaveBeenCalledTimes(2)
  })
})
