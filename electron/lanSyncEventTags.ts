import type { SyncEvent, SyncEventKind, SyncPairedDeviceWire } from '../src/app/syncBridge'

/**
 * Kinds whose payload is one vault's content (changed paths, conflicts, remote status): one
 * that names no vault reaches no window rather than every window.
 */
const vaultContentEventKinds = new Set<SyncEventKind>([
  'sync_complete', 'remote_sync_status', 'conflicts', 'sync_conflict_resolved', 'sync_conflict_updated',
])

/**
 * The vault a renderer-visible event is about, or null for one every window gets (SEC-1, SEC-9,
 * electron/vaultEventRecipients.ts). The helper tags every event of a vault's sync context with
 * that vault's repoPath (HelperRepoContext.tag): the vault_join consent prompt, progress, errors,
 * heads and sync results alike, and each goes only to the windows that opened that vault. Its
 * device-level events (pairing, discovery, identity) and its own replies to commands that name no
 * vault stay untagged and go to every window; an untagged vault-content event goes to none.
 */
export function lanSyncEventVaultRoot(event: SyncEvent): string | null {
  if (typeof event.repoPath === 'string' && event.repoPath) return event.repoPath
  return vaultContentEventKinds.has(event.kind) ? '' : null
}

/** Helper events main consumes itself and never forwards to renderer windows. */
const mainOnlyEventKinds = new Set<SyncEventKind>([
  // L2: a peer's wake info carries its APNs device token — main's APNs sender keeps it.
  'peer_wake_info',
  // L2: pending peers drive main's idle-sleep hold and silent pushes.
  'peers_pending',
])

export function isRendererVisibleLanSyncEvent(event: SyncEvent): boolean {
  return !mainOnlyEventKinds.has(event.kind)
}

/** The paired-device list without peers' wake info (APNs tokens, MACs stay in main). */
export function pairedDevicesForRenderer(devices: readonly SyncPairedDeviceWire[]): SyncPairedDeviceWire[] {
  return devices.map((device) => {
    if (!('wake' in device)) return device
    const { wake: _wake, ...rest } = device
    return rest
  })
}

/** An event as a renderer window may see it. */
export function forRenderer(event: SyncEvent, eventId: string): SyncEvent {
  return { ...event, ...(event.pairedDevices ? { pairedDevices: pairedDevicesForRenderer(event.pairedDevices) } : {}), eventId }
}
