import { nowMs } from '../domain/dateKeys'
type TransientStateEntry<T> = {
  value: T
  expiresAt: number | null
  /** Timestamp (nowMs()) when the entry was first written. Never updated on re-writes. */
  openedAt: number
}

const transientBooleans = new Map<string, TransientStateEntry<boolean>>()

function isExpired(entry: TransientStateEntry<unknown>) {
  return entry.expiresAt !== null && entry.expiresAt <= nowMs()
}

export function readTransientBoolean(key: string | undefined, fallback = false) {
  if (!key) return fallback
  const entry = transientBooleans.get(key)
  if (!entry) return fallback
  if (isExpired(entry)) {
    transientBooleans.delete(key)
    return fallback
  }
  return entry.value
}

/** Returns how many ms ago the transient state was first written, or null if absent/expired. */
export function readTransientOpenedAt(key: string | undefined): number | null {
  if (!key) return null
  const entry = transientBooleans.get(key)
  if (!entry || isExpired(entry)) return null
  return entry.openedAt
}

export function writeTransientBoolean(key: string | undefined, value: boolean) {
  if (!key) return
  if (!value) {
    transientBooleans.delete(key)
    return
  }
  // Preserve openedAt from the first write — never reset it on subsequent writes
  // so the reopen guard in DateInput can tell how long ago the picker was opened.
  const existing = transientBooleans.get(key)
  transientBooleans.set(key, { value, expiresAt: null, openedAt: existing?.openedAt ?? nowMs() })
}

export function expireTransientBooleanSoon(key: string | undefined, ttlMs = 1500) {
  if (!key) return
  const entry = transientBooleans.get(key)
  if (!entry?.value) {
    transientBooleans.delete(key)
    return
  }
  transientBooleans.set(key, { value: true, expiresAt: nowMs() + ttlMs, openedAt: entry.openedAt })
}

export function clearTransientBoolean(key: string | undefined) {
  if (!key) return
  transientBooleans.delete(key)
}
