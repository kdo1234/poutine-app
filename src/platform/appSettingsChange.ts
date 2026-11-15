import { isRecord, isFiniteNumber } from '../domain/unknownText'
/**
 * One map setting's entry change (ST1), applied in main's settings queue on the current map:
 * entries to set, entry keys to remove, and numbers to add to numeric entries. `add` is how a
 * counter (usage totals) grows: two windows that each add in the same instant keep both, where
 * each sending the value it computed from its own copy would keep only the last.
 */
export type AppSettingsEntriesChange = { set?: Record<string, unknown>; remove?: string[]; add?: Record<string, number> }

/** The settings keys a write changed, with their new values: the `app:settingsChanged` broadcast (ST1). */
export type AppSettingsChange = { keys: string[]; values: Record<string, unknown> }

/** `map` (a map setting's value, or nothing yet) with `change` applied: removals, then sets, then additions (a missing or non-number entry counts from 0). */
export function withMapEntries(map: unknown, change: AppSettingsEntriesChange): Record<string, unknown> {
  const kept: Record<string, unknown> = isRecord(map) ? { ...map } : {}
  for (const entry of change.remove ?? []) delete kept[entry]
  // Spread, never assignment: an entry named __proto__ stays a plain entry.
  const next = { ...kept, ...(change.set ?? {}) }
  const additions: Record<string, number> = change.add ?? {}
  const added: Record<string, number> = {}
  for (const entry of Object.keys(additions)) {
    const amount = additions[entry]
    if (typeof amount !== 'number') continue
    const current = next[entry]
    added[entry] = (isFiniteNumber(current) ? current : 0) + amount
  }
  return { ...next, ...added }
}

/** A renderer's entries change as main accepts it (untrusted IPC input): a plain-object `set`, string removals, finite additions. */
export function appSettingsEntriesChangeFrom(value: unknown): AppSettingsEntriesChange {
  const record = isRecord(value) ? value : {}
  const set = isRecord(record.set) ? record.set : undefined
  const remove = Array.isArray(record.remove) ? record.remove.filter((entry): entry is string => typeof entry === 'string') : undefined
  const add = isRecord(record.add) ? Object.fromEntries(Object.entries(record.add).filter((entry): entry is [string, number] => isFiniteNumber(entry[1]))) : {}
  return { ...(set ? { set } : {}), ...(remove ? { remove } : {}), ...(Object.keys(add).length > 0 ? { add } : {}) }
}
