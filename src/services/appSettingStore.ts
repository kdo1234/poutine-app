/**
 * A device-local app setting held in memory for every screen: the first read loads it from the
 * app settings, a change made here is applied at once and queued through the settings patch
 * owner, and a change another window makes arrives through the settings broadcast. `onChange`
 * runs on every applied value (a module that must act on it, such as the week-start override).
 */
import { createChangeSignal } from '../domain/externalStore'
import { corePlatformApi } from '../platform/platformApi'
import { queueAppSettingsPatch, subscribeAppSettingsChanged } from './appSettingsPatch'

export type AppSettingStore<T> = {
  get: () => T
  subscribe: (listener: () => void) => () => void
  /** Reads the setting the first time it is needed and follows other windows' changes after. A failed read keeps the default. */
  load: () => Promise<void>
  set: (next: T) => void
  /** Test-only: forgets the setting so the next use reads settings again. */
  resetForTests: () => void
}

export function createAppSettingStore<T>(options: { key: string, from: (settings: unknown) => T, onChange?: (value: T) => void }): AppSettingStore<T> {
  const { key, from, onChange } = options
  const initial = from(undefined)
  let value = initial
  let loading: Promise<void> | null = null
  let unsubscribeChanges: (() => void) | null = null
  const changes = createChangeSignal()

  function publish(next: T) {
    if (next === value) return
    value = next
    onChange?.(next)
    changes.notify()
  }

  return {
    get: () => value,
    subscribe(listener) {
      return changes.subscribe(listener)
    },
    load() {
      loading ??= (async () => {
        unsubscribeChanges = subscribeAppSettingsChanged((change) => {
          if (change.keys.includes(key)) publish(from(change.values))
        })
        try {
          publish(from(await Promise.resolve(corePlatformApi()?.readAppSettings())))
        } catch {
          // best-effort: the default stays.
        }
      })()
      return loading
    },
    set(next) {
      publish(next)
      queueAppSettingsPatch({ [key]: next })
    },
    resetForTests() {
      unsubscribeChanges?.()
      unsubscribeChanges = null
      publish(initial)
      loading = null
      changes.clear()
    },
  }
}
