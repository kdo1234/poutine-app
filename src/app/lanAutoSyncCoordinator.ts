/**
 * LAN auto-sync settings and status — sibling to {@link ./autoSyncCoordinator}.
 *
 * Automatic LAN sync itself is native, once per process (the Mac helper, the iOS
 * LanSyncRuntime; APP-3, APP-5). The panel only reads and sets the switch and shows
 * the status, with the transport-neutral helpers re-exported here under LAN names.
 */
import { readSetting } from '../domain/settings/readSetting'

export {
  
  autoSyncLastRunFromSettings as autoLanSyncLastRunFromSettings,
  autoSyncStatus as autoLanSyncStatus,
  
} from './autoSyncCoordinator'

export type {
  AutoSyncLastRunByDevice as AutoLanSyncLastRunByDevice,
  AutoSyncStatus as AutoLanSyncStatus,
} from './autoSyncCoordinator'

/**
 * Auto-sync is ON by default (LAN sync must be automatic); the
 * user's switch (including off) is respected. App-local setting, no migration
 * from the old off default (PROD-2).
 */
export function autoLanSyncEnabledFromAppSettings(settings: Record<string, unknown> | null | undefined): boolean {
  return readSetting(settings, 'autoLanSyncEnabled')
}

/** What to persist when the user sets the switch. */
export function autoLanSyncSettingsPatch(enabled: boolean): Record<string, unknown> {
  return { autoLanSyncEnabled: enabled }
}

/**
 * Bring the LAN transport up at launch without a button press? Only for a device
 * that already uses LAN sync — primed by an earlier pair/scan/sync, or with a
 * paired device and auto-sync on — so a user who never touched LAN sync is never
 * shown the Local Network permission prompt just because auto-sync defaults on.
 */
export function shouldAutoStartLanTransport(options: { primed: boolean; autoEnabled: boolean; pairedDeviceCount: number }): boolean {
  return options.primed || (options.autoEnabled && options.pairedDeviceCount > 0)
}
