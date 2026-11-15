import { Readable } from 'node:stream'
import { net, session, type Session } from 'electron'
import { installFetchOnlySessionPolicy } from './browserSessionPolicy'
import { abortError } from '../src/domain/errors'

/**
 * Chromium's network stack through a dedicated in-memory session (`cache: false`, sharing
 * nothing with the app window or the browser panel), for main's own HTTP clients: the system
 * proxy/PAC and the macOS trust store apply, unlike Node's global `fetch`, so a corporate
 * proxy and a company CA work with no setup (docs/technical-guide.md "Corporate networks").
 * The session gets the fetch-only policy (electron/browserSessionPolicy.ts, W4) and is
 * created on the first request (sessions need the app to be ready).
 */
export function fetchOnlySession(partition: string): (url: string, init?: RequestInit) => Promise<Response> {
  const from = fetchOnlySessionFor(partition)
  return (url, init) => sessionFetch(from(), url, init)
}

/** The same session itself, for a client that needs more than `fetch`. */
export function fetchOnlySessionFor(partition: string): () => Session {
  let created: Session | null = null
  return () => {
    created ??= installFetchOnlySessionPolicy(session.fromPartition(partition, { cache: false }))
    return created
  }
}

/**
 * `fetch` through `from`. Electron's session.fetch refuses `redirect: 'manual'` ("Redirect
 * was cancelled", seen in tests/electron/components.e2e.ts), so a request that must not
 * follow a redirect (`manual` or `error`) goes through net.request in manual mode instead.
 */
export function sessionFetch(from: Session, url: string, init?: RequestInit): Promise<Response> {
  if (init?.redirect === 'manual' || init?.redirect === 'error') return requestWithoutRedirects(from, url, init)
  return from.fetch(url, init)
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : abortError('The request was aborted.')
}

function requestBody(body: RequestInit['body']): string | null {
  if (body === undefined || body === null) return null
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  throw new TypeError('A request that does not follow redirects takes a string or URLSearchParams body.')
}

/**
 * `manual` answers a redirect as a 3xx Response with its Location (the shape the callers
 * read); `error` rejects, as fetch does.
 */
function requestWithoutRedirects(from: Session, url: string, init: RequestInit): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const signal = init.signal ?? undefined
    if (signal?.aborted) {
      reject(abortReason(signal))
      return
    }
    const body = requestBody(init.body)
    const request = net.request({ url, method: init.method ?? 'GET', session: from, redirect: 'manual', credentials: 'omit', useSessionCookies: false })
    const headers = new Headers(init.headers)
    if (init.body instanceof URLSearchParams && !headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8')
    for (const [name, value] of headers.entries()) request.setHeader(name, value)
    const onAbort = () => {
      request.abort()
      if (signal) reject(abortReason(signal))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    request.on('redirect', (status, _method, location) => {
      signal?.removeEventListener('abort', onAbort)
      request.abort()
      if (init.redirect === 'error') reject(new TypeError(`fetch failed: the server answered with a redirect (HTTP ${status}).`))
      else resolve(new Response(null, { status, headers: { location } }))
    })
    request.on('response', (message) => {
      const responseHeaders = new Headers()
      for (const [name, value] of Object.entries(message.headers)) {
        for (const item of Array.isArray(value) ? value : [value]) responseHeaders.append(name, item)
      }
      const empty = init.method === 'HEAD' || message.statusCode === 204 || message.statusCode === 304
      const stream = empty ? null : Readable.toWeb(message as unknown as Readable) as unknown as ReadableStream<Uint8Array>
      message.on('end', () => signal?.removeEventListener('abort', onAbort))
      resolve(new Response(stream, { status: message.statusCode, statusText: message.statusMessage, headers: responseHeaders }))
    })
    request.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    if (body !== null) request.write(body)
    request.end()
  })
}
