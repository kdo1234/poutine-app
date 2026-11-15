import syncSidecars from '../../shared/contracts/sync-sidecars/paths.json' with { type: 'json' }
import { settingsTable } from './settings/settingsTable'
import { isRecord } from './unknownText'

/**
 * A vault id this device took from a peer through LAN sync (native `VaultJoinRule`, restamped by
 * `VaultIdentity.stamp`), with the id the vault had before (absent when it had none). The
 * `vault_join` event with errorCode `joined` carries it (`SyncEvent.vaultIdAdoption`).
 */
export type VaultIdAdoption = { previousVaultId?: string; vaultId: string }

/** The `vault_join` event's errorCode values (J4-1). */
export const vaultJoinOutcome = { needsConsent: 'needs_consent', joined: 'joined' } as const

/**
 * The device-local app settings kept per vault: every map setting keyed by the vault's key
 * (`mapKey = "vault"`: the current user, sync status, remote sync, people-directory consent, ...).
 * A setting described that way is carried by an adoption with no code of its own.
 */
export const vaultKeyedSettingKeys: readonly string[] = Object.values(settingsTable.settings)
  .filter((entry) => entry.store === 'app' && entry.mapKey === 'vault')
  .map((entry) => entry.key)

/** The adoption a LAN sync event reports: a `joined` vault_join naming an id the vault had and a different one it took; null otherwise. */
export function vaultIdAdoptionFrom(event: { kind: string; errorCode?: string; vaultIdAdoption?: VaultIdAdoption }): Required<VaultIdAdoption> | null {
  if (event.kind !== 'vault_join' || event.errorCode !== vaultJoinOutcome.joined) return null
  const adoption = event.vaultIdAdoption
  if (typeof adoption?.previousVaultId !== 'string' || typeof adoption.vaultId !== 'string') return null
  if (!adoption.previousVaultId || !adoption.vaultId || adoption.previousVaultId === adoption.vaultId) return null
  return { previousVaultId: adoption.previousVaultId, vaultId: adoption.vaultId }
}

/**
 * Settings whose entry is dropped, not carried: `remoteSyncByVault` names a relay whose `main` holds
 * the vault under the id it had, and the relay refuses any other id (`RemoteGitRelayError.wrongVault`,
 * swift/PoutineGitCore RemoteGitRelay.verifyRemote / fetchMain). The binding is the relay's, shared
 * by every device of the old vault, so it cannot follow one device's adoption: carried, the setting
 * could only fail. The user connects the joined vault's relay again in Settings.
 */
const droppedOnAdoption = new Set(['remoteSyncByVault'])

/** One map setting's entry change: entries to set and entry keys to remove. */
export type VaultSettingEntriesChange = { set?: Record<string, unknown>; remove: string[] }

/**
 * The entry changes that move every vault-keyed setting's entry from the id the vault had to the one
 * it adopted. An entry already under the adopted id stays; a dropped setting's entry is not carried;
 * the previous id's entry goes either way, so a second run (two windows, a repeated event, the
 * durable record after the live event) changes nothing. Keyed by ids only, never by the folder
 * (READ-2): the vault keeps its settings wherever it is opened from next.
 */
export function adoptedVaultSettingsChanges(appSettings: Record<string, unknown>, adoption: Required<VaultIdAdoption>): Record<string, VaultSettingEntriesChange> {
  const changes: Record<string, VaultSettingEntriesChange> = {}
  for (const key of vaultKeyedSettingKeys) {
    const map = appSettings[key]
    if (!isRecord(map) || !Object.hasOwn(map, adoption.previousVaultId)) continue
    const carry = !droppedOnAdoption.has(key) && !Object.hasOwn(map, adoption.vaultId)
    changes[key] = { remove: [adoption.previousVaultId], ...(carry ? { set: { [adoption.vaultId]: map[adoption.previousVaultId] } } : {}) }
  }
  return changes
}

/** {@link adoptedVaultSettingsChanges} as whole maps, for an owner that writes a patch inside its queue (Electron main, the iOS settings queue). */
export function adoptedVaultSettingsPatch(appSettings: Record<string, unknown>, adoption: Required<VaultIdAdoption>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(adoptedVaultSettingsChanges(appSettings, adoption)).map(([key, change]) => {
    const kept = Object.fromEntries(Object.entries(appSettings[key] as Record<string, unknown>).filter(([entry]) => !change.remove.includes(entry)))
    return [key, { ...kept, ...change.set }]
  }))
}

/**
 * The adoptions a vault's device-local record lists (`vaultIdAdoptions` in
 * shared/contracts/sync-sidecars/paths.json, written by native `VaultIdentity.recordAdoption`), in
 * the order they happened. Throws on text that is not such a record (it is left as it is, READ-2).
 */
export function parseVaultIdAdoptionRecord(text: string): Required<VaultIdAdoption>[] {
  const parsed = JSON.parse(text) as unknown
  const listed = isRecord(parsed) ? parsed.adoptions : undefined
  const adoptions = Array.isArray(listed)
    ? listed.map((entry: unknown) => (isRecord(entry) ? vaultIdAdoptionFrom({ kind: 'vault_join', errorCode: vaultJoinOutcome.joined, vaultIdAdoption: entry as VaultIdAdoption }) : null))
    : [null]
  if (adoptions.some((adoption) => adoption === null)) throw new Error(`${syncSidecars.vaultIdAdoptions} is not a list of vault id adoptions; it was left unchanged.`)
  return adoptions as Required<VaultIdAdoption>[]
}

/** A settings owner's queued update: the patch is computed on the settings current inside the queue. */
export type QueuedAppSettingsUpdate = (patchFor: (current: Record<string, unknown>) => Record<string, unknown>) => Promise<unknown>

/**
 * The one carry both app-settings owners run on every LAN sync event they receive (Electron main
 * for every helper event, open window or not; the iOS platform API for every engine event): a
 * `joined` vault_join moves the vault's device-local settings to the adopted id through `update`.
 * Null (nothing written) for any other event.
 */
export function carryAdoptedVaultSettings(event: Parameters<typeof vaultIdAdoptionFrom>[0], update: QueuedAppSettingsUpdate): Promise<unknown> | null {
  const adoption = vaultIdAdoptionFrom(event)
  return adoption ? update((current) => adoptedVaultSettingsPatch(current, adoption)) : null
}
