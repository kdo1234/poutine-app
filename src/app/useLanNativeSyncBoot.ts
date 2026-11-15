import { useEffect } from 'react'
import { cryptoRandomUUID } from './syncDeviceIdentity'
import { configureLanSync, lanDeviceIdentityStore, lanPairedDeviceStore, lanSyncCommandBridge } from './lanSyncAdapter'
import { autoLanSyncEnabledFromAppSettings } from './lanAutoSyncCoordinator'
import { bootNativeLanSync, followLanReachability } from './lanNativeSyncBoot'
import { LAN_AUTO_SYNC_SETTINGS_CHANGED_EVENT } from './lanSyncWindowEvents'
import { startLanSyncStatusStore } from './lanSyncStatusStore'
import { startLanPeerLastSeenStore } from './lanPeerLastSeenStore'
import type { LanSyncBackgroundDriver } from './platformPolicy'
import { reportUiPromiseFailure } from './appNoticeStore'
import { logRuntimeError } from '../services/logger'

function sendNativeCommand(command: { command: string; enabled?: boolean; reason?: string }) {
  const send = lanSyncCommandBridge()
  if (!send) return Promise.resolve(undefined)
  return send({ id: cryptoRandomUUID(), ...command } as Parameters<typeof send>[0]).catch((error: unknown) => { logRuntimeError('lan_sync.command_failed', error) })
}

/**
 * Automatic LAN sync is native (the Mac helper, the iOS per-process runtime) and runs once
 * per process; this always-mounted hook only boots it at launch, keeps its auto-sync switch
 * in step with the setting, and on desktop redials peers when a window comes back to the
 * foreground (iOS re-arms natively on `willEnterForeground`). Every window may run it: each
 * step is idempotent and the switch is one per process.
 */
export function useLanNativeSyncBoot(options: { enabled: boolean; driver: LanSyncBackgroundDriver; vaultPath: string }): void {
  const { enabled, driver, vaultPath } = options
  useEffect(() => {
    if (!enabled || driver === 'none' || !vaultPath) return
    let disposed = false
    const desktop = driver === 'desktop-helper'
    startLanSyncStatusStore()
    // iOS: keep the disk-backed last-seen record updating with the Sync panel closed, so
    // paired rows show a real time after a restart.
    if (!desktop) startLanPeerLastSeenStore()
    const readSettings = async () => (await lanDeviceIdentityStore().readAppSettings?.()) ?? null
    void bootNativeLanSync({
      vaultPath,
      readSettings,
      ...(desktop ? { configure: configureLanSync } : {}),
      send: sendNativeCommand,
      countPairedDevices: async () => ((await lanPairedDeviceStore().list?.()) ?? []).filter((device) => !device.isRevoked && device.keyId !== 'self').length,
    }).catch((error: unknown) => { logRuntimeError('lan_sync.boot_failed', error) })
    const stopReachability = followLanReachability({ readSettings, send: sendNativeCommand })
    const onSettingsChanged = (event: Event) => {
      // The Sync panel's switch passes the new value (its settings write may still be in flight).
      const next = (event as CustomEvent<{ enabled?: unknown }>).detail?.enabled
      if (typeof next === 'boolean') { void sendNativeCommand({ command: 'set_auto_sync', enabled: next }); return }
      void (async () => {
        try {
          const settings = await readSettings()
          if (!disposed) void sendNativeCommand({ command: 'set_auto_sync', enabled: autoLanSyncEnabledFromAppSettings(settings) })
        } catch (error: unknown) {
          return reportUiPromiseFailure(error)
        }
      })()
    }
    const onVisibility = () => { if (document.visibilityState === 'visible') void sendNativeCommand({ command: 'reconnect_peers' }) }
    window.addEventListener(LAN_AUTO_SYNC_SETTINGS_CHANGED_EVENT, onSettingsChanged)
    if (desktop) document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      stopReachability()
      window.removeEventListener(LAN_AUTO_SYNC_SETTINGS_CHANGED_EVENT, onSettingsChanged)
      if (desktop) document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, driver, vaultPath])
}
