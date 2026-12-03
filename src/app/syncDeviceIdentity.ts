import { bytesToBase64 } from '../platform/base64Bytes'
import type { SyncDeviceInfo } from '../platform/syncBridgeTypes'
import { getDeviceClass, isIPadDeviceClass, isLinuxDeviceClass, isPhoneDeviceClass, isWindowsDeviceClass, type DeviceClass } from './deviceClass'
import { asciiIdPart } from '../domain/ids'
import { registerSettingParser } from '../domain/settings/settingRegistries'
import { bytesToHex } from '../domain/bytesToHex'

export type SyncDeviceIdentity = {
  deviceId: string
  deviceName: string
  publicKey: string
  syncKeyAgreementPublicKey?: string
}

/** A pairing session's public ids. The pairing code itself is generated natively. */
export type SyncPairingSession = {
  pairingSessionId: string
  nonce: string
}

export function syncDeviceIdentityFromSettings(settings: Record<string, unknown> | undefined): SyncDeviceIdentity | null {
  const raw = settings?.bluetoothDeviceIdentity
  if (!raw || typeof raw !== 'object') return null
  const identity = raw as Partial<SyncDeviceIdentity>
  if (typeof identity.deviceId !== 'string' || !identity.deviceId.trim()) return null
  if (typeof identity.deviceName !== 'string' || !identity.deviceName.trim()) return null
  if (typeof identity.publicKey !== 'string' || !identity.publicKey.trim()) return null
  return {
    deviceId: identity.deviceId.trim(),
    deviceName: identity.deviceName.trim(),
    publicKey: identity.publicKey.trim(),
    ...(typeof identity.syncKeyAgreementPublicKey === 'string' && identity.syncKeyAgreementPublicKey.trim() ? { syncKeyAgreementPublicKey: identity.syncKeyAgreementPublicKey.trim() } : {}),
  }
}

/** `seed.deviceId` is main's boot-minted id (`deviceIdentity()`): the id is never made here. */
export async function createSyncDeviceIdentity(seed: Partial<SyncDeviceIdentity> & { deviceId: string }, deviceInfo?: SyncDeviceInfo): Promise<SyncDeviceIdentity> {
  return {
    deviceId: normalizedNativeDeviceId(deviceInfo) || normalizeSyncDeviceId(seed.deviceId),
    deviceName: seed.deviceName?.trim() || defaultSyncDeviceName(deviceInfo),
    publicKey: seed.publicKey?.trim() || await generateSyncPublicKey(),
    ...(seed.syncKeyAgreementPublicKey?.trim() ? { syncKeyAgreementPublicKey: seed.syncKeyAgreementPublicKey.trim() } : {}),
  }
}

/** The native device facts the id is derived from (an iPad's or iPhone's own id). Undefined when this host has none to ask; a failed ask throws, because without it the id would be the seed's and differ from the one other code derives (that device's chats would read as another device's). */
export async function readLocalDeviceInfo(store: { getDeviceInfo?: () => Promise<SyncDeviceInfo | undefined> }): Promise<SyncDeviceInfo | undefined> {
  return store.getDeviceInfo ? store.getDeviceInfo() : undefined
}

/** The id and name this device writes under (a chat records them): the id the sync panel holds, from the same order (native id, then the saved identity's id, then the boot seed), with no keys made. */
export function localDeviceIdAndName(seedDeviceId: string, saved: { deviceId?: unknown; deviceName?: unknown } | undefined, deviceInfo?: SyncDeviceInfo): { id: string; name: string } {
  const savedId = typeof saved?.deviceId === 'string' ? saved.deviceId.trim() : ''
  const savedName = typeof saved?.deviceName === 'string' ? saved.deviceName.trim() : ''
  return {
    id: normalizedNativeDeviceId(deviceInfo) || savedId || normalizeSyncDeviceId(seedDeviceId),
    name: savedName || defaultSyncDeviceName(deviceInfo),
  }
}

export function syncDeviceIdentityWithDeviceInfo(identity: SyncDeviceIdentity, deviceInfo?: SyncDeviceInfo): SyncDeviceIdentity {
  const nativeDeviceId = normalizedNativeDeviceId(deviceInfo)
  const nativeName = defaultSyncDeviceName(deviceInfo)
  const nextIdentity = nativeDeviceId ? { ...identity, deviceId: nativeDeviceId } : identity
  if (!shouldReplaceSyncDeviceName(nextIdentity.deviceName, deviceInfo)) return nextIdentity
  return { ...nextIdentity, deviceName: nativeName }
}

export function normalizeSyncDeviceId(value: string | undefined) {
  return asciiIdPart(value ?? '', '_', '_-').slice(0, 64)
}

function normalizedNativeDeviceId(deviceInfo?: SyncDeviceInfo) {
  const kind = deviceInfo?.kind?.toLowerCase()
  if (kind !== 'ipad' && kind !== 'iphone') return ''
  return deviceInfo?.deviceId?.trim().slice(0, 128) ?? ''
}

export function createSyncPairingSession(): SyncPairingSession {
  return {
    pairingSessionId: cryptoRandomUUID(),
    nonce: bytesToBase64(randomBytes(16)),
  }
}

async function generateSyncPublicKey() {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Secure key generation is unavailable in this renderer.')
  }
  const keyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const raw = await globalThis.crypto.subtle.exportKey('raw', keyPair.publicKey)
  return bytesToBase64(new Uint8Array(raw))
}

export function defaultSyncDeviceName(deviceInfo?: SyncDeviceInfo) {
  const nativeDisplayName = deviceInfo?.displayName?.trim()
  if (nativeDisplayName) return nativeDisplayName
  const baseName = syncDeviceBaseName(deviceInfo)
  const systemLabel = syncDeviceSystemLabel(deviceInfo)
  return systemLabel && !baseName.includes(systemLabel) ? `${baseName} (${systemLabel})` : baseName
}

function shouldReplaceSyncDeviceName(value: string, deviceInfo?: SyncDeviceInfo) {
  const trimmed = value.trim()
  if (!trimmed) return true
  const kind = deviceInfo?.kind?.toLowerCase()
  if ((kind === 'ipad' || kind === 'iphone') && /^mac$/i.test(trimmed)) return true
  return isGenericSyncDeviceName(trimmed) && Boolean(deviceInfo)
}

function isGenericSyncDeviceName(value: string) {
  // Matches the auto-generated defaults — a bare model name ("iPad") OR the
  // model-plus-system form defaultSyncDeviceName builds ("iPad (iPadOS 26.5)") — so an
  // auto name is replaced once a better one is available (e.g. the real device name from
  // the user-assigned-device-name entitlement, or the Mac's computer name). A name the
  // user typed ("Alex's iPad") doesn't match, so it's never overwritten.
  return /^(mac|windows|linux|ipad|iphone|poutine device)( \(.+\))?$/i.test(value.trim())
}

function syncDeviceBaseName(deviceInfo?: SyncDeviceInfo) {
  const name = deviceInfo?.name?.trim()
  if (name) return name
  const modelName = deviceInfo?.modelName?.trim()
  if (modelName) return modelName
  const kind = deviceInfo?.kind?.toLowerCase()
  if (kind === 'iphone') return 'iPhone'
  if (kind === 'ipad') return 'iPad'
  if (kind === 'mac') return 'Mac'
  // APP-3: no native kind — ask the device-class capability model, never
  // the raw navigator platform string or userAgent (iPadOS reports `MacIntel`, so an iPad would be "Mac").
  return deviceClassDisplayName(getDeviceClass())
}

function deviceClassDisplayName(deviceClass: DeviceClass) {
  if (isPhoneDeviceClass(deviceClass)) return 'iPhone'
  if (isIPadDeviceClass(deviceClass)) return 'iPad'
  if (isWindowsDeviceClass(deviceClass)) return 'Windows'
  if (isLinuxDeviceClass(deviceClass)) return 'Linux'
  return 'Mac'
}

function syncDeviceSystemLabel(deviceInfo?: SyncDeviceInfo) {
  const systemName = deviceInfo?.systemName?.trim()
  const systemVersion = deviceInfo?.systemVersion?.trim()
  if (!systemName && !systemVersion) return ''
  return [systemName, systemVersion].filter(Boolean).join(' ')
}

export function cryptoRandomUUID() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }
  const bytes = randomBytes(16)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = bytesToHex(bytes)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function randomBytes(count: number) {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Secure random byte generation is unavailable in this renderer.')
  }
  return globalThis.crypto.getRandomValues(new Uint8Array(count))
}

declare module '../domain/settings/settingTypes' {
  interface CustomSettingValues {
    bluetoothDeviceIdentity: SyncDeviceIdentity | null
  }
}

registerSettingParser('bluetoothDeviceIdentity', (raw) => syncDeviceIdentityFromSettings({ bluetoothDeviceIdentity: raw }))
