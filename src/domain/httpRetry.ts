/**
 * The one retry layer (C11, AI12), for every platform. Desktop and iOS both call
 * this; nothing else waits and tries an HTTP call again. A Retry-After of at most
 * 60s is waited out in full (the backoff cap does not shorten it) while the app
 * can show "Rate limited, retrying in Ns" and cancel. A longer hint fails at once
 * and the hint is the error. While the device is offline (src/domain/networkReachability.ts,
 * D2) a failed connection is not retried: the wait could not help, and the error says offline.
 * Process supervision is not this layer.
 */
import { backoffDelayMs, parseRetryAfterMs, type BackoffPolicy } from './backoff'
import { rateLimitHintNotice, rateLimitRetryNotice } from './errorText/http'
import { followAbort, abortError } from './errors'
import { runHttpAttempts } from './httpClient'
import { currentReachability, isOfflineFor } from './networkReachability'

/** A provider retry: exponential with 50–100 % jitter. `maxMs` caps the backoff wait, not Retry-After. */
export type RetryPolicy = BackoffPolicy & { maxMs: number; jitter: 'half' }

export const defaultProviderRetryPolicy: RetryPolicy = { retries: 2, baseMs: 500, maxMs: 8_000, jitter: 'half' }

/** The longest Retry-After this layer will wait (AI12). */
const maxHonouredRetryAfterMs = 60_000

let activeProviderRetryPolicy = defaultProviderRetryPolicy

/** Policy used when a call passes none (tests shorten it). */
export function setProviderRetryPolicy(policy: RetryPolicy) {
  activeProviderRetryPolicy = policy
}

/** 408/425/429, 5xx gateway/overload, and Anthropic's 529 "overloaded". */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status === 500 || status === 502
    || status === 503 || status === 504 || status === 529
}

type RateLimitPlan =
  | { kind: 'wait'; waitMs: number; notice: string }
  | { kind: 'refuse'; hintMs: number; notice: string }

/**
 * What a 429 does. A Retry-After above `maxHintMs` (60s unless a caller passes a
 * shorter test cap) is a refusal. Otherwise the wait is the hint, or the backoff
 * delay when the response has no hint.
 */
function planRateLimitWait(options: {
  retryAfterHeader: string | null | undefined
  attempt: number
  policy: BackoffPolicy
  random?: () => number
  now?: number
  maxHintMs?: number
}): RateLimitPlan {
  const cap = options.maxHintMs ?? maxHonouredRetryAfterMs
  const hinted = parseRetryAfterMs(options.retryAfterHeader, options.now)
  if (hinted !== undefined && hinted > cap) {
    return { kind: 'refuse', hintMs: hinted, notice: rateLimitHintNotice(hinted) }
  }
  const waitMs = hinted ?? backoffDelayMs(options.policy, options.attempt, options.random)
  return { kind: 'wait', waitMs, notice: rateLimitRetryNotice(waitMs) }
}

type HttpRateLimitEvent =
  | { phase: 'wait'; notice: string; waitMs: number; cancel: () => void }
  | { phase: 'refuse'; notice: string; hintMs: number }
  | { phase: 'done' }

type HttpRateLimitHandler = (event: HttpRateLimitEvent) => void

let rateLimitHandler: HttpRateLimitHandler | undefined

/** The app registers the notice. Unset in tests, so a retry does not publish one. */
export function setHttpRateLimitHandler(handler: HttpRateLimitHandler | undefined) {
  rateLimitHandler = handler
}

function notifyRateLimit(event: HttpRateLimitEvent) {
  rateLimitHandler?.(event)
}

export type FetchWithRetryOptions = {
  policy?: RetryPolicy
  signal?: AbortSignal
  /** Injected for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  random?: () => number
  /** The host called; offline stops retries only for an internet host. Absent: offline always stops them. */
  url?: string
  /** Thrown errors worth retrying (connection failures). Default: none. */
  isRetryableError?: (error: unknown) => boolean
}

export async function fetchWithRetry(doFetch: () => Promise<Response>, options: FetchWithRetryOptions = {}): Promise<Response> {
  const policy = options.policy ?? activeProviderRetryPolicy
  const aborted = () => options.signal?.aborted === true
  return runHttpAttempts({
    policy,
    signal: options.signal,
    ...(options.sleep ? { sleep: options.sleep } : {}),
    attempt: doFetch,
    discard: async (response) => {
      // best-effort: cancelling a response body before the next attempt is cleanup
      await response.body?.cancel().catch(() => undefined)
    },
    planAfterError: (error, { attempt, lastAttempt }) => {
      if (lastAttempt || aborted() || !options.isRetryableError?.(error)) return undefined
      if (options.url === undefined ? currentReachability() === 'offline' : isOfflineFor(options.url)) return undefined
      return { waitMs: backoffDelayMs(policy, attempt, options.random) }
    },
    planAfterResult: (response, { attempt, lastAttempt }) => {
      if (response.ok || lastAttempt || aborted() || !isRetryableStatus(response.status)) return undefined
      if (response.status !== 429) return { waitMs: backoffDelayMs(policy, attempt, options.random) }
      const plan = planRateLimitWait({ retryAfterHeader: response.headers.get('retry-after'), attempt, policy, random: options.random })
      if (plan.kind === 'refuse') {
        // best-effort: cancelling a refused response body is cleanup
        void response.body?.cancel().catch(() => undefined)
        notifyRateLimit({ phase: 'refuse', notice: plan.notice, hintMs: plan.hintMs })
        throw new Error(plan.notice)
      }
      return { waitMs: plan.waitMs, wait: (sleep) => waitOutRateLimit(plan, sleep, options.signal) }
    },
  })
}

/** The 429 wait: published as a notice the user can cancel, ended by the caller's own abort too. */
async function waitOutRateLimit(plan: Extract<RateLimitPlan, { kind: 'wait' }>, sleep: (signal?: AbortSignal) => Promise<void>, signal?: AbortSignal): Promise<void> {
  const cancel = new AbortController()
  const followed = signal ? followAbort(signal, () => cancel.abort()) : undefined
  notifyRateLimit({ phase: 'wait', notice: plan.notice, waitMs: plan.waitMs, cancel: () => cancel.abort() })
  try {
    await sleep(cancel.signal)
  } finally {
    followed?.stop()
    notifyRateLimit({ phase: 'done' })
  }
  if (signal?.aborted || cancel.signal.aborted) throw abortError()
}
