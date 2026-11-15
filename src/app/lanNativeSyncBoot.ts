/**
 * Native LAN sync boot. Automatic LAN sync is native on every host that has it, once per
 * process however many windows are open: on the Mac the helper process drives it, on iOS
 * the app's per-process `LanSyncRuntime` does (both push local commits and pull on
 * connect/headsChanged). A window only boots it from the always-mounted shell: configure
 * the helper (desktop), apply the auto-sync switch, and bring the transport up — only for a
 * device that already uses LAN sync, so nobody gets a Local Network prompt out of the blue.
 * (On desktop this used to wait for the Sync panel, so after a relaunch nothing synced until
 * the panel was opened.)
 */
import { subscribeReachability, type NetworkReachability } from '../domain/networkReachability'
import { readRawSetting, readSetting } from '../domain/settings/readSetting'
import { autoLanSyncEnabledFromAppSettings, shouldAutoStartLanTransport } from './lanAutoSyncCoordinator'
import { logRuntimeError } from '../services/logger'

export type LanNativeSyncBootDeps = {
  readSettings(): Promise<Record<string, unknown> | null | undefined>
  /** Desktop only: hand the helper this device's identity and the vault (it needs both
   *  before anything else, so a Mac without an identity is skipped). */
  configure?: (config: { deviceId: string; deviceName: string; repoPath: string }) => void
  send(command: { command: string; enabled?: boolean; reason?: string }): Promise<unknown>
  countPairedDevices(): Promise<number>
  vaultPath: string
}

export type LanNativeSyncBootResult = 'skipped' | 'configured' | 'started'

export async function bootNativeLanSync(deps: LanNativeSyncBootDeps): Promise<LanNativeSyncBootResult> {
  if (!deps.vaultPath) return 'skipped'
  const settings = await deps.readSettings()
  if (!settings) return 'skipped'
  if (deps.configure) {
    const identity = readRawSetting(settings, 'bluetoothDeviceIdentity') as { deviceId?: unknown; deviceName?: unknown } | undefined
    if (typeof identity?.deviceId !== 'string' || !identity.deviceId) return 'skipped'
    deps.configure({
      deviceId: identity.deviceId,
      deviceName: typeof identity.deviceName === 'string' ? identity.deviceName : '',
      repoPath: deps.vaultPath,
    })
  }
  const enabled = autoLanSyncEnabledFromAppSettings(settings)
  await deps.send({ command: 'set_auto_sync', enabled })
  const primed = readSetting(settings, 'lanTransportPrimed')
  const pairedDeviceCount = primed ? 0 : await deps.countPairedDevices().catch((error: unknown) => { logRuntimeError('lan_sync.paired_count_failed', error); return 0 })
  if (!shouldAutoStartLanTransport({ primed, autoEnabled: enabled, pairedDeviceCount })) return 'configured'
  await deps.send({ command: 'start_sync_transport', reason: 'auto' })
  return 'started'
}

/**
 * LAN sync follows the one reachability owner: the OS has no network at all (`offline`), so the
 * auto-sync switch goes off and nothing dials; when the network is back the switch returns to
 * the saved setting and peers are redialled once.
 */
export function followLanReachability(
  deps: Pick<LanNativeSyncBootDeps, 'readSettings' | 'send'> & { subscribe?: typeof subscribeReachability },
): () => void {
  let paused = false
  return (deps.subscribe ?? subscribeReachability)((state: NetworkReachability) => {
    if (state === 'offline') {
      if (paused) return
      paused = true
      void deps.send({ command: 'set_auto_sync', enabled: false })
      return
    }
    if (!paused) return
    paused = false
    void (async () => {
      const enabled = autoLanSyncEnabledFromAppSettings(await deps.readSettings())
      await deps.send({ command: 'set_auto_sync', enabled })
      if (enabled) await deps.send({ command: 'reconnect_peers' })
    })().catch((error: unknown) => { logRuntimeError('lan_sync.reachability_resume_failed', error) })
  })
}
