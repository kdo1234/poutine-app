/**
 * UI-2: the one external store. Module state that `useSyncExternalStore` (or a plain caller)
 * reads goes through `createExternalStore`; a store that only signals "something changed" over
 * state kept elsewhere uses `createChangeSignal`. No module declares its own listener set.
 */

/** A listener set with its emit loop. A listener that unsubscribes while being notified does not skip the next one. */
export type ChangeSignal = {
  subscribe: (listener: () => void) => () => void
  notify: () => void
  /** Drops every subscriber (a test reset or a teardown). */
  clear: () => void
}

export function createChangeSignal(): ChangeSignal {
  const listeners = new Set<() => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    notify() {
      for (const listener of [...listeners]) listener()
    },
    clear() {
      listeners.clear()
    },
  }
}

export type ExternalStore<T> = ChangeSignal & {
  get: () => T
  /** Stores `next` and notifies, unless it is the same value (`Object.is`). */
  set: (next: T) => void
  update: (change: (current: T) => T) => void
}

export function createExternalStore<T>(initial: T): ExternalStore<T> {
  let value = initial
  const signal = createChangeSignal()
  const store: ExternalStore<T> = {
    ...signal,
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return
      value = next
      signal.notify()
    },
    update(change) {
      store.set(change(value))
    },
  }
  return store
}
