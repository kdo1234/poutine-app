import { syncErrorClasses, type SyncErrorClass } from '../platform/nativeContracts.generated'

/**
 * W1: how a sync failure is classified. The native side states the class where the error is thrown
 * (`errorClass` on error, sync_transport_error, pairing_expired and failed sync_complete events);
 * the renderer reads that code and never the message text (concern `sync-error-classifier`).
 * A failure with no code (a rejected command, a renderer-made error) is `undefined`, which every
 * rule below treats as a real, red failure that is not retried.
 */
export function syncErrorClass(source: unknown): SyncErrorClass | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  const code = (source as { errorClass?: unknown }).errorClass
  return syncErrorClasses.find((known) => known === code)
}

/** Peer not up yet / connection dropped: retried on its own, shown as a soft status, never red. */
export function isTransientSyncFailure(source: unknown): boolean {
  return syncErrorClass(source) === 'transient'
}

/** A pairing handshake failure (expired or wrong code, rejected or unsigned response). */
export function isPairingSyncFailure(source: unknown): boolean {
  return syncErrorClass(source) === 'pairing'
}

/** A trust refusal: shown red, never auto-retried. */
export function isSecuritySyncFailure(source: unknown): boolean {
  return syncErrorClass(source) === 'security'
}
