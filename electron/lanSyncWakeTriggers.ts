/**
 * L2 sync on wake (docs/technical-guide.md "Syncing while devices sleep"): when the
 * Mac wakes, the screen unlocks or the user comes back, rediscover peers and sync
 * every reachable one at once (helper `sync_all_peers`) instead of waiting out the
 * reconnect backoff. Network changes are the helper's own (NWPathMonitor → redial).
 *
 * macOS sends a burst on one wake (resume, then unlock, then user-did-become-active);
 * the burst is coalesced into one sync.
 */

/** Structural slice of Electron's powerMonitor (an `electron` import would pull electron.d.ts into tests). */
export type PowerEventSource = {
  on(event: string, listener: () => void): unknown
  removeListener(event: string, listener: () => void): unknown
}

export type LanSyncWakeTriggerOptions = {
  onWake: (reason: string) => void
  onSuspend?: (reason: string) => void
  /** A wake event within this window of the last handled one is part of the same wake. */
  coalesceMs?: number
  now?: () => number
}

const wakeEvents: ReadonlyArray<readonly [event: string, reason: string]> = [
  ['resume', 'system_resume'],
  ['unlock-screen', 'screen_unlock'],
  ['user-did-become-active', 'user_active'],
]

export function wireLanSyncWakeTriggers(monitor: PowerEventSource, options: LanSyncWakeTriggerOptions): () => void {
  const coalesceMs = options.coalesceMs ?? 2_000
  const now = options.now ?? Date.now
  let lastWakeAt = Number.NEGATIVE_INFINITY
  const listeners: Array<readonly [string, () => void]> = wakeEvents.map(([event, reason]) => [event, () => {
    const at = now()
    const coalesced = at - lastWakeAt < coalesceMs
    lastWakeAt = at
    if (!coalesced) options.onWake(reason)
  }] as const)
  listeners.push(['suspend', () => options.onSuspend?.('system_suspend')])
  for (const [event, listener] of listeners) monitor.on(event, listener)
  return () => {
    for (const [event, listener] of listeners) monitor.removeListener(event, listener)
  }
}
