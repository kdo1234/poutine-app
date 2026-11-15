/**
 * Platform bridge for LAN sync — sibling to {@link ./syncAdapter}.
 *
 * Pairing trust and the conflict inbox are shared between transports (a device
 * is paired once; conflicts are transport-independent), so this adapter only
 * adds the LAN command channel and event stream and re-exports the shared
 * paired-device and conflict stores from the shared sync adapter.
 */
import { platformApi, platformMethod } from '../platform/platformApi'
import type { LanSyncEvent } from './lanSyncBridge'
import { backoffDelayMs, mayRetry, type BackoffPolicy } from '../domain/backoff'
import { logRuntimeError } from '../services/logger'

export function lanSyncCommandBridge() {
  const api = platformApi()
  return api?.lanSyncCommand?.bind(api)
}

/** The camera QR scanner for pairing (iPhone/iPad), or undefined where the host has none. */
export function lanPairingScanner() {
  const api = platformApi()
  return api?.scanPairingCode?.bind(api)
}

export function hasLanSyncCommandBridge() {
  return Boolean(lanSyncCommandBridge())
}

/** A configure sent before the watch mounted the vault: 40 ms, 80 ms, … 8 retries. */
const configureRetry: BackoffPolicy = { retries: 8, baseMs: 40, growth: 'linear' }

/// Configure the LAN sync helper's launch identity (device/repo id) before sync.
/// No-op on platforms without a helper process (e.g. iOS, where the native plugin
/// owns its identity directly). Best-effort — failures are non-fatal.
export function configureLanSync(config: { deviceId?: string; deviceName?: string; repoPath?: string }) {
  // Watch mounts the vault before sync may name it (SEC-1). Boot can send this
  // configure in the same turn as the watch, so a "not mounted yet" answer is retried.
  const send = (attempt: number) => {
    const pending = platformMethod('lanSyncConfigure')?.(config)
    if (pending !== undefined) void (async () => {
      let result: Awaited<typeof pending>
      try {
        result = await pending
      } catch (error) {
        logRuntimeError('lan_sync.configure_failed', error)
        return
      }
      if (result?.ok === false && result.reason === 'not-mounted' && mayRetry(configureRetry, attempt)) {
        setTimeout(() => send(attempt + 1), backoffDelayMs(configureRetry, attempt))
      }
    })()
  }
  send(0)
}

// Draft-flush-before-sync: the desktop helper commits the working tree via
// libgit2, so any in-flight/dirty vault writes must land on disk first. The app
// shell (which owns the write coordinator + draft controller) registers a flush;
// the sync path awaits it before issuing a `sync`. No-op until registered.
let vaultFlushBeforeSync: (() => Promise<void>) | null = null

export function registerLanSyncVaultFlush(flush: (() => Promise<void>) | null) {
  vaultFlushBeforeSync = flush
}

export async function flushVaultWritesBeforeSync() {
  try {
    await vaultFlushBeforeSync?.()
  } catch (error) {
    // A flush failure must not block the sync attempt.
    logRuntimeError('vault.flush_before_sync_failed', error)
  }
}

export function subscribeLanSyncEvents(callback: (event: LanSyncEvent) => void) {
  const api = platformApi()
  const subscribe = api?.onLanSyncEvent?.bind(api)
  return subscribe?.(callback)
}

// Pairing trust + conflict inbox are shared across transports.
export {
  pairedDeviceStore as lanPairedDeviceStore,
  deviceIdentityStore as lanDeviceIdentityStore,
  syncConflictStore,
} from './syncAdapter'
