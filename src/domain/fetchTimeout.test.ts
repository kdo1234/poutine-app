import { describe, expect, it, vi } from 'vitest'
import { fetchWithHeaderTimeout, fetchWithTimeout, requestSignal, settleBeforeStop } from './fetchTimeout'

describe('fetchWithTimeout', () => {
  const hanging = (_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error('aborted')), { once: true }))

  it('stops a request that never answers at its time limit', async () => {
    await expect(fetchWithTimeout(hanging, 'http://127.0.0.1/x', {}, 20)).rejects.toMatchObject({ name: 'TimeoutError' })
    // (a server that never answers within its 20 ms limit)
  })

  it('still stops at the caller\'s own signal', async () => {
    const caller = new AbortController()
    const pending = fetchWithTimeout(hanging, 'http://127.0.0.1/x', { signal: caller.signal }, 60_000)
    caller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
  })

  it('gives a request with no limit named the default one', () => {
    expect(requestSignal().aborted).toBe(false)
  })
})

describe('settleBeforeStop (55b: the one wait-against-a-limit race)', () => {
  it('answers the work when it settles first, and the stop value when the stop does (abort and grace expiry)', async () => {
    expect(await settleBeforeStop(Promise.resolve('done'), new Promise(() => undefined), 'stopped')).toBe('done')
    let end: () => void = () => undefined
    const stop = new Promise<void>((resolve) => { end = resolve })
    const raced = settleBeforeStop(new Promise<string>(() => undefined), stop, { kind: 'timeout' as const })
    end()
    expect(await raced).toEqual({ kind: 'timeout' })
  })
})

describe('fetchWithHeaderTimeout', () => {
  it('limits only the wait for the answer: a body streaming past the limit is not cut off', async () => {
    let bodySignal: AbortSignal | undefined
    const doFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodySignal = init?.signal ?? undefined
      return new Response('streaming…')
    })
    // A 0 ms limit fires on the next timer turn, after the answer already arrived.
    await fetchWithHeaderTimeout(doFetch, 'http://127.0.0.1:11434/api/chat', {}, 0)
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(bodySignal?.aborted).toBe(false)
  })

  it('still times out a server that never answers, and the caller can stop the body at any time', async () => {
    const neverAnswers = (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })
    await expect(fetchWithHeaderTimeout(neverAnswers, 'http://127.0.0.1:11434/api/chat', {}, 20)).rejects.toMatchObject({ name: 'TimeoutError' })
    const caller = new AbortController()
    let bodySignal: AbortSignal | undefined
    await fetchWithHeaderTimeout(async (_input, init) => { bodySignal = init?.signal ?? undefined; return new Response('x') }, 'http://x', { signal: caller.signal }, 1000)
    caller.abort()
    expect(bodySignal?.aborted).toBe(true)
  })
})
