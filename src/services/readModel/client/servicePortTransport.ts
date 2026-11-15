import { vaultScopeIds } from '../vaultScope'
import type { ReadModelOpArgs } from './ops'
import { indexReadMessage, indexReadReasonFrom, type DeviceIndexStoreCommand, type ServicePortLike } from './indexWireProtocol'
import { unpackIndexValue } from './wireValues'
import { asError } from '../../../domain/errors'
import {
  readModelAbortError,
  ReadModelUnavailableError,
  type ReadModelChange,
  type ReadModelChangeEvent,
  type ReadModelChangeListener,
  type ReadModelFieldTransition,
  type ReadModelTransport,
} from './types'
import { logRuntimeError } from '../../logger'

/**
 * The read-model client's transport into the device index (READ-6, READ-7), over a port that
 * speaks `indexWireProtocol.ts`: on the desktop the window's MessagePort into the index service
 * (electron/indexService/), on iOS and in the browser harness the scheme fetch port
 * (`schemeFetchTransport.ts`). One message per read-model operation; the owner runs the same op
 * registry (ops.ts) on a reader thread over the one index of every vault, so a multi-vault
 * scope is one SQL query there (rows tagged with their vault). The window holds no index and
 * indexes nothing.
 *
 * - Requests carry the query cache's slot as `supersedes`; an aborted request is cancelled in
 *   the service and rejects at once with an abort.
 * - Answers arrive packed (wireValues.ts) and are unpacked here. `unavailable` (a vault with no
 *   built index yet, READ-5) rejects with `ReadModelUnavailableError`; a vault this window
 *   learned is a copy of another folder's vault rejects with that error (`refuseVault`).
 * - A vault the window is switching to under a new id (an unstamped vault given its durable
 *   id, a copy given its own) holds its reads until the owner holds it under that id and can
 *   answer them (`holdVault`): no `unavailable` and no empty list while the owner re-keys.
 * - Change broadcasts `{ vaultId, indexVersion, changed, transitions }` become client change
 *   events (the query cache invalidates by them); a long list of changes is `*`.
 * - A new port (the service restarted) replaces the old one: requests still waiting are sent
 *   again on it, and every vault the window read is invalidated.
 * - Multi-vault list reads name each vault's own current user (`vaultCurrentUserIds`): "my
 *   tasks" in a session answers in every vault, one SQL query (READ-1).
 */

/** One mounted vault the window reads, primary first (the session's current user is the primary's), and its own current user. */
export type ServiceVaultSource = { vaultId: string; currentUserId?: string }

export type {  ServicePortLike }

export interface ServicePortTransport extends ReadModelTransport {
  /** The window's mounted vaults and their current users (multi-vault "my tasks"). */
  setSources(sources: readonly ServiceVaultSource[]): void
  /** Hands the transport a (new) port into the service. */
  attachPort(port: ServicePortLike): void
  /** Reads of `vaultId` reject with `error` (the folder is a copy of another folder's vault: CopiedVaultError). */
  refuseVault(vaultId: string, error: Error | null): void
  /**
   * Reads of `vaultId` wait (unsent) until `ready` settles: the window switches to a vault id
   * the owner may not hold yet (it re-keys the vault first). A later hold of the id replaces it.
   */
  holdVault(vaultId: string, ready: Promise<unknown>): void
  /** Announces a change the service does not broadcast (a vault's current user changed). */
  notifyChanged(vaultId: string, changed: readonly ReadModelChange[]): void
  /**
   * Read-your-writes: resolves true once a change event of `vaultId` at `indexVersion` or later
   * arrived; false when it did not within `timeoutMs` (or the transport was disposed), so the
   * caller knows a read made next may not hold the write.
   */
  awaitIndexVersion(vaultId: string, indexVersion: number, timeoutMs?: number): Promise<boolean>
  /** A write to the service's app-local stores (usage telemetry, embedding vectors). */
  store(command: DeviceIndexStoreCommand): Promise<unknown>
  dispose(): void
}

type Pending = {
  message: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  vaultIds: string[]
}

/** More changed objects than this in one event invalidate the vault wholesale. */
const maxListedChanges = 200

function eventFromMessage(message: Record<string, unknown>): ReadModelChangeEvent | null {
  if (typeof message.vaultId !== 'string' || !Array.isArray(message.changed)) return null
  const changed = (message.changed as ReadModelChange[]).filter((change) => change && typeof change.kind === 'string')
  return {
    vaultId: message.vaultId,
    indexVersion: typeof message.indexVersion === 'number' ? message.indexVersion : 0,
    changed: changed.length > maxListedChanges ? [{ kind: '*' }] : changed.map((change) => (change.id ? { kind: change.kind, id: change.id } : { kind: change.kind })),
    ...(typeof message.source === 'string' ? { source: message.source } : {}),
    ...(Array.isArray(message.transitions) ? { transitions: message.transitions as ReadModelFieldTransition[] } : {}),
  }
}

/**
 * The session's current-user filter value, renamed per vault where a vault's own user differs
 * (READ-1). The session's user is the primary's (the first source); every other vault answers
 * "mine" with its own current user, and a vault with none (or not yet known) with '' — it
 * matches no "mine" rows, never the primary's person id.
 */
export function withVaultCurrentUsers(args: unknown, vaultIds: readonly string[], sources: readonly ServiceVaultSource[]): unknown {
  const listArgs = args as ReadModelOpArgs<'listRows'> | undefined
  const filters = listArgs?.input?.filters as Record<string, unknown> | undefined
  const sessionUser = typeof filters?.currentUserId === 'string' ? filters.currentUserId : ''
  if (!listArgs?.input || !filters || !sessionUser) return args
  const primaryVaultId = sources[0]?.vaultId
  const byVault: Record<string, string> = {}
  for (const vaultId of vaultIds) {
    if (vaultId === primaryVaultId) continue
    const own = sources.find((source) => source.vaultId === vaultId)?.currentUserId ?? ''
    if (own !== sessionUser) byVault[vaultId] = own
  }
  if (Object.keys(byVault).length === 0) return args
  return { ...listArgs, input: { ...listArgs.input, filters: { ...filters, vaultCurrentUserIds: byVault } } }
}

export function createServicePortTransport(): ServicePortTransport {
  const listeners = new Set<ReadModelChangeListener>()
  const pending = new Map<number, Pending>()
  const refused = new Map<string, Error>()
  const held = new Map<string, Promise<void>>()
  const seenVersion = new Map<string, number>()
  const versionWaiters = new Set<{ vaultId: string; version: number; resolve: (seen: boolean) => void }>()
  const readVaults = new Set<string>()
  let sources: readonly ServiceVaultSource[] = []
  let port: ServicePortLike | null = null
  let nextId = 1
  let disposed = false

  function emit(event: ReadModelChangeEvent) {
    if (event.changed.length === 0) return
    seenVersion.set(event.vaultId, Math.max(seenVersion.get(event.vaultId) ?? 0, event.indexVersion))
    for (const waiter of [...versionWaiters]) {
      if (waiter.vaultId === event.vaultId && event.indexVersion >= waiter.version) {
        versionWaiters.delete(waiter)
        waiter.resolve(true)
      }
    }
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch (error) {
        logRuntimeError('index.change_listener_failed', error)
        // One listener's failure must not keep the others stale.
      }
    }
  }

  function settle(id: number, message: Record<string, unknown>) {
    const waiting = pending.get(id)
    if (!waiting) return
    pending.delete(id)
    if (message.ok === true) {
      waiting.resolve(unpackIndexValue(message.value))
      return
    }
    const reason = indexReadReasonFrom(message.reason)
    if (reason === 'cancelled') waiting.reject(readModelAbortError())
    else if (reason === 'unavailable' || reason === 'closed') waiting.reject(new ReadModelUnavailableError(waiting.vaultIds, indexReadMessage(reason)))
    else waiting.reject(new Error(indexReadMessage(reason)))
  }

  const onMessage = (event: { data: unknown }) => {
    const message = event.data as Record<string, unknown> | null
    if (!message || typeof message !== 'object') return
    if (message.type === 'result' && typeof message.id === 'number') settle(message.id, message)
    else if (message.type === 'changed') {
      const change = eventFromMessage(message)
      if (change) emit(change)
    }
  }

  function send(message: Record<string, unknown>) {
    port?.postMessage(message)
  }

  const transport: ServicePortTransport = {
    execute(request, options = {}) {
      const { signal } = options
      if (disposed) return Promise.reject(new ReadModelUnavailableError(vaultScopeIds(request.scope), 'The window is closing.'))
      if (signal?.aborted) return Promise.reject(readModelAbortError())
      const vaultIds = vaultScopeIds(request.scope)
      const holds = vaultIds.flatMap((vaultId) => held.get(vaultId) ?? [])
      if (holds.length > 0) {
        // Sent once the owner holds the vault under this id (or the request is aborted first).
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(readModelAbortError())
          signal?.addEventListener('abort', onAbort, { once: true })
          void (async () => {
            await Promise.all(holds)
            signal?.removeEventListener('abort', onAbort)
            if (signal?.aborted) return
            void (async () => {
              try {
                resolve(await transport.execute(request, options))
              } catch (error) {
                reject(asError(error))
              }
            })()
          })()
        })
      }
      for (const vaultId of vaultIds) {
        const refusal = refused.get(vaultId)
        if (refusal) return Promise.reject(refusal)
      }
      if (vaultIds.length === 0) return Promise.reject(new ReadModelUnavailableError([], 'No vault is open.'))
      for (const vaultId of vaultIds) readVaults.add(vaultId)
      const id = nextId++
      const args = typeof request.scope === 'string' || request.op !== 'listRows' ? request.args : withVaultCurrentUsers(request.args, vaultIds, sources)
      const message = { type: 'read', id, op: request.op, args, scope: request.scope, ...(options.supersedes ? { supersedes: options.supersedes } : {}) }
      return new Promise((resolve, reject) => {
        pending.set(id, { message, resolve, reject, vaultIds })
        signal?.addEventListener('abort', () => {
          if (!pending.has(id)) return
          pending.delete(id)
          send({ type: 'cancel', id })
          reject(readModelAbortError())
        }, { once: true })
        send(message)
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setSources(next) {
      const before = sources
      sources = [...next]
      // "My tasks" in a session names each vault's own current user: a change re-asks.
      for (const source of sources) {
        const previous = before.find((entry) => entry.vaultId === source.vaultId)
        if (previous && (previous.currentUserId ?? '') !== (source.currentUserId ?? '')) emit({ vaultId: source.vaultId, changed: [{ kind: '*' }], indexVersion: seenVersion.get(source.vaultId) ?? 0 })
      }
    },
    attachPort(next) {
      if (disposed) {
        next.close()
        return
      }
      const previous = port
      if (previous) {
        previous.removeEventListener('message', onMessage)
        previous.close()
      }
      port = next
      next.addEventListener('message', onMessage)
      next.start?.()
      next.postMessage({ type: 'subscribe' })
      // A new service (or a new port): what was waiting is asked again, and every answer the
      // window holds may be stale.
      for (const waiting of pending.values()) next.postMessage(waiting.message)
      if (previous) for (const vaultId of readVaults) emit({ vaultId, changed: [{ kind: '*' }], indexVersion: seenVersion.get(vaultId) ?? 0 })
    },
    holdVault(vaultId, ready) {
      const release = async () => {
        await Promise.allSettled([ready])
        if (held.get(vaultId) === hold) held.delete(vaultId)
      }
      const hold: Promise<void> = release()
      held.set(vaultId, hold)
    },
    refuseVault(vaultId, error) {
      if (error) refused.set(vaultId, error)
      else refused.delete(vaultId)
      emit({ vaultId, changed: [{ kind: '*' }], indexVersion: seenVersion.get(vaultId) ?? 0 })
    },
    notifyChanged(vaultId, changed) {
      emit({ vaultId, changed: [...changed], indexVersion: seenVersion.get(vaultId) ?? 0 })
    },
    awaitIndexVersion(vaultId, indexVersion, timeoutMs = 5_000) {
      if ((seenVersion.get(vaultId) ?? 0) >= indexVersion) return Promise.resolve(true)
      return new Promise<boolean>((resolve) => {
        const waiter = { vaultId, version: indexVersion, resolve: (seen: boolean) => { clearTimeout(timer); resolve(seen) } }
        const timer = setTimeout(() => {
          versionWaiters.delete(waiter)
          resolve(false)
        }, timeoutMs)
        versionWaiters.add(waiter)
      })
    },
    store(command) {
      if (disposed || !port) return Promise.reject(new Error('The device index service is not connected.'))
      const id = nextId++
      const message = { type: 'store', id, command }
      return new Promise((resolve, reject) => {
        pending.set(id, { message, resolve, reject, vaultIds: [command.vaultId] })
        send(message)
      })
    },
    dispose() {
      disposed = true
      for (const waiting of pending.values()) waiting.reject(readModelAbortError())
      pending.clear()
      for (const waiter of versionWaiters) waiter.resolve(false)
      versionWaiters.clear()
      listeners.clear()
      if (port) {
        port.removeEventListener('message', onMessage)
        port.close()
        port = null
      }
    },
  }
  return transport
}

/**
 * Connects a transport to the device index service through the platform (desktop preload):
 * asks for a port (`connectIndexService`, which answers the port's id and the preload's
 * per-load secret) and takes the `poutine:index-service-port` window message carrying that id —
 * it may arrive before the answer — and any port main sends as a `reconnect` (the service
 * restarted). A port someone else in the page asked for is left alone. Returns the disconnect.
 *
 * SEC-1: a MessagePort can't cross contextBridge, so the preload hands it over as a window
 * message, which any frame in the page (a nested frame) could also post. A port is taken
 * only from a message this window posted to itself (`event.source` is the window), from the
 * app's own origin, carrying the secret the preload answered through contextBridge — which no
 * frame can read. Everything else is ignored, so a frame can't swap in a port of its own.
 */
export function connectServicePortTransport(
  transport: ServicePortTransport,
  connect: () => Promise<unknown>,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
  origin: string = typeof location === 'undefined' ? '' : location.origin,
): () => void {
  const arrived = new Map<string, { port: ServicePortLike; secret: string }>()
  let ownPortId: string | null = null
  let secret: string | null = null
  const fromPreload = (event: MessageEvent) => event.source === (target as unknown) && event.origin === origin
  const onWindowMessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown; portId?: unknown; reconnect?: unknown; secret?: unknown } | null
    if (!data || data.type !== 'poutine:index-service-port' || !fromPreload(event)) return
    const [port] = event.ports
    if (!port) return
    const portId = typeof data.portId === 'string' ? data.portId : ''
    const carried = typeof data.secret === 'string' ? data.secret : ''
    if (!carried) return
    if (secret === null) {
      // Before the connect answer: hold the port until the secret can be checked.
      if (portId) arrived.set(portId, { port: port as unknown as ServicePortLike, secret: carried })
      return
    }
    if (carried !== secret) return
    if (data.reconnect === true || portId === ownPortId) transport.attachPort(port as unknown as ServicePortLike)
  }
  target.addEventListener('message', onWindowMessage as EventListener)
  void (async () => {
    let answer
    try {
      answer = await connect()
    } catch (error) {
      logRuntimeError('index.port_connect_failed', error)
      return
    }
    const { portId, secret: answered } = (answer ?? {}) as { portId?: unknown; secret?: unknown }
    if (typeof portId !== 'string' || !portId || typeof answered !== 'string' || !answered) {
      arrived.clear()
      return
    }
    ownPortId = portId
    secret = answered
    const early = arrived.get(portId)
    arrived.clear()
    if (early && early.secret === answered) transport.attachPort(early.port)
  })()
  return () => target.removeEventListener('message', onWindowMessage as EventListener)
}
