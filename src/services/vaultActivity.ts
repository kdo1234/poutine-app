/**
 * In-flight vault boot and deferred refresh (startupWrites). A test waits with
 * `whenVaultActivityIdle` instead of sleeping: the boot promise, a vault text write,
 * and a deferred refresh timer all hold the count until they finish.
 */
let pending = 0
const waiters = new Set<() => void>()

export function beginVaultActivity(): void {
  pending += 1
}

export function endVaultActivity(): void {
  if (pending === 0) return
  pending -= 1
  if (pending === 0) {
    for (const waiter of waiters) waiter()
    waiters.clear()
  }
}

export function trackVaultActivity<T>(work: () => Promise<T>): Promise<T> {
  beginVaultActivity()
  return work().finally(endVaultActivity)
}

/** Resolves when nothing started above is still in flight. */
export function whenVaultActivityIdle(): Promise<void> {
  if (pending === 0) return Promise.resolve()
  return new Promise((resolve) => { waiters.add(resolve) })
}
