import { describe, expect, it } from 'vitest'
import { HttpError, isHttpError, redactHeaders, redactSecrets, runHttpAttempts } from './httpClient'

describe('redaction', () => {
  it.each([
    ['Authorization: Bearer abcdef123456789', 'Authorization: [redacted]'],
    ['sent header x-api-key=sk-ant-0123456789abcdefgh', 'sent header x-api-key=[redacted]'],
    ['token Bearer abcdefghijklmnop failed', 'token Bearer [redacted] failed'],
    ['key sk-0123456789abcdefghij used', 'key [redacted] used'],
    ['plain failure (502)', 'plain failure (502)'],
  ])('redacts %s', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected)
  })

  it('redacts credential headers and keeps the rest', () => {
    expect(redactHeaders({ Authorization: 'Bearer x', Accept: 'application/json', 'X-Api-Key': 'k' })).toEqual({
      Authorization: '[redacted]',
      Accept: 'application/json',
      'X-Api-Key': '[redacted]',
    })
  })

  it('never lets a credential into an HttpError message', () => {
    const error = new HttpError('network', 'GET /x failed: authorization: Bearer secret-token-12345', { status: 500 })
    expect(error.message).not.toContain('secret-token')
    expect(isHttpError(error)).toBe(true)
    expect(error.status).toBe(500)
    expect(isHttpError(new Error('other'))).toBe(false)
  })
})

describe('runHttpAttempts', () => {
  const policy = { retries: 2, baseMs: 10 }

  it('waits the planned time and tries again until a result is accepted', async () => {
    const waits: number[] = []
    let calls = 0
    const result = await runHttpAttempts({
      policy,
      attempt: async () => { calls += 1; return calls },
      planAfterResult: (value) => (value < 3 ? { waitMs: value * 5 } : undefined),
      sleep: async (ms) => { waits.push(ms) },
    })
    expect(result).toBe(3)
    expect(waits).toEqual([5, 10])
  })

  it('rethrows an error nothing plans a retry for, and discards a retried result', async () => {
    const discarded: number[] = []
    let calls = 0
    await expect(runHttpAttempts({
      policy,
      attempt: async () => { calls += 1; if (calls === 2) throw new Error('boom'); return calls },
      planAfterResult: () => ({ waitMs: 1 }),
      discard: async (value) => { discarded.push(value) },
      sleep: async () => undefined,
    })).rejects.toThrow('boom')
    expect(discarded).toEqual([1])
  })

  it('reports the last attempt and stops with an abort when the signal ends the wait', async () => {
    const seen: boolean[] = []
    const controller = new AbortController()
    await expect(runHttpAttempts({
      policy,
      signal: controller.signal,
      attempt: async () => 1,
      planAfterResult: (_value, { lastAttempt }) => { seen.push(lastAttempt); return { waitMs: 1 } },
      sleep: async () => { controller.abort() },
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(seen).toEqual([false])
  })

  it('lets a plan own its wait', async () => {
    const events: string[] = []
    let calls = 0
    await runHttpAttempts({
      policy,
      attempt: async () => { calls += 1; return calls },
      planAfterResult: (value) => (value < 2 ? { waitMs: 7, wait: async (sleep) => { events.push('before'); await sleep(); events.push('after') } } : undefined),
      sleep: async (ms) => { events.push(`sleep ${ms}`) },
    })
    expect(events).toEqual(['before', 'sleep 7', 'after'])
  })
})
