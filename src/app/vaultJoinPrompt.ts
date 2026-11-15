import type { SyncCommand, SyncEvent } from '../platform/syncBridgeTypes'
import { vaultJoinOutcome } from '../domain/vaultIdAdoption'

/**
 * J4-1: a first LAN sync with a device would join that device's vault while this vault already
 * holds the user's own objects. The native join rule (VaultJoinRule) refuses and sends a
 * `vault_join` event with errorCode `needs_consent`; the user chooses Join (merge), which syncs
 * again with `joinVault`, or Keep separate, which leaves both vaults as they are. errorCode
 * `joined` reports that this device took the peer's vault id (with no objects of its own, or
 * after Join).
 */
export type VaultJoinPrompt = {
  deviceId: string
  deviceName: string
  message: string
  /** The vault the helper asked about (its event's repoPath, SEC-9); a single-vault bridge names none. */
  repoPath?: string
}

/** Join (merge) or Keep separate, handed the prompt it answers. */
export type VaultJoinChoice = (prompt: VaultJoinPrompt) => void

export const vaultJoinLabels = {
  region: 'Merge two vaults',
  join: 'Join (merge)',
  keepSeparate: 'Keep separate',
} as const

/** The open prompt after `event`: `needs_consent` opens one for its device, `joined` closes it, other events leave it. */
export function vaultJoinPromptAfter(current: VaultJoinPrompt | null, event: SyncEvent): VaultJoinPrompt | null {
  if (event.kind !== 'vault_join') return current
  if (event.errorCode !== vaultJoinOutcome.needsConsent || !event.device?.id) return null
  const deviceName = event.device.name || event.device.id
  return {
    deviceId: event.device.id,
    deviceName,
    message: event.message || `This device has its own notes and has never synced with ${deviceName}.`,
    ...(event.repoPath ? { repoPath: event.repoPath } : {}),
  }
}

/** Join (merge): sync again with the prompt's device, adopting its vault id, for the vault the prompt asked about. */
export function vaultJoinSyncCommand(prompt: VaultJoinPrompt): Omit<SyncCommand, 'id'> {
  return { command: 'sync', deviceId: prompt.deviceId, deviceName: prompt.deviceName, joinVault: true, ...(prompt.repoPath ? { repoPath: prompt.repoPath } : {}) }
}

/** Status text for a `vault_join` event that joined the peer's vault; null otherwise. */
export function vaultJoinedMessage(event: SyncEvent): string | null {
  if (event.kind !== 'vault_join' || event.errorCode !== vaultJoinOutcome.joined) return null
  return event.message || `Joined ${event.device?.name || event.device?.id || 'the paired device'}'s vault.`
}

/** The event-log line for Keep separate. */
export function vaultKeptSeparateMessage(prompt: VaultJoinPrompt): string {
  return `Kept this vault separate from ${prompt.deviceName}. Nothing was merged.`
}
