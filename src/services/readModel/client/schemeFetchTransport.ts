import { indexReadFailure, type DeviceIndexStoreCommand, type IndexChangedEvent, type IndexPortRequest, type ServicePortLike } from './indexWireProtocol'
import { indexValueJson } from './wireValues'
import { isRecord } from '../../../domain/unknownText'
import { decodeJsonOrThrow } from '../../../domain/jsonDecode'

/**
 * The read-model client's port into a device index owner over fetch (READ-6, READ-7): the iOS
 * owner's `poutine-index:` scheme (`PoutineIndexSchemeHandler`) and the browser harness's
 * endpoint (tests/support/deviceIndexDevServer.ts) speak it. It is a `ServicePortLike` for the
 * same transport the desktop's MessagePort uses (`servicePortTransport.ts`): the protocol
 * (`indexWireProtocol.ts`) is defined once, only the carrier differs.
 *
 * - `read` → `POST <base>/read?id=&op=&scope=[&supersedes=]` with the arguments as the body
 *   (`text/plain`, so a cross-scheme fetch needs no preflight); the answer is the outcome JSON
 *   (`IndexReadOutcome`, wire JSON) and becomes the `result` message.
 * - `cancel` aborts that fetch (the owner cancels the read when its request stops).
 * - `store` → `POST <base>/store` with the command as the body.
 * - `subscribe` starts the owner's change broadcasts (`subscribe`: the native event, or the
 *   harness's event stream), each a `changed` message.
 */

export type SchemeFetchPortOptions = {
  /** `poutine-index://index` on iOS; the harness's `/__poutine-index/<session>` in a browser. */
  baseUrl: string
  fetch?: (input: string, init: { method: string; body: string; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>
  /** The owner's change broadcasts; returns the unsubscribe. */
  subscribe(listener: (event: IndexChangedEvent) => void): () => void
}

type Listener = (event: { data: unknown }) => void

export function createSchemeFetchPort(options: SchemeFetchPortOptions): ServicePortLike {
  const listeners = new Set<Listener>()
  const inFlight = new Map<number, AbortController>()
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  let unsubscribe: (() => void) | null = null
  let closed = false

  function deliver(data: unknown) {
    if (closed) return
    for (const listener of [...listeners]) listener({ data })
  }

  async function post(id: number, path: string, body: string) {
    const controller = new AbortController()
    inFlight.set(id, controller)
    try {
      const response = await doFetch(`${options.baseUrl}${path}`, { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, signal: controller.signal })
      const text = await response.text()
      const outcome = decodeJsonOrThrow(text, isRecord)
      if (inFlight.get(id) === controller) deliver({ type: 'result', id, ...outcome })
    } catch {
      // An aborted fetch was cancelled by the transport: it already settled the request.
      if (controller.signal.aborted) return
      deliver({ type: 'result', id, ...indexReadFailure('unavailable') })
    } finally {
      if (inFlight.get(id) === controller) inFlight.delete(id)
    }
  }

  return {
    postMessage(message: unknown) {
      if (closed) return
      const request = message as IndexPortRequest
      switch (request.type) {
        case 'read': {
          const query = new URLSearchParams({ id: String(request.id), op: request.op, scope: JSON.stringify(request.scope) })
          if (request.supersedes) query.set('supersedes', request.supersedes)
          void post(request.id, `/read?${query.toString()}`, indexValueJson(request.args ?? null))
          return
        }
        case 'store':
          void post(request.id, '/store', JSON.stringify(request.command satisfies DeviceIndexStoreCommand))
          return
        case 'cancel':
          inFlight.get(request.id)?.abort()
          inFlight.delete(request.id)
          return
        case 'subscribe':
          unsubscribe ??= options.subscribe((event) => deliver({ type: 'changed', ...event }))
          return
        case 'unsubscribe':
          unsubscribe?.()
          unsubscribe = null
          return
      }
    },
    addEventListener(_type, listener) {
      listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener)
    },
    close() {
      closed = true
      unsubscribe?.()
      unsubscribe = null
      for (const controller of inFlight.values()) controller.abort()
      inFlight.clear()
      listeners.clear()
    },
  }
}
