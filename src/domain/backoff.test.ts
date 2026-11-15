import { describe, expect, it } from 'vitest'
import { backoffDelayMs, mayRetry, parseRetryAfterMs, type BackoffPolicy } from './backoff'

const half: BackoffPolicy = { retries: 2, baseMs: 100, maxMs: 1_000, jitter: 'half' }

describe('backoffDelayMs (C10)', () => {
  it.each<[string, BackoffPolicy, number, number, number]>([
    ['exponential, full jitter draw', half, 0, 1, 100],
    ['exponential doubles', half, 1, 1, 200],
    ['half jitter takes 50 % at the low draw', half, 1, 0, 100],
    ['the cap holds before jitter', half, 10, 1, 1_000],
    ['uncapped doubling', { retries: 3, baseMs: 500 }, 3, 0, 4_000],
    ['a negative attempt is the first', { retries: 3, baseMs: 500 }, -1, 0, 500],
    ['linear adds the base', { retries: 8, baseMs: 40, growth: 'linear' }, 2, 0, 120],
    ['constant keeps the base', { retries: 2, baseMs: 600, growth: 'constant' }, 5, 0, 600],
    ['a spread adds whole ms', { retries: 3, baseMs: 400, growth: 'constant', jitter: { spreadMs: 1200 } }, 0, 0.999, 400 + 1198],
  ])('%s', (_name, policy, attempt, draw, expected) => {
    expect(backoffDelayMs(policy, attempt, () => draw)).toBe(expected)
  })

  it('allows a retry until the policy\'s retries are spent', () => {
    expect([0, 1, 2].map((done) => mayRetry(half, done))).toEqual([true, true, false])
  })
})

describe('parseRetryAfterMs (C10)', () => {
  it.each<[string | null | undefined, number | undefined]>([
    ['3', 3_000],
    ['1.5', 1_500],
    [new Date(15_000).toUTCString(), 5_000],
    [new Date(1_000).toUTCString(), 0],
    [null, undefined],
    ['', undefined],
    ['soon', undefined],
  ])('%s', (value, expected) => {
    expect(parseRetryAfterMs(value, 10_000)).toBe(expected)
  })
})
