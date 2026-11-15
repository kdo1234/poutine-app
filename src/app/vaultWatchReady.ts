import { createChangeSignal } from '../domain/externalStore'
/**
 * Vaults whose folder watch has returned (the window mounted them). The conflict
 * inbox can be read then: main accepts the call, and it does not wait for the
 * device index to catch up (that catch-up is what workspaceReady waits for).
 */
const readyPaths = new Set<string>()
const changes = createChangeSignal()

function emit() {
  changes.notify()
}

export function markVaultWatchReady(path: string) {
  if (!path || readyPaths.has(path)) return
  readyPaths.add(path)
  emit()
}

export function clearVaultWatchReady(path: string) {
  if (!readyPaths.delete(path)) return
  emit()
}

export function isVaultWatchReady(path: string) {
  return readyPaths.has(path)
}

export function subscribeVaultWatchReady(listener: () => void) {
  return changes.subscribe(listener)
}
