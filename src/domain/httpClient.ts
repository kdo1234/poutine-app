/**
 * The one HTTP client owner (UI-2, SEC-7): the typed error, the redaction of credentials from anything
 * an error or a log can show, and the retry loop. Transports stay with their owners; the callers
 * (`httpRetry.ts` for provider Responses, `trackerHttp.ts` for tracker requests) decide what a result
 * means and hand this loop a wait plan. Waits come from `backoff.ts`.
 */
import type { BackoffPolicy } from './backoff'
import { abortError } from './errors'

/** `tls`: the tracker's certificate was not trusted (a private CA the system does not trust, an expired or mismatched certificate). */
type HttpErrorCode = 'auth' | 'rate-limited' | 'not-found' | 'http' | 'network' | 'tls' | 'no-credential' | 'invalid'

const secretHeaderName = /^(?:authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key|private-token|x-auth-token|cookie|set-cookie)$/iu
const redactedMark = '[redacted]'

/** `headers` with every credential-bearing value replaced. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, secretHeaderName.test(name) ? redactedMark : value]))
}

const secretTextPatterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key|private-token|x-auth-token|cookie)(["']?\s*[:=]\s*["']?)[^\s"',;]+(?:[ ]+[^\s"',;]+)?/giu, `$1$2${redactedMark}`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gu, `Bearer ${redactedMark}`],
  [/\bsk-[A-Za-z0-9_-]{16,}/gu, redactedMark],
]

/** `text` with authorization values, bearer tokens and `sk-` style keys replaced. */
export function redactSecrets(text: string): string {
  return secretTextPatterns.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
}

export class HttpError extends Error {
  readonly code: HttpErrorCode
  readonly status?: number
  readonly retryAfterMs?: number

  constructor(code: HttpErrorCode, message: string, options: { status?: number; retryAfterMs?: number } = {}) {
    super(redactSecrets(message))
    this.name = 'HttpError'
    this.code = code
    if (options.status !== undefined) this.status = options.status
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
  }
}

export function isHttpError(error: unknown): error is HttpError {
  return error instanceof HttpError
}

/** What to do before the next attempt: wait `waitMs`; `wait` replaces the plain sleep (a notice with a cancel). */
export type HttpWaitPlan = {
  waitMs: number
  wait?: (sleep: (signal?: AbortSignal) => Promise<void>) => Promise<void>
}

export type HttpAttemptsOptions<R> = {
  policy: BackoffPolicy
  /** Runs one attempt. */
  attempt: () => Promise<R>
  /** A plan retries; nothing accepts the result; a throw refuses it. `lastAttempt` is true on the final try. */
  planAfterResult?: (result: R, context: { attempt: number; lastAttempt: boolean }) => HttpWaitPlan | undefined
  /** A plan retries; nothing rethrows the error. */
  planAfterError?: (error: unknown, context: { attempt: number; lastAttempt: boolean }) => HttpWaitPlan | undefined
  /** Cleanup of a result that is being retried (cancel a response body). */
  discard?: (result: R) => Promise<void>
  signal?: AbortSignal
  /** Injected for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

function abortSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

async function waitFor(plan: HttpWaitPlan, sleep: NonNullable<HttpAttemptsOptions<unknown>['sleep']>, signal?: AbortSignal): Promise<void> {
  await (plan.wait ? plan.wait((own) => sleep(plan.waitMs, own)) : sleep(plan.waitMs, signal))
}

/** The one retry loop: attempt, ask the caller's plan, wait, try again. */
export async function runHttpAttempts<R>(options: HttpAttemptsOptions<R>): Promise<R> {
  const sleep = options.sleep ?? abortSleep
  for (let attempt = 0; ; attempt += 1) {
    const context = { attempt, lastAttempt: attempt >= options.policy.retries }
    let plan: HttpWaitPlan | undefined
    let result: R
    try {
      result = await options.attempt()
    } catch (error) {
      plan = options.planAfterError?.(error, context)
      if (!plan) throw error
      await waitFor(plan, sleep, options.signal)
      if (options.signal?.aborted) throw error
      continue
    }
    plan = options.planAfterResult?.(result, context)
    if (!plan) return result
    await options.discard?.(result)
    await waitFor(plan, sleep, options.signal)
    if (options.signal?.aborted) throw abortError()
  }
}
