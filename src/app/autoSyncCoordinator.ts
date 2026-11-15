import type { SyncPairedDevice } from './syncStateMachine'
import { formatRelative } from '../domain/appLocale'
import { settingFromRaw } from '../domain/settings/readSetting'
import { nowMs } from '../domain/dateKeys'

export type AutoSyncLastRunByDevice = Record<string, string>

type AutoSyncStatusKind = 'off' | 'waiting' | 'nearby' | 'syncing' | 'synced' | 'conflict'

export type AutoSyncStatus = {
  kind: AutoSyncStatusKind
  message: string
}

export function autoSyncLastRunFromSettings(value: unknown): AutoSyncLastRunByDevice {
  return settingFromRaw('autoLanSyncLastRunByDevice', value)
}

export function autoSyncStatus({
  enabled,
  pairedDevices,
  reachableDeviceIds,
  lastRunByDevice,
  blockedDeviceIds,
  pendingDeviceId,
  conflictBlocked,
  now = nowMs(),
}: {
  enabled: boolean
  pairedDevices: SyncPairedDevice[]
  reachableDeviceIds: Set<string>
  lastRunByDevice: AutoSyncLastRunByDevice
  blockedDeviceIds?: Set<string>
  pendingDeviceId?: string
  conflictBlocked?: boolean
  now?: number
}): AutoSyncStatus {
  if (!enabled) return { kind: 'off', message: 'Auto sync is off.' }
  if (conflictBlocked || (blockedDeviceIds && blockedDeviceIds.size > 0)) return { kind: 'conflict', message: 'Conflict needs review.' }
  const pendingDevice = pairedDevices.find((device) => device.id === pendingDeviceId)
  if (pendingDevice) return { kind: 'syncing', message: `Auto-syncing ${pendingDevice.name}…` }
  const latestRun = latestAutoSyncRun(lastRunByDevice)
  if (latestRun) return { kind: 'synced', message: `Auto-synced ${formatRelative(Date.parse(latestRun.timestamp), now)}.` }
  const reachableDevice = pairedDevices.find((device) => reachableDeviceIds.has(device.id))
  if (reachableDevice) return { kind: 'nearby', message: `Nearby: ${reachableDevice.name}` }
  return { kind: 'waiting', message: 'Waiting for device to open Poutine.' }
}

export function autoSyncDeviceStatus({
  device,
  reachable,
  lastRunByDevice,
  blocked,
  now = nowMs(),
}: {
  device: SyncPairedDevice
  reachable: boolean
  lastRunByDevice: AutoSyncLastRunByDevice
  blocked?: boolean
  now?: number
}) {
  if (blocked) return 'Conflict needs review'
  const lastRunAt = Date.parse(lastRunByDevice[device.id] ?? '')
  if (!Number.isNaN(lastRunAt)) return `${reachable ? 'Nearby' : 'Not reachable'} · Auto-synced ${formatRelative(lastRunAt, now)}`
  return reachable ? 'Nearby · Not auto-synced yet' : 'Not reachable · Waiting for device to open Poutine'
}

function latestAutoSyncRun(lastRunByDevice: AutoSyncLastRunByDevice) {
  return Object.entries(lastRunByDevice).reduce<{ deviceId: string; timestamp: string } | null>((latest, [deviceId, timestamp]) => {
    const time = Date.parse(timestamp)
    if (Number.isNaN(time)) return latest
    if (!latest || time > Date.parse(latest.timestamp)) return { deviceId, timestamp }
    return latest
  }, null)
}

/** "Synced N min ago" from the most recent per-device sync timestamp, or
 *  "Not synced yet" when there is no recorded sync. Always renderable. */
export function lastSyncedRelativeLabel(lastRunByDevice: Record<string, string>, now = nowMs()): string {
  const mostRecent = Object.values(lastRunByDevice).reduce((max, timestamp) => {
    const parsed = Date.parse(timestamp)
    if (Number.isNaN(parsed)) return max
    return Number.isNaN(max) ? parsed : Math.max(max, parsed)
  }, Number.NaN)
  if (Number.isNaN(mostRecent)) return 'Not synced yet'
  return `Synced ${formatRelative(mostRecent, now)}`
}
