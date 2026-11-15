/**
 * Renderer side of the desktop provider relay (electron/providerRelay.ts).
 *
 * Model-provider requests that need an API key are sent by the Electron main
 * process, which owns the keys; this module turns the relay's head + chunk
 * events back into a fetch `Response` so ai.ts parses JSON and SSE exactly as
 * it does for a direct fetch. providerRelayAvailable() is false where no
 * relay exists (mobile, tests without a desktop bridge).
 */
import { redactSecrets } from '../domain/httpClient'
import { randomIdText } from '../domain/ids'
import { platformApi } from '../platform/platformApi'
import type { LocalModelRequest, ProviderRelayEvent, ProviderRelayHead, ProviderRelayRequest } from '../platform/agentPlatformTypes'
import { abortError } from '../domain/errors'
import { nowMs } from '../domain/dateKeys'

export type RelayedProvider = ProviderRelayRequest['provider']

/** Errors main reports before any HTTP exchange (missing key, blocked URL…). */
export class ProviderRelayError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(redactSecrets(message))
    this.name = 'ProviderRelayError'
    this.code = code
  }
}

function requestHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  new Headers(headers).forEach((value, name) => { result[name] = value })
  return result
}

export function providerRelayAvailable(): boolean {
  const api = platformApi()
  return Boolean(api?.providerRequestStart && api.onProviderEvent)
}

type RelayTransport<Request extends { requestId: string }> = {
  start: (request: Request) => Promise<ProviderRelayHead>
  abort: ((requestId: string) => unknown) | undefined
  onEvent: (callback: (event: ProviderRelayEvent) => void) => () => void
}

/**
 * Turns one relayed request (head, then chunk events) into a fetch `Response`. Throws
 * ProviderRelayError for relay refusals, a TypeError-like Error for connection failures (so callers wrap
 * it like any fetch failure), and an AbortError when `signal` aborts or the stream is cancelled.
 */
async function relayedResponse<Request extends { requestId: string }>(transport: RelayTransport<Request>, build: (requestId: string) => Request, signal: AbortSignal | undefined): Promise<Response> {
  if (signal?.aborted) throw abortError()

  const requestId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `req_${nowMs().toString(36)}_${randomIdText(10)}`
  const buffered: ProviderRelayEvent[] = []
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let finished = false

  const deliver = (event: ProviderRelayEvent) => {
    if (finished || !controller) return
    if (event.type === 'chunk') controller.enqueue(new Uint8Array(event.chunk))
    else if (event.type === 'end') {
      finished = true
      controller.close()
      cleanup()
    } else {
      finished = true
      controller.error(event.aborted ? abortError() : new Error(event.error))
      cleanup()
    }
  }

  const unsubscribe = transport.onEvent((event) => {
    if (event.requestId !== requestId) return
    if (controller) deliver(event)
    else buffered.push(event)
  })
  const onAbort = () => {
    void transport.abort?.(requestId)
    if (controller && !finished) {
      finished = true
      controller.error(abortError())
      cleanup()
    }
  }
  function cleanup() {
    unsubscribe()
    signal?.removeEventListener('abort', onAbort)
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  let head: ProviderRelayHead
  try {
    head = await transport.start(build(requestId))
  } catch (error) {
    cleanup()
    throw error
  }
  if (signal?.aborted) {
    cleanup()
    throw abortError()
  }
  if (!head.ok) {
    cleanup()
    if (head.code === 'connection') throw new Error(head.error)
    throw new ProviderRelayError(head.code, head.error)
  }

  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController
      for (const event of buffered.splice(0)) deliver(event)
    },
    cancel() {
      if (!finished) void transport.abort?.(requestId)
      finished = true
      cleanup()
    },
  })
  const nullBodyStatus = head.status === 204 || head.status === 205 || head.status === 304
  if (nullBodyStatus) {
    finished = true
    cleanup()
  }
  return new Response(nullBodyStatus ? null : body, { status: head.status, statusText: head.statusText, headers: head.headers })
}

/** Network replacement for keyed provider calls on desktop. */
export async function relayedProviderFetch(provider: RelayedProvider, url: string, init: RequestInit = {}): Promise<Response> {
  const api = platformApi()
  if (!api?.providerRequestStart || !api.onProviderEvent) throw new Error('The desktop provider relay is not available.')
  const start = api.providerRequestStart
  return relayedResponse<ProviderRelayRequest>(
    { start, abort: api.providerRequestAbort, onEvent: api.onProviderEvent },
    (requestId) => ({
      requestId,
      provider,
      url,
      method: init.method === 'GET' ? 'GET' : 'POST',
      headers: requestHeaders(init.headers),
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    }),
    init.signal ?? undefined,
  )
}

export function localModelRelayAvailable(): boolean {
  const api = platformApi()
  return Boolean(api?.localModelRequestStart && api.onLocalModelEvent)
}

/**
 * Network replacement for Ollama and MLX calls on desktop: main checks the target and the path
 * (electron/localModelRelay.ts), the renderer policy has no loopback connect source.
 */
export async function relayedLocalModelFetch(server: LocalModelRequest['server'], url: string, init: RequestInit = {}): Promise<Response> {
  const api = platformApi()
  if (!api?.localModelRequestStart || !api.onLocalModelEvent) throw new Error('The desktop model server relay is not available.')
  const method = (init.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') throw new Error(`The model server relay does not send ${method}.`)
  return relayedResponse<LocalModelRequest>(
    { start: api.localModelRequestStart, abort: api.localModelRequestAbort, onEvent: api.onLocalModelEvent },
    (requestId) => ({
      requestId,
      server,
      url,
      method,
      headers: requestHeaders(init.headers),
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    }),
    init.signal ?? undefined,
  )
}
