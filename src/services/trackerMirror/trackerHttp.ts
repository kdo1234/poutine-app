/**
 * The HTTP seam between tracker connectors and the network.
 *
 * Connectors build requests with a site-relative `path`; a transport sends
 * them. In the app the transport is the Electron main-process tracker relay
 * (electron/trackerRelay.ts), which adds the site origin and the per-device
 * credential from the secret store — connectors and the renderer never hold
 * a token. Tests use `fetchTrackerTransport` against the mock tracker server.
 *
 * `createTrackerHttpClient` adds the shared policy: JSON bodies, bounded
 * retries on 429 (honouring Retry-After: the tracker did not apply the
 * request) and, for idempotent requests only, on 5xx/network errors, and
 * typed HttpError codes the engine and poller use for backoff. A
 * create (POST) that failed in transit or with a 5xx may have landed, so it is
 * never resent: the engine looks the item up by its marker before creating it
 * again (docs/tracker-mirror.md "A run").
 */
import { HttpError, isHttpError, runHttpAttempts, type HttpWaitPlan } from '../../domain/httpClient'
import { normalizeBaseUrl } from '../../domain/baseUrl'
import { backoffDelayMs, parseRetryAfterMs, type BackoffPolicy } from '../../domain/backoff'
import { errorMessage } from '../../domain/errors.ts'
import { isRecord } from '../../domain/unknownText'
import { decodeJsonOrThrow } from '../../domain/jsonDecode'

type TrackerHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type TrackerRequest = {
  method: TrackerHttpMethod
  /** Site-relative path starting with `/` (no scheme, no host). */
  path: string
  query?: Record<string, string | number | boolean | undefined>
  /** Already-serialized body (JSON text). */
  body?: string
  /** Non-secret headers only (accept, content-type, x-atlassian-token). */
  headers?: Record<string, string>
}

type TrackerResponse = {
  status: number
  /** Lower-cased header names. */
  headers: Record<string, string>
  body: string
}

export type TrackerTransport = (request: TrackerRequest) => Promise<TrackerResponse>

function buildTrackerPath(path: string, query?: TrackerRequest['query']): string {
  if (!query) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value))
  }
  const text = params.toString()
  return text ? `${path}${path.includes('?') ? '&' : '?'}${text}` : path
}

export type TrackerHttpClientOptions = {
  /** Retries after the first attempt for 429, and for 5xx / network on idempotent requests (default 3). */
  maxRetries?: number
  /** A 429 asking to wait longer than this stops the run instead (default 30 s). */
  maxRetryWaitMs?: number
  /** First 5xx/network backoff (doubles per retry, default 500 ms). */
  baseBackoffMs?: number
  sleep?: (ms: number) => Promise<void>
}

export type TrackerJsonRequest = Omit<TrackerRequest, 'body'> & {
  json?: unknown
  /** Safe to send twice (default: GET, PUT and DELETE). A POST that only reads
   *  (a search, a GraphQL query) or sets a state (add a tag) says so here. */
  idempotent?: boolean
}

/** Whether a request may be resent after a 5xx or a network failure. */
function trackerRequestIdempotent(request: Pick<TrackerJsonRequest, 'method' | 'idempotent'>): boolean {
  return request.idempotent ?? (request.method === 'GET' || request.method === 'PUT' || request.method === 'DELETE')
}

export type TrackerHttpClient = {
  /** Sends a request and parses a JSON response (null for 204/empty). */
  json<T>(request: TrackerJsonRequest): Promise<T>
  /** The same, with the response headers (pagination headers such as
   *  GitLab's `x-next-page`). */
  jsonWithHeaders<T>(request: TrackerJsonRequest): Promise<{ data: T; headers: Record<string, string> }>
}

function describe(request: TrackerRequest) {
  return `${request.method} ${request.path}`
}

function errorMessageFromBody(body: string): string {
  try {
    const parsed = decodeJsonOrThrow(body, isRecord)
    // OAuth-style bodies (GitLab tokens): the description says what is wrong.
    if (typeof parsed.error_description === 'string' && parsed.error_description) return parsed.error_description
    if (typeof parsed.error === 'string') return parsed.error
    if (typeof parsed.message === 'string') return parsed.message
    if (Array.isArray(parsed.errorMessages) && typeof parsed.errorMessages[0] === 'string') return parsed.errorMessages[0]
    if (Array.isArray(parsed.errors)) {
      const first = parsed.errors[0] as { message?: unknown } | undefined
      if (typeof first?.message === 'string') return first.message
    }
  } catch {
    // best-effort: an error body that is not JSON keeps the HTTP status
  }
  return body.slice(0, 200)
}

export function createTrackerHttpClient(transport: TrackerTransport, options: TrackerHttpClientOptions = {}): TrackerHttpClient {
  const maxRetryWaitMs = options.maxRetryWaitMs ?? 30_000
  // Uncapped doubling: the retry count bounds it.
  const backoff: BackoffPolicy = { retries: options.maxRetries ?? 3, baseMs: options.baseBackoffMs ?? 500 }

  function planAfterResult(request: TrackerRequest, idempotent: boolean) {
    return (response: TrackerResponse, { attempt, lastAttempt }: { attempt: number; lastAttempt: boolean }): HttpWaitPlan | undefined => {
      const { status } = response
      if (status >= 200 && status < 300) return undefined
      if (status === 401 || status === 403) {
        throw new HttpError('auth', `The tracker refused the credentials (${status}): ${errorMessageFromBody(response.body)}`, { status })
      }
      if (status === 404) throw new HttpError('not-found', `${describe(request)}: not found`, { status })
      if (status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers['retry-after']) ?? backoffDelayMs(backoff, attempt)
        if (!lastAttempt && retryAfterMs <= maxRetryWaitMs) return { waitMs: retryAfterMs }
        throw new HttpError('rate-limited', `The tracker is rate limiting requests; retry in ${Math.ceil(retryAfterMs / 1000)} s.`, { status, retryAfterMs })
      }
      if (status >= 500 && idempotent && !lastAttempt) return { waitMs: backoffDelayMs(backoff, attempt) }
      throw new HttpError('http', `${describe(request)} failed (${status}): ${errorMessageFromBody(response.body)}`, { status })
    }
  }

  async function send(request: TrackerRequest, idempotent: boolean): Promise<TrackerResponse> {
    try {
      return await runHttpAttempts({
        policy: backoff,
        attempt: () => transport(request),
        planAfterResult: planAfterResult(request, idempotent),
        planAfterError: (error, { attempt, lastAttempt }) => (!isHttpError(error) && idempotent && !lastAttempt ? { waitMs: backoffDelayMs(backoff, attempt) } : undefined),
        ...(options.sleep ? { sleep: options.sleep } : {}),
      })
    } catch (error) {
      if (isHttpError(error)) throw error
      throw new HttpError('network', `${describe(request)} failed: ${errorMessage(error)}`)
    }
  }

  async function jsonWithHeaders<T>(request: TrackerJsonRequest): Promise<{ data: T; headers: Record<string, string> }> {
    const { json, idempotent: _idempotent, ...rest } = request
    const headers: Record<string, string> = { accept: 'application/json', ...(rest.headers ?? {}) }
    const body = json === undefined ? undefined : JSON.stringify(json)
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await send({ ...rest, headers, ...(body !== undefined ? { body } : {}) }, trackerRequestIdempotent(request))
    if (!response.body.trim()) return { data: null as T, headers: response.headers }
    try {
      return { data: decodeJsonOrThrow(response.body, (value): value is T => isRecord(value) || Array.isArray(value)), headers: response.headers }
    } catch {
      throw new HttpError('http', `${describe(request)} returned a response that is not JSON.`, { status: response.status })
    }
  }

  return {
    async json<T>(request: TrackerJsonRequest): Promise<T> {
      return (await jsonWithHeaders<T>(request)).data
    },
    jsonWithHeaders,
  }
}

/** A transport that calls `baseUrl` directly with a bearer token — for tests
 *  and the mock tracker only; the app goes through the main-process relay. */
export function fetchTrackerTransport(baseUrl: string, token: string, fetchImpl: typeof fetch = fetch): TrackerTransport {
  const origin = normalizeBaseUrl(baseUrl)
  return async (request) => {
    const response = await fetchImpl(`${origin}${buildTrackerPath(request.path, request.query)}`, {
      method: request.method,
      headers: { ...(request.headers ?? {}), authorization: `Bearer ${token}` },
      ...(request.body !== undefined ? { body: request.body } : {}),
    })
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value })
    return { status: response.status, headers, body: await response.text() }
  }
}
