/**
 * L2: how the Mac's LAN sync interacts with system sleep (docs/technical-guide.md
 * "Syncing while devices sleep"). One owner for every power assertion Poutine takes
 * for sync, all through ONE Electron `powerSaveBlocker('prevent-app-suspension')`
 * (on macOS an IOPM "no idle sleep" assertion held by this process only):
 *
 *   - sync-activity: while the helper reports sync work in progress (released when it
 *     completes, errors, or goes quiet for a minute — a stuck sync never pins the Mac);
 *   - unacked-commits: while a paired device lacks this Mac's latest commit, hold off
 *     IDLE sleep for a bounded time (default 5 min per episode, re-armed after a wake);
 *   - stay-awake-on-power: opt-in, while on AC only (released on battery).
 *
 * The assertion only blocks idle system sleep: the display may still sleep, and
 * closing the lid or choosing Sleep always sleeps. Nothing here changes the owner's
 * power settings (no pmset); everything is released on dispose / quit.
 */
import type { LanSyncHoldReason, LanSyncPowerState } from '../src/platform/lanBackgroundSyncTypes'
import type { SyncEvent } from '../src/app/syncBridge'
import { watchBattery, type BatteryPowerSource } from './powerState'
import { compareCodePoints } from '../src/domain/compareCodePoints'

export type { BatteryPowerSource }

export type PowerSaveBlockerLike = {
  start(type: 'prevent-app-suspension'): number
  stop(id: number): void
}

export type LanSyncPowerPolicyOptions = {
  blocker: PowerSaveBlockerLike
  monitor: BatteryPowerSource
  idleHoldMs?: number
  syncQuietMs?: number
  now?: () => number
  onChange?: (state: LanSyncPowerState) => void
}

export type LanSyncPowerPolicy = {
  setPendingPeers(repoPath: string, deviceIds: readonly string[]): void
  noteHelperEvent(event: Pick<SyncEvent, 'kind' | 'status' | 'message'>): void
  setStayAwakeOnPower(enabled: boolean): void
  state(): LanSyncPowerState
  dispose(): void
}

const defaultIdleSleepHoldMs = 5 * 60_000
const activeSyncStatuses = new Set(['committing', 'exchanging_heads', 'sending', 'receiving', 'importing', 'merging', 'indexed'])
const reasonOrder: LanSyncHoldReason[] = ['sync-activity', 'unacked-commits', 'stay-awake-on-power']

export function createLanSyncPowerPolicy(options: LanSyncPowerPolicyOptions): LanSyncPowerPolicy {
  const { blocker, monitor } = options
  const idleHoldMs = options.idleHoldMs ?? defaultIdleSleepHoldMs
  const syncQuietMs = options.syncQuietMs ?? 60_000
  const now = options.now ?? Date.now

  const pendingByRepo = new Map<string, Set<string>>()
  const battery = watchBattery(monitor)
  let onBattery = battery.onBattery()
  let stayAwakeOnPower = false
  let syncActive = false
  let syncQuietTimer: ReturnType<typeof setTimeout> | null = null
  let unackedHoldUntil: number | null = null
  let unackedTimer: ReturnType<typeof setTimeout> | null = null
  let blockerId: number | null = null
  let disposed = false

  function pendingPeerIds(): string[] {
    const all = new Set<string>()
    for (const ids of pendingByRepo.values()) for (const id of ids) all.add(id)
    return [...all].sort(compareCodePoints)
  }

  function reasons(): LanSyncHoldReason[] {
    const active = new Set<LanSyncHoldReason>()
    if (syncActive) active.add('sync-activity')
    if (unackedHoldUntil !== null) active.add('unacked-commits')
    if (stayAwakeOnPower && !onBattery) active.add('stay-awake-on-power')
    return reasonOrder.filter((reason) => active.has(reason))
  }

  function state(): LanSyncPowerState {
    const current = reasons()
    return {
      holding: blockerId !== null,
      reasons: current,
      onBattery,
      stayAwakeOnPower,
      pendingPeerIds: pendingPeerIds(),
      ...(unackedHoldUntil !== null ? { unackedHoldUntil } : {}),
    }
  }

  function apply() {
    if (disposed) return
    const shouldHold = reasons().length > 0
    if (shouldHold && blockerId === null) blockerId = blocker.start('prevent-app-suspension')
    else if (!shouldHold && blockerId !== null) {
      blocker.stop(blockerId)
      blockerId = null
    }
    options.onChange?.(state())
  }

  function startUnackedHold() {
    if (unackedTimer) clearTimeout(unackedTimer)
    unackedHoldUntil = now() + idleHoldMs
    unackedTimer = setTimeout(() => {
      unackedTimer = null
      unackedHoldUntil = null
      apply()
    }, idleHoldMs)
  }

  function stopUnackedHold() {
    if (unackedTimer) clearTimeout(unackedTimer)
    unackedTimer = null
    unackedHoldUntil = null
  }

  function setSyncActive(active: boolean) {
    if (syncQuietTimer) clearTimeout(syncQuietTimer)
    syncQuietTimer = null
    syncActive = active
    if (active) {
      syncQuietTimer = setTimeout(() => {
        syncQuietTimer = null
        syncActive = false
        apply()
      }, syncQuietMs)
    }
  }

  const stopBattery = battery.subscribe((next) => {
    onBattery = next
    apply()
  })
  const onResume = () => {
    onBattery = battery.onBattery()
    // A new episode after a wake: give the devices that are still behind a chance
    // to catch up (the wake itself triggers a sync of every reachable peer).
    if (pendingPeerIds().length > 0) startUnackedHold()
    apply()
  }
  monitor.on('resume', onResume)

  return {
    setPendingPeers(repoPath, deviceIds) {
      const wasPending = pendingPeerIds().length > 0
      if (deviceIds.length === 0) pendingByRepo.delete(repoPath)
      else pendingByRepo.set(repoPath, new Set(deviceIds))
      const isPending = pendingPeerIds().length > 0
      if (!isPending) stopUnackedHold()
      else if (!wasPending) startUnackedHold()
      apply()
    },
    noteHelperEvent(event) {
      if (event.kind === 'sync_complete' || event.kind === 'error') setSyncActive(false)
      else if (event.kind === 'progress' && event.status) setSyncActive(activeSyncStatuses.has(event.status))
      else return
      apply()
    },
    setStayAwakeOnPower(enabled) {
      stayAwakeOnPower = enabled
      apply()
    },
    state,
    dispose() {
      stopBattery()
      battery.dispose()
      monitor.removeListener('resume', onResume)
      stopUnackedHold()
      setSyncActive(false)
      if (syncQuietTimer) clearTimeout(syncQuietTimer)
      if (blockerId !== null) blocker.stop(blockerId)
      blockerId = null
      disposed = true
    },
  }
}
