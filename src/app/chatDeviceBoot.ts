import { readRawSetting } from '../domain/settings/readSetting'
import { logRuntimeError } from '../services/logger'
import { setChatDeviceIdentity } from '../services/chatVault'
import { deviceIdentityStore } from './syncAdapter'
import { localDeviceIdAndName, readLocalDeviceInfo } from './syncDeviceIdentity'

/** The name and device facts only choose the name shown: a failed read is logged and the default name is used. */
function loggedUnknown(error: unknown): undefined {
  logRuntimeError('chat.device_identity_failed', error)
  return undefined
}

/** Tells chatVault which device this is, so a new chat records it and its writers know their own chats. Unset on failure: chat writes then refuse (READ-2). */
export async function setChatDeviceFromBoot(store = deviceIdentityStore()): Promise<void> {
  try {
    const seed = await store.deviceIdentity?.()
    const deviceId = seed?.deviceId.trim() ?? ''
    if (!deviceId) return
    const settings = await store.readAppSettings?.().catch(loggedUnknown)
    const savedRaw = settings ? readRawSetting(settings, 'bluetoothDeviceIdentity') : undefined
    const saved = savedRaw && typeof savedRaw === 'object' ? savedRaw as { deviceId?: unknown; deviceName?: unknown } : undefined
    // A failed ask is no identity (below): a seed-only id would differ from the sync identity's id.
    const deviceInfo = await readLocalDeviceInfo(store)
    setChatDeviceIdentity(localDeviceIdAndName(deviceId, saved, deviceInfo))
  } catch (error) {
    // No identity: chat writes refuse (READ-2), so nothing is written under a wrong device. The error is logged.
    logRuntimeError('chat.device_identity_failed', error)
  }
}
