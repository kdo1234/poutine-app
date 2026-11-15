/**
 * The one network reachability state (D2, V9). The OS signal arrives through
 * `reportOsReachability`: the renderer feed (src/platform/networkReachabilityFeed.ts:
 * navigator.onLine, or NWPathMonitor through the iOS plugin) and, in Electron main,
 * electron/networkReachability.ts over `net.isOnline()`. Both read the same OS
 * network notifier, so main and renderer agree without a bridge. Failed requests
 * are evidence: a request to an internet host that cannot connect while the OS
 * says online makes the state `unknown` until a request gets an answer.
 *
 * The state is a hint, never a gate on correctness: a call is still allowed to
 * fail and report through the error text owner. `offline` stops retries
 * (src/domain/httpRetry.ts) and shows the chrome's offline indicator. Requests to
 * this device or the local network (Ollama, MLX, a paired Mac) are no evidence.
 */
import { isPrivateNetworkHostname, urlHost } from './loopbackUrl'
import { abortError } from './errors'

export type NetworkReachability = 'online' | 'offline' | 'unknown'

type Listener = (state: NetworkReachability) => void

let osState: NetworkReachability = 'unknown'
let failedSinceAnswer = false
let published: NetworkReachability = 'unknown'
const listeners = new Set<Listener>()

function derived(): NetworkReachability {
  if (osState === 'offline') return 'offline'
  return failedSinceAnswer ? 'unknown' : osState
}

function publish() {
  const next = derived()
  if (next === published) return
  published = next
  for (const listener of [...listeners]) listener(next)
}

/** online, offline or unknown (no OS signal yet, or internet requests fail while the OS says online). */
export function currentReachability(): NetworkReachability {
  return published
}

/** Called on every change of `currentReachability()`. Returns the unsubscribe. */
export function subscribeReachability(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The OS signal. Only the platform feeds call this. */
export function reportOsReachability(state: NetworkReachability) {
  // A new OS signal starts the evidence over: failures seen before it say nothing now.
  osState = state
  failedSinceAnswer = false
  publish()
}

/** Whether a request to `url` says anything about the internet connection. */
function isInternetUrl(url: string): boolean {
  const { host, loopback } = urlHost(url)
  if (loopback || !host) return false
  try {
    return !isPrivateNetworkHostname(new URL(url).hostname)
  } catch {
    // best-effort: a URL that does not parse is not an internet URL
    return false
  }
}

/** Offline, and `url` is an internet host: a request to it cannot get through (this device and the LAN still can). */
export function isOfflineFor(url: string): boolean {
  return published === 'offline' && isInternetUrl(url)
}

/**
 * The one way a network caller defers while offline: resolves at once unless the state is `offline` and `url` (when given; else any internet
 * host) is an internet host, else when the state leaves `offline`. An abort rejects with an
 * AbortError. Callers await it before the request; they never test the state themselves.
 */
export function waitUntilOnline(options: { url?: string; signal?: AbortSignal } = {}): Promise<void> {
  const { url, signal } = options
  const offline = () => (url === undefined ? published === 'offline' : isOfflineFor(url))
  if (!offline()) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      stop()
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      finish()
      reject(abortError('The operation was cancelled while offline.'))
    }
    const stop = subscribeReachability(() => {
      if (offline()) return
      finish()
      resolve()
    })
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * `fetchImpl` that defers each request to an internet host while the state is `offline` (`waitUntilOnline`), so a
 * download in main waits for the network instead of failing; an abort of the request's signal ends the wait.
 */
export function fetchWhenOnline<F extends (url: string, init?: RequestInit) => Promise<Response>>(fetchImpl: F): F {
  const waiting = async (url: string, init?: RequestInit) => {
    await waitUntilOnline({ url, signal: init?.signal ?? undefined })
    return fetchImpl(url, init)
  }
  return waiting as F
}

/** A request to `url` got an answer (any HTTP status): the network works. */
export function reportRequestAnswered(url: string) {
  if (!isInternetUrl(url) || !failedSinceAnswer) return
  failedSinceAnswer = false
  publish()
}

/** A request to `url` failed with `error`. Only a connection failure to an internet host counts. */
export function reportRequestFailed(url: string, error: unknown) {
  if (!isInternetUrl(url) || !isNetworkUnreachableError(error)) return
  failedSinceAnswer = true
  publish()
}

/**
 * A connection-level failure: DNS, refused, reset, unreachable, no internet, a proxy or tunnel
 * failure (Chromium `ERR_*` names and Node errno codes), or fetch's own "Failed to fetch".
 */
export const networkUnreachablePattern = /ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|ENOTFOUND|EAI_AGAIN|ERR_CONNECTION_REFUSED|ECONNREFUSED|ERR_CONNECTION_TIMED_OUT|ETIMEDOUT|ERR_TIMED_OUT|ERR_ADDRESS_UNREACHABLE|EHOSTUNREACH|ENETUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_CONNECTION_RESET|ECONNRESET|ERR_CONNECTION_CLOSED|ERR_PROXY_|ERR_TUNNEL_CONNECTION_FAILED/u

const fetchFailure = /^(?:Failed to fetch|fetch failed|Load failed|NetworkError when attempting to fetch resource\.?)$/iu

/** `error` (or one of its causes) is a connection failure, not an HTTP answer or an abort. */
export function isNetworkUnreachableError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (!(current instanceof Error)) return typeof current === 'string' && networkUnreachablePattern.test(current)
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string' && networkUnreachablePattern.test(code)) return true
    if (networkUnreachablePattern.test(current.message) || fetchFailure.test(current.message.trim())) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

/** Tests start from no signal. */
export function resetReachabilityForTests() {
  osState = 'unknown'
  failedSinceAnswer = false
  published = 'unknown'
  listeners.clear()
}
