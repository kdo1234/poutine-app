/**
 * Retry loop for request/response commands sent to the LAN sync helper
 * (electron/main.ts requestLanSyncResponse).
 *
 * A timed-out attempt is retried after a short pause so a just-respawned helper
 * can answer. That only helps once the helper is configured: before the renderer
 * configures it, commands are parked in main's pre-configure queue and never
 * reach a helper, so a retry just parks a duplicate and re-arms the timeout. On a
 * Mac that never set up LAN sync nothing configures the helper at all, and the
 * boot-time queries (paired devices, conflicts) kept main waking to retry for
 * 60–90 s after launch, inside the idle window. So: retry only while configured.
 */
import { backoffDelayMs, mayRetry, type BackoffPolicy } from '../src/domain/backoff'

/** Two retries 600 ms apart: time for a respawned helper to come up. */
export const helperRequestRetry: BackoffPolicy = { retries: 2, baseMs: 600, growth: 'constant' }

export async function requestWithHelperRetries<T>(options: {
  retry: BackoffPolicy
  helperConfigured: () => boolean
  attempt: () => Promise<T>
  fallbackError: () => Error
}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await options.attempt()
    } catch (error) {
      if (!mayRetry(options.retry, attempt) || !options.helperConfigured()) throw error instanceof Error ? error : options.fallbackError()
      // Brief pause so a just-respawned helper is ready before the retry.
      await new Promise((settle) => setTimeout(settle, backoffDelayMs(options.retry, attempt)))
    }
  }
}

/**
 * A request that only a running helper can answer (the conflict listing), in three states:
 * configured (the helper runs: send), configure pending (the device has a sync identity and the
 * renderer has not configured the helper yet: send, the command waits in main's pre-configure queue
 * bounded by the request's own timeout) and no sync identity (nothing will ever configure the
 * helper: answer at once and say why instead of timing out with a message that blames the helper).
 */
export async function requestWhenHelperRuns<T>(state: { configured: () => boolean; hasIdentity: () => boolean }, request: () => Promise<T>): Promise<T> {
  if (!state.configured() && !state.hasIdentity()) throw new Error('LAN sync is not running on this device: it has no sync identity yet. Open Sync once to set it up.')
  return request()
}

/** What `app:listSyncConflicts` answers when this host has no LAN sync: nothing to list, and no helper to ask. */
export const emptyLanConflictList = { conflicts: [], heldDeletions: [], unrelatedHistories: [] }

/**
 * The conflict list when LAN sync is on, or the empty list at once when it is off.
 * `load` is not called while the capability is off, so a host that never starts the helper does not wait out its timeout.
 */
export function lanConflictList<T>(lanSync: boolean, load: () => Promise<T>): Promise<T | typeof emptyLanConflictList> {
  if (!lanSync) return Promise.resolve(emptyLanConflictList)
  return load()
}
