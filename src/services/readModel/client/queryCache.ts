import { readModelScopeKey } from './client'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from './ops'
import { changeAffects, readModelDependency, type ReadModelDependency } from './queryDependencies'
import { isAbortError } from '../../../domain/errors'
import { type ReadModelChangeEvent, type ReadModelClient, type ReadModelReadState } from './types'
import { vaultScopeIds, type VaultScope } from '../vaultScope'
import { stableJsonValue } from '../../../domain/stableJson'

type ReadModelQuerySnapshot<T> = ReadModelReadState<T>

type Entry = {
  key: string
  op: ReadModelOpName
  args: unknown
  scope: VaultScope
  vaultIds: string[]
  dependency: ReadModelDependency
  snapshot: ReadModelQuerySnapshot<unknown>
  stale: boolean
  generation: number
  controller: AbortController | null
  inFlight: Promise<void> | null
  subscribers: Set<() => void>
  lastUsed: number
}

export type ReadModelQueryKey = string

export function readModelQueryKey(op: ReadModelOpName, args: unknown, scope: VaultScope): ReadModelQueryKey {
  return `${op}|${readModelScopeKey(scope)}|${stableJsonValue(args)}`
}

const loadingSnapshot: ReadModelQuerySnapshot<never> = Object.freeze({ data: undefined, status: 'loading', error: undefined, isFetching: true })

export interface ReadModelQueryCache {
  readonly client: ReadModelClient
  /** The entry for a question (created on first ask; no request until something subscribes). */
  key<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, scope: VaultScope): ReadModelQueryKey
  snapshot<N extends ReadModelOpName>(key: ReadModelQueryKey): ReadModelQuerySnapshot<ReadModelOpResult<N>>
  /** Subscribes to an entry; the first subscriber of a missing or stale answer starts its request. */
  subscribe(key: ReadModelQueryKey, listener: () => void): () => void
  /** Marks matching entries stale and refetches the subscribed ones (a client change event). */
  invalidate(event: Pick<ReadModelChangeEvent, 'vaultId' | 'changed'>): void
  /** Answers `key` now if its answer is missing or stale (dedupes with a request in flight). */
  load(key: ReadModelQueryKey): Promise<void>
  /** Asks every subscribed read that failed again (a list's Retry, SE8). */
  retryFailed(): void
  dispose: () => void
}

export function createReadModelQueryCache(client: ReadModelClient, options: { maxIdleEntries?: number } = {}): ReadModelQueryCache {
  const maxIdleEntries = Math.max(0, options.maxIdleEntries ?? 300)
  const entries = new Map<ReadModelQueryKey, Entry>()
  let useClock = 0
  let disposed = false

  function publish(entry: Entry, snapshot: ReadModelQuerySnapshot<unknown>) {
    entry.snapshot = snapshot
    for (const listener of [...entry.subscribers]) listener()
  }

  function prune() {
    const idle = [...entries.values()].filter((entry) => entry.subscribers.size === 0 && !entry.controller)
    if (idle.length <= maxIdleEntries) return
    idle.sort((left, right) => left.lastUsed - right.lastUsed)
    for (const entry of idle.slice(0, idle.length - maxIdleEntries)) entries.delete(entry.key)
  }

  function start(entry: Entry): Promise<void> {
    entry.controller?.abort()
    const controller = new AbortController()
    const generation = entry.generation + 1
    entry.generation = generation
    entry.controller = controller
    entry.stale = false
    if (!entry.snapshot.isFetching) publish(entry, { ...entry.snapshot, isFetching: true })
    // The entry is the query slot: its refetch supersedes its request in flight where the reads run.
    const request = client.query(entry.op, entry.args as never, entry.scope, { signal: controller.signal, supersedes: entry.key })
    const settle = async () => {
      try {
        let data: Awaited<typeof request>
        try {
          data = await request
        } catch (error) {
          if (entry.generation !== generation || disposed) return
          entry.controller = null
          if (isAbortError(error)) {
            publish(entry, { ...entry.snapshot, isFetching: false })
            return
          }
          // A failed read shows as failed (READ-5), never as the last answer passing for current.
          publish(entry, { data: undefined, status: 'error', error, isFetching: false })
          return
        }
        if (entry.generation !== generation || disposed) return
        entry.controller = null
        publish(entry, { data, status: 'success', error: undefined, isFetching: false })
      } finally {
        if (entry.inFlight === settled) entry.inFlight = null
        prune()
      }
    }
    const settled = settle()
    entry.inFlight = settled
    return settled
  }

  function entryFor(key: ReadModelQueryKey): Entry | undefined {
    return entries.get(key)
  }

  const cache: ReadModelQueryCache = {
    client,
    key(op, args, scope) {
      const key = readModelQueryKey(op, args, scope)
      if (!entries.has(key)) {
        entries.set(key, {
          key,
          op,
          args,
          scope,
          vaultIds: vaultScopeIds(scope),
          dependency: readModelDependency(op, args),
          snapshot: loadingSnapshot,
          stale: true,
          generation: 0,
          controller: null,
          inFlight: null,
          subscribers: new Set(),
          lastUsed: ++useClock,
        })
      }
      return key
    },
    snapshot<N extends ReadModelOpName>(key: ReadModelQueryKey) {
      return (entryFor(key)?.snapshot ?? loadingSnapshot) as ReadModelQuerySnapshot<ReadModelOpResult<N>>
    },
    subscribe(key, listener) {
      const entry = entryFor(key)
      if (!entry) return () => undefined
      entry.subscribers.add(listener)
      entry.lastUsed = ++useClock
      if (entry.stale && !entry.controller) void start(entry)
      return () => {
        entry.subscribers.delete(listener)
        entry.lastUsed = ++useClock
        if (entry.subscribers.size > 0) return
        // Nobody waits for this answer any more: a superseded question cancels its request.
        if (entry.controller) {
          entry.controller.abort()
          entry.controller = null
          entry.inFlight = null
          entry.generation += 1
          entry.stale = true
          entry.snapshot = { ...entry.snapshot, isFetching: false }
        }
        prune()
      }
    },
    invalidate(event) {
      for (const entry of entries.values()) {
        if (!entry.vaultIds.includes(event.vaultId)) continue
        if (!event.changed.some((change) => changeAffects(change, entry.dependency))) continue
        entry.stale = true
        if (entry.subscribers.size > 0) void start(entry)
      }
    },
    load(key) {
      const entry = entryFor(key)
      if (!entry) return Promise.resolve()
      if (entry.inFlight && !entry.stale) return entry.inFlight
      if (!entry.stale) return Promise.resolve()
      return start(entry)
    },
    retryFailed() {
      for (const entry of entries.values()) {
        if (entry.snapshot.status !== 'error' || entry.subscribers.size === 0) continue
        entry.stale = true
        void start(entry)
      }
    },
    dispose() {
      disposed = true
      for (const entry of entries.values()) entry.controller?.abort()
      entries.clear()
    },
  }
  const stopChanges = client.subscribe((event) => cache.invalidate(event))
  const dispose = cache.dispose
  cache.dispose = () => {
    stopChanges()
    dispose()
  }
  return cache
}
