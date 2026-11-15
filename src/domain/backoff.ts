import { nowMs } from './dateKeys.ts'
/**
 * The one backoff policy and the one `Retry-After` parser (C10). Every retry in the app (provider
 * and tracker HTTP, the tracker mirror and scheduler, LAN sync, the deferred vault refresh, the
 * dev renderer load, the vault instance claim, the commit retry, the durable rename) names a {@link BackoffPolicy}
 * and asks {@link backoffDelayMs} for its wait. Process supervision (restarting a helper child)
 * is not a retry and stays separate.
 */
export type BackoffPolicy = {
  /** Retries after the first attempt. */
  retries: number
  /** The wait before the first retry (attempt 0). */
  baseMs: number
  /** The longest wait before jitter; uncapped when absent. */
  maxMs?: number
  /** 'exponential' (default) doubles the wait each attempt, 'linear' adds `baseMs`, 'constant' keeps it. */
  growth?: 'exponential' | 'linear' | 'constant'
  /** 'half': a random 50–100 % of the wait; `{ spreadMs }`: plus a random 0 to `spreadMs` (whole ms). None by default. */
  jitter?: 'half' | { spreadMs: number }
}

const growthFactor = {
  exponential: (attempt: number) => 2 ** attempt,
  linear: (attempt: number) => attempt + 1,
  constant: () => 1,
}

/** The wait before retry `attempt` (0-based) under `policy`. */
export function backoffDelayMs(policy: BackoffPolicy, attempt: number, random: () => number = Math.random): number {
  const step = Math.min(policy.maxMs ?? Number.POSITIVE_INFINITY, policy.baseMs * growthFactor[policy.growth ?? 'exponential'](Math.max(0, attempt)))
  if (policy.jitter === 'half') return Math.round(step * (0.5 + 0.5 * random()))
  if (policy.jitter) return step + Math.floor(random() * policy.jitter.spreadMs)
  return step
}

/** Whether `policy` allows another retry after `retriesDone` retries. */
export function mayRetry(policy: BackoffPolicy, retriesDone: number): boolean {
  return retriesDone < policy.retries
}

/** A `Retry-After` header as milliseconds (delta-seconds or an HTTP date); undefined when absent or invalid. */
export function parseRetryAfterMs(value: string | null | undefined, now: number = nowMs()): number | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (/^\d+(\.\d+)?$/u.test(trimmed)) return Math.round(Number(trimmed) * 1_000)
  const at = Date.parse(trimmed)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}
