import type { SyncErrorClass } from '../platform/nativeContracts.generated'
import type { SyncDeviceIdentity } from './syncDeviceIdentity'

export type SyncStatus =
  | { kind: 'idle' | 'success'; message: string }
  | {
      kind: 'progress'
      message: string
      /** What a progress status is doing, set by the code that raises it. */
      phase?: 'syncing'
    }
  | {
      kind: 'error'
      message: string
      /** An error status's class code, copied from the event or error that raised it (see syncErrors.ts). */
      errorClass?: SyncErrorClass
      /** An error status raised while advertising this device (Bluetooth or key setup), which ends the pairing session. */
      advertiseFailure?: boolean
    }

export type SyncPairedDevice = {
  id: string
  name: string
  publicKey: NonNullable<SyncEvent['device']>['publicKey']
  keyAgreementPublicKey: NonNullable<SyncEvent['device']>['syncKeyAgreementPublicKey']
}

/** The paired-device list load: an error carries its own message, so no other state holds it. */
export type SyncPairedDevicesStatus =
  | { kind: 'idle' }
  | { kind: 'refreshing' }
  | { kind: 'error'; message: string }

export const SYNC_PAIRED_DEVICES_IDLE: SyncPairedDevicesStatus = { kind: 'idle' }

/** The visible error text: only an error status has one. */
export function syncStatusError(status: SyncStatus): string {
  return status.kind === 'error' ? status.message : ''
}

/** Transition for a panel-set error text: a message becomes the error status, an empty text clears an error status only. */
export function syncStatusWithErrorText(current: SyncStatus, message: string): SyncStatus {
  if (message) return { kind: 'error', message }
  return current.kind === 'error' ? { kind: 'idle', message: '' } : current
}

export const SYNC_EVENT_LIMIT = 100
export const SYNC_NOT_REACHABLE_MESSAGE = 'Device is not reachable. Open Poutine on the other device.'

export function syncCommandErrorMessage(reason: string | undefined, errorClass?: SyncErrorClass) {
  if (!reason) return 'Sync helper is unavailable.'
  return errorClass === 'transient' ? SYNC_NOT_REACHABLE_MESSAGE : reason
}

/** A pairing failure (class `pairing`) that later non-pairing events must not overwrite. */
export function isPairingBlockingStatus(status: SyncStatus) {
  return status.kind === 'error' && status.errorClass === 'pairing'
}

export function isManualSyncTransportCommand(command: Omit<SyncCommand, 'id'>) {
  return command.command === 'start_sync_transport' && command.reason === 'manual'
}

// An AUTOMATIC transport start is one the app fires on its own (mount, window focus,
// visibility change, a paired device appearing, background auto-sync) — i.e. NOT a
// `reason: 'manual'` start. These are the ones that would pop the OS Local Network
// permission prompt before the user has engaged sync, so they stay dormant until
// the transport has been "primed" by an explicit user action.
export function isAutomaticSyncTransportStart(command: Omit<SyncCommand, 'id'>) {
  return command.command === 'start_sync_transport' && !isManualSyncTransportCommand(command)
}

// Commands that represent an explicit user action in the sync screen (pressing a
// button or a manual transport start). They justify — and naturally trigger — the OS
// permission prompt, and they "prime" the transport so later automatic starts are
// allowed (preserving passive/background sync after the first opt-in).
export function commandPrimesSyncTransport(command: Omit<SyncCommand, 'id'>) {
  switch (command.command) {
    case 'scan':
    case 'advertise':
    case 'pair':
    case 'sync':
    case 'exchange_heads':
    case 'send_bundle':
    case 'receive_bundle':
      return true
    case 'start_sync_transport':
      return isManualSyncTransportCommand(command)
    default:
      return false
  }
}

export function commandShouldClearVisibleError(command: Omit<SyncCommand, 'id'>) {
  return command.command !== 'start_sync_transport' || isManualSyncTransportCommand(command)
}

/**
 * Event kinds that are RPC responses or internal request plumbing — replies the
 * main process matches to a pending `requestLanSyncResponse` call, or requests the
 * helper sends to the renderer. They carry no human-meaningful "sync activity" and
 * have no `message`, so surfacing them in the activity feed only produces noise
 * (the generic "Sync reported an event." fallback). Kept out of the visible feed.
 */
const INTERNAL_SYNC_EVENT_KINDS: ReadonlySet<string> = new Set([
  'identity',
  'conflicts',
  'paired_devices',
  'paired_devices_cleared',
  'flush_drafts_request',
])

/** Terminal sync phases that arrive as a `progress` status but only duplicate the
 *  real terminal event (sync_complete / sync_transport_error) that carries the
 *  meaningful message. Shown raw they read as useless "…: complete" / "…: error" lines. */
const TERMINAL_PROGRESS_PHASES: ReadonlySet<string> = new Set(['complete', 'error', 'conflict', 'idle'])

/** Whether an event belongs in the user-facing activity feed (vs. RPC/internal plumbing). */
export function isFeedVisibleSyncEvent(event: SyncEvent) {
  if (INTERNAL_SYNC_EVENT_KINDS.has(event.kind)) return false
  if (event.kind === 'progress' && TERMINAL_PROGRESS_PHASES.has(event.status ?? '')) return false
  return true
}

export function isDuplicateDiscoveryOrReachabilityEvent(current: TimestampedSyncEvent, next: SyncEvent) {
  const nextDevice = next.device
  const currentDevice = current.device
  if (!nextDevice?.id || !currentDevice?.id) return false

  if (next.kind === 'device_found' && current.kind === 'device_found') {
    const sameDevice = currentDevice.id === nextDevice.id
      || Boolean(currentDevice.peripheralId && nextDevice.peripheralId && currentDevice.peripheralId === nextDevice.peripheralId)
    return sameDevice
  }

  if ((next.kind === 'sync_peer_found' || next.kind === 'sync_peer_connected') && current.kind === next.kind) {
    return currentDevice.id === nextDevice.id
  }

  return false
}

export function mergeDuplicateDiscoveryOrReachabilityEvent(current: TimestampedSyncEvent | undefined, next: SyncEvent) {
  if (!current?.device || !next.device || !isDuplicateDiscoveryOrReachabilityEvent(current, next)) return next
  if (next.kind !== 'device_found' || current.kind !== 'device_found') return next
  return {
    ...next,
    device: {
      ...current.device,
      ...next.device,
      lastSeenAt: next.device.lastSeenAt ?? current.device.lastSeenAt,
    },
  }
}

type NativePairedDevice = {
  deviceId: string
  deviceName?: string
  publicKey: string
  keyAgreementPublicKey: string
  keyId: string
  isRevoked: boolean
}

export function pairedDevicesFromNativeDevices(devices: NativePairedDevice[]): SyncPairedDevice[] {
  return devices
    .filter((device) => !device.isRevoked && device.keyId !== 'self' && device.publicKey && device.keyAgreementPublicKey)
    .map((device) => ({
      id: device.deviceId,
      name: device.deviceName || device.deviceId,
      publicKey: device.publicKey,
      keyAgreementPublicKey: device.keyAgreementPublicKey,
    }))
}

export function syncIdentityNeedsPersisted(loaded: SyncDeviceIdentity | null, next: SyncDeviceIdentity) {
  return !loaded
    || loaded.deviceId !== next.deviceId
    || loaded.deviceName !== next.deviceName
    || loaded.publicKey !== next.publicKey
    || loaded.syncKeyAgreementPublicKey !== next.syncKeyAgreementPublicKey
}
