import { createServicePortTransport, type ServicePortLike, type ServicePortTransport } from '../src/services/readModel/client/servicePortTransport'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../src/services/readModel/client/ops'

/**
 * Electron main's own reads of the device index (READ-1): a port into the index service like a
 * window's (the host's `connectPort`), speaking the read-model wire protocol through the same
 * transport the windows use, so main asks the registered bounded operations and never opens or
 * scans anything itself. Used by the browser clip server (its owner picker and owner check).
 * Main is a reader only: the service stays the index's one writer.
 */

/** The parts of Electron's `MessagePortMain` the adapter uses. */
export type MainMessagePort = {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown
  off(event: 'message', listener: (event: { data: unknown }) => void): unknown
  start(): void
  close(): void
}

/** A `MessagePortMain` as the transport's DOM-style port. */
export function servicePortFromMainPort(port: MainMessagePort): ServicePortLike {
  const wrapped = new Map<(event: { data: unknown }) => void, (event: { data: unknown }) => void>()
  return {
    postMessage: (message) => port.postMessage(message),
    addEventListener(_type, listener) {
      const forward = (event: { data: unknown }) => listener({ data: event.data })
      wrapped.set(listener, forward)
      port.on('message', forward)
    },
    removeEventListener(_type, listener) {
      const forward = wrapped.get(listener)
      if (!forward) return
      wrapped.delete(listener)
      port.off('message', forward)
    },
    start: () => port.start(),
    close: () => port.close(),
  }
}

export type MainIndexReaderDeps = {
  /** A new port into the index service (main hands the other end to the service). */
  connect(): ServicePortLike
}

export function createMainIndexReader(deps: MainIndexReaderDeps) {
  let transport: ServicePortTransport | null = null
  function connected() {
    if (!transport) {
      transport = createServicePortTransport()
      transport.attachPort(deps.connect())
    }
    return transport
  }
  return {
    query<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, vaultId: string): Promise<ReadModelOpResult<N>> {
      return connected().execute({ op, args, scope: vaultId }) as Promise<ReadModelOpResult<N>>
    },
    /** The service restarted: the next read goes over a new port (what was waiting is asked again). */
    reconnect() {
      if (transport) transport.attachPort(deps.connect())
    },
    dispose() {
      transport?.dispose()
      transport = null
    },
  }
}
