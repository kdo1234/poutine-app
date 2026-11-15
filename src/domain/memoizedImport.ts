/**
 * One lazy import (RAT-1 `lazy-import-memo`). `slot` keeps the in-flight promise.
 * A failure clears it, so the next call tries again instead of replaying the rejection.
 */
export function memoizedImport<T>(slot: { current: Promise<T> | null }, load: () => Promise<T>): Promise<T> {
  if (slot.current) return slot.current
  const pending = load().catch((error: unknown) => {
    if (slot.current === pending) slot.current = null
    throw error
  })
  slot.current = pending
  return pending
}
