import { backoffDelayMs, type BackoffPolicy } from '../domain/backoff'
import type { SyncErrorClass } from '../platform/nativeContracts.generated'
import { isTransientSyncFailure } from './syncErrors'

/**
 * LAN sync retry policy of the Sync panel's manual syncs. Automatic LAN sync (its triggers,
 * debounce and retries) is native, once per process (the Mac helper, the iOS LanSyncRuntime;
 * APP-3, APP-5).
 */

/** How many times a manual LAN sync retries a transient connectivity failure for one peer
 *  before giving up. */
export const LAN_SYNC_RETRY_MAX = 3

/** Ceiling of the exponential connectivity backoff, before jitter. */
const LAN_SYNC_CONNECTIVITY_RETRY_CAP_MS = 15_000

const connectivityBackoff: BackoffPolicy = { retries: LAN_SYNC_RETRY_MAX, baseMs: 1500, maxMs: LAN_SYNC_CONNECTIVITY_RETRY_CAP_MS, jitter: { spreadMs: 800 } }
const syncLockBackoff: BackoffPolicy = { retries: LAN_SYNC_RETRY_MAX, baseMs: 400, growth: 'constant', jitter: { spreadMs: 1200 } }

/**
 * Jittered delay before retry number `attempt` (0-based) of a LAN sync.
 * Connectivity failures back off exponentially (1.5 s, 3 s, 6 s … capped at
 * 15 s) plus 0–800 ms of jitter; a sync-lock collision retries after a short
 * 400–1600 ms.
 */
export function lanRetryDelayMs(attempt: number, connectivity: boolean, random: () => number = Math.random): number {
  return backoffDelayMs(connectivity ? connectivityBackoff : syncLockBackoff, attempt, random)
}

/**
 * A transient connectivity failure (the peer isn't up yet, the connection was refused, it timed
 * out, or the socket dropped) is not a real error: it surfaces as an informational status and is
 * retried. The native side states it with the `transient` class; a security refusal ("Refused the
 * sync", a malformed frame) carries `security` and is a genuine failure that is never retried.
 */
export function isTransientConnectivitySyncError(event: { errorClass?: SyncErrorClass }): boolean {
  return isTransientSyncFailure(event)
}
