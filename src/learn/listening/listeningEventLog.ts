/**
 * The Mac player's event log: the TypeScript twin of `ListeningEventLog` in
 * ios/PoutineListeningCore. Appended by the player core, persisted on every append (local storage)
 * so a reload mid-walk loses nothing, and emptied by `drainEvents`. Only the newest undrained
 * `position` event is kept.
 */
import type { ListeningEvent } from './types'
import { decodeJsonOrThrow, isArrayOf, isOptional, isRecordAs, isShape, isString } from '../../domain/jsonDecode'
import { deviceStorageKeys } from '../../services/deviceStore'

export interface ListeningEventLog {
  readonly events: readonly ListeningEvent[]
  readonly count: number
  append(event: ListeningEvent): void
  /** Returns every event and empties the log. */
  drain(): ListeningEvent[]
}

export function createListeningEventLog(storage?: Pick<Storage, 'getItem' | 'setItem'> | null, key = deviceStorageKeys.listeningEvents.name): ListeningEventLog {
  let events: ListeningEvent[] = []
  try {
    const raw = storage?.getItem(key)
    const parsed = raw ? decodeJsonOrThrow(raw, isShape<{ format?: string; events?: ListeningEvent[] }>({ format: isOptional(isString), events: isOptional(isArrayOf(isRecordAs<ListeningEvent>)) })) : null
    if (parsed?.format === 'poutine.listening_event_log.v1' && Array.isArray(parsed.events)) events = parsed.events
  } catch {
    events = []
  }
  const persist = () => {
    try {
      storage?.setItem(key, JSON.stringify({ format: 'poutine.listening_event_log.v1', events }))
    } catch {
      // best-effort: the events stay in memory and the reducer drains them soon
    }
  }
  return {
    get events() {
      return events
    },
    get count() {
      return events.length
    },
    append(event) {
      if (event.type === 'position') events = events.filter((item) => item.type !== 'position')
      events = [...events, event]
      persist()
    },
    drain() {
      const drained = events
      events = []
      persist()
      return drained
    },
  }
}
