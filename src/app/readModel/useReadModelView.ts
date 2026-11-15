import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import type { ReadModelOpArgs, ReadModelOpName } from '../../services/readModel/client/ops'
import type { ReadModelQueryCache, ReadModelQueryKey } from '../../services/readModel/client/queryCache'
import { readModelScopeKey } from '../../services/readModel/client/client'
import type { ReadModelReadState, ReadModelView } from '../../services/readModel/client/types'
import { vaultScopeIds, type VaultScope } from '../../services/readModel/vaultScope'
import { useReadModel } from './useReadModel'

type TrackedKey = {
  /** The owner's render cycle that last read it. */
  cycle: number
  /** The view generation it was last read through (see `ViewTracker.generation`). */
  generation: number
  vaultIds: string[]
  /** The state the owner last rendered with (an answer that differs re-renders it). */
  seen: ReadModelReadState<unknown>
  stop: (() => void) | null
}

/** Reads whose previous answer may stand in while a changed question loads (lists, search, options, rollups). */
const placeholderOps = new Set<ReadModelOpName>(['listRows', 'globalSearchRows', 'listFilterOptions', 'aggregateRollup'])

/**
 * The placeholder slot of a read: the same operation, scope and list kind, counted in the
 * order the owner's render reads them — so "the task list" keeps showing its last rows
 * while a new search or filter loads. One-object reads (an `id` filter) never get one.
 */
function placeholderSlotBase(op: ReadModelOpName, args: unknown, scope: VaultScope): string | null {
  if (!placeholderOps.has(op)) return null
  const input = (args as { input?: { kind?: unknown; filters?: Record<string, unknown> } }).input
  if (input?.filters && typeof input.filters.id === 'string') return null
  const kind = typeof input?.kind === 'string' ? input.kind : (args as { kind?: unknown }).kind
  return `${op}|${readModelScopeKey(scope)}|${typeof kind === 'string' ? kind : ''}`
}

class ViewTracker {
  cycle = 0
  /**
   * Bumped whenever the view changes identity (an answer changed, another scope). A memoized
   * consumer re-reads only then, so a question is abandoned only when it was not read again
   * after the view it was read through was replaced — never just because its owner rendered
   * twice while the answer was still on its way (an answer over a process boundary can take
   * several renders).
   */
  generation = 0
  mounted = false
  version = 0
  readonly keys = new Map<ReadModelQueryKey, TrackedKey>()
  private readonly listeners = new Set<() => void>()
  private readonly ordinals = new Map<string, number>()
  private readonly placeholders = new Map<string, unknown>()
  private ordinalCycle = -1
  private flushQueued = false
  private readonly cache: ReadModelQueryCache

  constructor(cache: ReadModelQueryCache) {
    this.cache = cache
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getVersion = () => this.version

  private notifyQueued = false

  /**
   * An answer the owner rendered changed: re-render it. Answers arrive in bursts (a vault's
   * lists all answer at once, each in its own port message), and `flush` runs in a layout
   * effect. A synchronous re-render per answer — a store update, or a state update made inside
   * the commit — is a run of nested sync commits, and past 50 of them React throws "maximum
   * update depth exceeded" inside whichever update is scheduled next, dropping it (a list stuck
   * on its previous page). So the re-render is a plain state update (batched at the priority of
   * what delivered the answer), asked for once per microtask and never from inside the commit.
   */
  changed() {
    if (!this.mounted) return
    this.version += 1
    if (this.notifyQueued) return
    this.notifyQueued = true
    queueMicrotask(() => {
      this.notifyQueued = false
      if (!this.mounted) return
      for (const listener of [...this.listeners]) listener()
    })
  }

  read<T>(key: ReadModelQueryKey, op: ReadModelOpName, args: unknown, scope: VaultScope, snapshot: ReadModelReadState<T>): ReadModelReadState<T> {
    const tracked = this.keys.get(key)
    if (tracked) {
      tracked.cycle = this.cycle
      tracked.generation = this.generation
      tracked.seen = snapshot
    } else {
      this.keys.set(key, { cycle: this.cycle, generation: this.generation, vaultIds: vaultScopeIds(scope), seen: snapshot, stop: null })
      this.queueFlush()
    }
    const base = placeholderSlotBase(op, args, scope)
    if (!base) return snapshot
    if (this.ordinalCycle !== this.cycle) {
      this.ordinalCycle = this.cycle
      this.ordinals.clear()
    }
    const ordinal = this.ordinals.get(base) ?? 0
    this.ordinals.set(base, ordinal + 1)
    const slot = `${base}#${ordinal}`
    if (snapshot.status === 'success') {
      this.placeholders.set(slot, snapshot.data)
      return snapshot
    }
    if (snapshot.status === 'error') {
      this.placeholders.delete(slot)
      return snapshot
    }
    if (!this.placeholders.has(slot)) return snapshot
    return { data: this.placeholders.get(slot) as T, status: 'success', error: undefined, isFetching: true, isPlaceholder: true }
  }

  /** Subscribes newly read questions (which starts their requests) outside any render. */
  private queueFlush() {
    if (this.flushQueued) return
    this.flushQueued = true
    queueMicrotask(() => {
      this.flushQueued = false
      this.flush()
    })
  }

  flush() {
    if (!this.mounted) return
    for (const [key, tracked] of this.keys) {
      if (tracked.stop) continue
      tracked.stop = this.cache.subscribe(key, () => this.answered(key))
      this.answered(key)
    }
  }

  private answered(key: ReadModelQueryKey) {
    const tracked = this.keys.get(key)
    if (!tracked || !this.mounted) return
    const next = this.cache.snapshot(key)
    if (next.data === tracked.seen.data && next.status === tracked.seen.status) return
    tracked.seen = next
    this.changed()
  }

  /** Releases questions not read in the last two renders since the view they were read through was replaced. */
  release() {
    for (const [key, tracked] of this.keys) {
      if (tracked.cycle >= this.cycle - 1 || tracked.generation >= this.generation) continue
      tracked.stop?.()
      this.keys.delete(key)
    }
  }

  touches(vaultId: string) {
    for (const tracked of this.keys.values()) if (tracked.vaultIds.includes(vaultId)) return true
    return false
  }

  dispose() {
    this.mounted = false
    for (const tracked of this.keys.values()) tracked.stop?.()
    this.keys.clear()
  }
}

/**
 * The tracked render-time view (`ReadModelView`, READ-7) render-time helpers read through:
 * lists, labels, panel models, list meta, dock rows. A read answers from the window's query
 * cache (`undefined` until the answer arrives); reading a question subscribes the owning
 * component to it, so the request starts and the owner re-renders — and the view changes
 * identity — when an answer it read arrives or changes, or when a change event touches a
 * vault it reads (so memoized consumers re-read and revalidate). Questions not read for two
 * renders are released. A list, search, options or rollup read whose question changed keeps
 * showing its previous answer until the new one arrives (no empty flash while typing).
 * Pass the view down (or `withScope` it) where the index used to go.
 */
export function useReadModelView(scope?: VaultScope): ReadModelView {
  const { cache, client, primaryScope } = useReadModel()
  const defaultScope = scope ?? primaryScope
  const scopeKey = readModelScopeKey(defaultScope)
  const trackerRef = useRef<ViewTracker | null>(null)
  if (!trackerRef.current) trackerRef.current = new ViewTracker(cache)
  const tracker = trackerRef.current
  tracker.cycle += 1
  // A plain state update re-renders the owner, not a store update: it takes the priority of
  // what delivered the answer (a port message: default), so the answers of a burst are batched
  // into few renders instead of one synchronous whole-tree render each (see `changed`).
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const version = tracker.getVersion()

  // eslint-disable-next-line react-hooks/exhaustive-deps -- scopeKey is the identity of defaultScope
  const stableScope = useMemo(() => defaultScope, [scopeKey])
  const view = useMemo(() => {
    void version
    tracker.generation += 1
    const make = (viewScope: VaultScope): ReadModelView => {
      const state = <N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, readScope?: VaultScope) => {
        const effectiveScope = readScope ?? viewScope
        const key = cache.key(op, args, effectiveScope)
        return tracker.read(key, op, args, effectiveScope, cache.snapshot<N>(key))
      }
      return {
        scope: viewScope,
        state,
        read: (op, args, readScope) => {
          const snapshot = state(op, args, readScope)
          return snapshot.status === 'success' ? snapshot.data : undefined
        },
        withScope: (next) => make(next),
      }
    }
    return make(stableScope)
  }, [cache, stableScope, tracker, version])

  const onChange = useCallback((vaultId: string) => {
    if (!tracker.mounted) return
    const own = vaultScopeIds(stableScope).includes(vaultId)
    if (own || tracker.touches(vaultId)) tracker.changed()
  }, [stableScope, tracker])
  useEffect(() => client.subscribe((event) => onChange(event.vaultId)), [client, onChange])

  useLayoutEffect(() => {
    tracker.release()
    tracker.flush()
  })
  useLayoutEffect(() => {
    const unsubscribe = tracker.subscribe(rerender)
    tracker.mounted = true
    tracker.flush()
    return () => {
      unsubscribe()
      tracker.dispose()
    }
  }, [tracker])
  return view
}
