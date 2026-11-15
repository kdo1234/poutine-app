import { followAbort, withTimeout } from './errors'
/**
 * The one per-request time limit for a network call (W12b, CH7): a request that names no limit stops after
 * `defaultRequestTimeoutMs`, and a caller's own signal still cancels it. A streaming body takes its own
 * (idle) limit instead, because this one covers the whole response.
 */
const defaultRequestTimeoutMs = 30_000

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** `caller` (if any) or the time limit, whichever ends first. */
export function requestSignal(timeoutMs: number = defaultRequestTimeoutMs, caller?: AbortSignal | null): AbortSignal {
  const limit = AbortSignal.timeout(timeoutMs)
  return caller ? AbortSignal.any([caller, limit]) : limit
}

export function fetchWithTimeout(doFetch: FetchImpl, input: RequestInfo | URL, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
  return doFetch(input, { ...init, signal: requestSignal(timeoutMs, init.signal) })
}

/**
 * A request whose time limit covers only the wait for its response (status and headers), not the body:
 * a streamed model reply may run for minutes once it starts. The caller's own signal still ends it at any
 * point. The limit includes a local model's load and prompt evaluation, which come before the first byte.
 */
export async function fetchWithHeaderTimeout(doFetch: FetchImpl, input: RequestInfo | URL, init: RequestInit = {}, timeoutMs: number = defaultRequestTimeoutMs): Promise<Response> {
  const controller = new AbortController()
  const caller = init.signal ?? undefined
  if (caller) followAbort(caller, () => controller.abort(caller.reason))
  const limit = followAbort(withTimeout(undefined, timeoutMs), () => controller.abort(new DOMException('The request timed out before the server answered.', 'TimeoutError')))
  try {
    return await doFetch(input, { ...init, signal: controller.signal })
  } finally {
    // The answer arrived (or failed): the limit no longer applies; the caller's signal keeps following the body.
    limit.stop()
  }
}

/**
 * `work`'s result, or `whenStopped` once `stop` (an abort, a grace window or a deadline ending) settles first. The
 * one place that races a wait against its limit (the hand-rolled-abort ratchet); `work` is left running, so it must
 * catch its own rejection.
 */
export function settleBeforeStop<T, S>(work: Promise<T>, stop: Promise<unknown>, whenStopped: S): Promise<T | S> {
  const stopped = (async () => { await stop; return whenStopped })()
  return Promise.race([work, stopped])
}
