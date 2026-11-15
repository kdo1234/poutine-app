/**
 * App-lifetime LAN sync status store — the data behind the sync status
 * indicator (U2): per paired device, last synced, pending local changes, and
 * "Waiting for <device> to open Poutine". Started by whichever always-mounted
 * LAN owner runs on this platform (iOS engine / desktop helper boot).
 */
import { useSyncExternalStore } from 'react'
import { readSetting } from '../domain/settings/readSetting'
import { autoSyncLastRunFromSettings } from './autoSyncCoordinator'
import { autoLanSyncEnabledFromAppSettings } from './lanAutoSyncCoordinator'
import { lanDeviceIdentityStore, lanPairedDeviceStore, subscribeLanSyncEvents } from './lanSyncAdapter'
import { createLanSyncStatusTracker, type LanSyncPeerStatus } from './lanSyncPeerStatus'
import { LAN_AUTO_SYNC_SETTINGS_CHANGED_EVENT, VAULT_OBJECT_COMMITTED_EVENT } from './lanSyncWindowEvents'

const tracker = createLanSyncStatusTracker()
let started = false

async function refreshPeers() {
  try {
    const [settings, devices] = await Promise.all([
      lanDeviceIdentityStore().readAppSettings?.(),
      lanPairedDeviceStore().list?.(),
    ])
    const lastRun = autoSyncLastRunFromSettings(readSetting(settings, 'autoLanSyncLastRunByDevice'))
    tracker.setAutoEnabled(autoLanSyncEnabledFromAppSettings(settings ?? null))
    tracker.setPeers((devices ?? [])
      .filter((device) => device?.deviceId && !device.isRevoked && device.keyId !== 'self')
      .map((device) => ({ id: device.deviceId, name: device.deviceName || device.deviceId, lastSyncedAt: lastRun[device.deviceId] })))
  } catch { /* best-effort: the indicator just stays empty */ }
}

export function startLanSyncStatusStore(): void {
  if (started) return
  started = true
  try {
    subscribeLanSyncEvents((event) => {
      tracker.event(event)
      if (event.kind === 'paired' || event.kind === 'revoked' || event.kind === 'unpair_notice' || event.kind === 'peer_renamed') void refreshPeers()
    })
  } catch {
    // best-effort: a platform without a LAN bridge has no sync status
  }
  window.addEventListener(VAULT_OBJECT_COMMITTED_EVENT, () => tracker.localCommitted())
  window.addEventListener(LAN_AUTO_SYNC_SETTINGS_CHANGED_EVENT, (event) => {
    const enabled = (event as CustomEvent<{ enabled?: unknown }>).detail?.enabled
    if (typeof enabled === 'boolean') tracker.setAutoEnabled(enabled)
    else void refreshPeers()
  })
  void refreshPeers()
}

const subscribeLanSyncPeerStatuses = (listener: () => void) => tracker.subscribe(listener)
const snapshotLanSyncPeerStatuses = () => tracker.snapshot()

/** Per-device LAN sync status for the status indicator (re-renders on change). */
export function useLanSyncPeerStatuses(): LanSyncPeerStatus[] {
  return useSyncExternalStore(subscribeLanSyncPeerStatuses, snapshotLanSyncPeerStatuses)
}
