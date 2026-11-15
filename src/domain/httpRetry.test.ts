import { describe, expect, it, vi } from 'vitest'
import { defaultProviderRetryPolicy, fetchWithRetry, isRetryableStatus, setHttpRateLimitHandler } from './httpRetry'
import { reportOsReachability, resetReachabilityForTests } from './networkReachability'

const policy = { ...defaultProviderRetryPolicy, baseMs: 100, maxMs: 1_000 }

describe('provider retry policy', () => {
  it('retries rate limits, overloads and gateway errors but not client errors', () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504, 529]) expect(isRetryableStatus(status)).toBe(true)
    for (const status of [200, 400, 401, 403, 404, 422]) expect(isRetryableStatus(status)).toBe(false)
  })
})

describe('fetchWithRetry', () => {
  it('retries a 429 honouring Retry-After in full, then returns the success', async () => {
    const sleep = vi.fn(async () => undefined)
    const notices: string[] = []
    setHttpRateLimitHandler((event) => {
      if (event.phase === 'wait') notices.push(event.notice)
    })
    const doFetch = vi.fn()
      .mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'retry-after': '2' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const response = await fetchWithRetry(doFetch, { policy, sleep })
    expect(await response.text()).toBe('ok')
    expect(doFetch).toHaveBeenCalledTimes(2)
    // The hint is 2s. maxMs (1s) does not shorten a Retry-After (AI12).
    expect(sleep).toHaveBeenCalledWith(2_000, expect.any(AbortSignal))
    expect(notices).toEqual(['Rate limited, retrying in 2s'])
    setHttpRateLimitHandler(undefined)
  })

  it('fails at once when Retry-After is over 60s and surfaces the hint', async () => {
    const sleep = vi.fn(async () => undefined)
    const doFetch = vi.fn(async () => new Response('later', { status: 429, headers: { 'retry-after': '90' } }))
    await expect(fetchWithRetry(doFetch, { policy, sleep })).rejects.toMatchObject({
      message: 'Rate limited. Try again in 90s.',
    })
    expect(sleep).not.toHaveBeenCalled()
    expect(doFetch).toHaveBeenCalledTimes(1)
    await expect(fetchWithRetry(doFetch, { policy, sleep })).rejects.toThrow('Rate limited. Try again in 90s.')
  })

  it('cancel during a rate-limit wait aborts the retry', async () => {
    const sleep = vi.fn(async (_ms: number, signal?: AbortSignal) => {
      signal?.throwIfAborted?.()
      if (signal?.aborted) return
    })
    setHttpRateLimitHandler((event) => {
      if (event.phase === 'wait') event.cancel()
    })
    const doFetch = vi.fn(async () => new Response('slow down', { status: 429, headers: { 'retry-after': '2' } }))
    await expect(fetchWithRetry(doFetch, { policy, sleep })).rejects.toMatchObject({ name: 'AbortError' })
    expect(doFetch).toHaveBeenCalledTimes(1)
    setHttpRateLimitHandler(undefined)
  })

  it.each([
    ['an internet host', 'https://api.example.com', 1],
    ['no host named', undefined, 1],
    ['this device, which offline does not cut off', 'http://localhost:4000', 3],
  ])('offline, does not retry a failed connection to %s (D2)', async (_name, url, calls) => {
    reportOsReachability('offline')
    try {
      const failure = new Error('connect ECONNREFUSED')
      const doFetch = vi.fn(async () => { throw failure })
      await expect(fetchWithRetry(doFetch, { policy, sleep: async () => undefined, url, isRetryableError: () => true })).rejects.toBe(failure)
      expect(doFetch).toHaveBeenCalledTimes(calls)
    } finally {
      resetReachabilityForTests()
    }
  })

  it('retries connection failures flagged retryable and gives up after the budget', async () => {
    const sleep = vi.fn(async () => undefined)
    const failure = new Error('connect ECONNREFUSED')
    const doFetch = vi.fn(async () => { throw failure })
    await expect(fetchWithRetry(doFetch, { policy, sleep, isRetryableError: () => true })).rejects.toBe(failure)
    expect(doFetch).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('returns the last retryable response when the budget runs out', async () => {
    const doFetch = vi.fn(async () => new Response('down', { status: 503 }))
    const response = await fetchWithRetry(doFetch, { policy, sleep: async () => undefined })
    expect(response.status).toBe(503)
    expect(doFetch).toHaveBeenCalledTimes(3)
  })

  it('does not retry non-retryable responses or errors, nor after abort', async () => {
    const doFetch = vi.fn(async () => new Response('bad key', { status: 401 }))
    expect((await fetchWithRetry(doFetch, { policy, sleep: async () => undefined })).status).toBe(401)
    expect(doFetch).toHaveBeenCalledTimes(1)

    const refusal = new Error('missing key')
    const refuse = vi.fn(async () => { throw refusal })
    await expect(fetchWithRetry(refuse, { policy, sleep: async () => undefined, isRetryableError: () => false })).rejects.toBe(refusal)
    expect(refuse).toHaveBeenCalledTimes(1)

    const controller = new AbortController()
    const aborting = vi.fn(async () => {
      controller.abort()
      return new Response('busy', { status: 503 })
    })
    const response = await fetchWithRetry(aborting, { policy, sleep: async () => undefined, signal: controller.signal })
    expect(response.status).toBe(503)
    expect(aborting).toHaveBeenCalledTimes(1)
  })
})
