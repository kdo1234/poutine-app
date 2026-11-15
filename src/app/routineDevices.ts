import { readRawSetting } from '../domain/settings/readSetting'
import { pairedDevicesFromNativeDevices } from './syncStateMachine'
import { deviceIdentityStore, pairedDeviceStore } from './syncAdapter'
import { pairedDeviceAnswer } from './pairedDeviceAnswer'
import { setCachedRoutineDeviceDirectory, type RoutineDeviceDirectory } from './routineLocalDevice'
import { isMobileBuild } from './deviceClass'
import type { AssignableDevice, DevicePlatform } from '../domain/deviceAssignment'
import type { RendererPairedDevice } from '../platform/syncBridgeTypes'
import { logRuntimeError } from '../services/logger'

export { cachedRoutineDeviceDirectory, routineLocalDeviceId, type RoutineDeviceDirectory } from './routineLocalDevice'

type NativePairedDevice = RendererPairedDevice

export type RoutineDeviceDirectoryDeps = {
  readAppSettings?: () => Promise<Record<string, unknown> | undefined>
  listPairedDevices?: () => Promise<NativePairedDevice[]>
  /** This device's sync id (main's boot-minted id, or iOS's native id). */
  deviceIdentity?: () => Promise<{ deviceId: string }>
  /** This device's platform (the Mac app or the iOS app). */
  localPlatform?: DevicePlatform
  /** The paired list comes from the sync helper, which may not be running;
   *  never let it hold up the routine or the picker (default 3 s). */
  pairedListTimeoutMs?: number
}

function defaultDeps(): RoutineDeviceDirectoryDeps {
  const identity = deviceIdentityStore()
  const paired = pairedDeviceStore()
  return {
    readAppSettings: identity.readAppSettings,
    listPairedDevices: paired.list,
    deviceIdentity: identity.deviceIdentity,
    localPlatform: isMobileBuild() ? 'ios' : 'mac',
  }
}

function deviceNameFrom(settings: Record<string, unknown> | undefined): string {
  const raw = (settings ? readRawSetting(settings, 'bluetoothDeviceIdentity') : undefined) as { deviceName?: unknown } | undefined
  return typeof raw?.deviceName === 'string' && raw.deviceName.trim() ? raw.deviceName.trim() : 'This device'
}

export async function loadRoutineDeviceDirectory(deps: RoutineDeviceDirectoryDeps = defaultDeps()): Promise<RoutineDeviceDirectory> {
  const settings = await deps.readAppSettings?.().catch((error: unknown) => { logRuntimeError('settings.routine_devices_read_failed', error); return undefined })
  const deviceId = (await deps.deviceIdentity?.().catch((error: unknown) => { logRuntimeError('settings.device_identity_failed', error); return undefined }))?.deviceId.trim() ?? ''
  const local: AssignableDevice = {
    id: deviceId,
    name: deviceNameFrom(settings),
    ...(deps.localPlatform ? { platform: deps.localPlatform } : {}),
  }
  const listPairedDevices = deps.listPairedDevices
  let listed: NativePairedDevice[] = []
  const answer = listPairedDevices
    ? await pairedDeviceAnswer(async () => { listed = await listPairedDevices(); return listed }, deps.pairedListTimeoutMs ?? 3000)
    : { known: true as const }
  const nativeDevices = listPairedDevices && answer.known ? listed : []
  const facts = new Map(nativeDevices.map((device) => [device.deviceId, device]))
  const paired = pairedDevicesFromNativeDevices(nativeDevices)
    .filter((device) => device.id !== local.id)
    .map((device) => assignableDevice(device.id, device.name, facts.get(device.id)))
  const retired = nativeDevices
    .filter((device) => device.isRevoked && device.deviceId && device.deviceId !== local.id)
    .map((device) => assignableDevice(device.deviceId, device.deviceName || device.deviceId, device))
  return { local, paired, retired, ...(answer.known ? {} : { pairedUnknown: true }) }
}

function assignableDevice(id: string, name: string, native: NativePairedDevice | undefined): AssignableDevice {
  return {
    id,
    name,
    ...(native?.platform === 'mac' || native?.platform === 'ios' ? { platform: native.platform } : {}),
    ...(native?.timeZone ? { timeZone: native.timeZone } : {}),
    ...(native?.lastSeenAt ? { lastSeenAt: native.lastSeenAt } : {}),
  }
}

/** Load (and cache) the directory; the routine primes it before it starts. */
export async function primeRoutineDeviceDirectory(deps?: RoutineDeviceDirectoryDeps): Promise<RoutineDeviceDirectory> {
  const directory = await loadRoutineDeviceDirectory(deps)
  setCachedRoutineDeviceDirectory(directory)
  return directory
}
