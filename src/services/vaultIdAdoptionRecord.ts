import syncSidecars from '../../shared/contracts/sync-sidecars/paths.json' with { type: 'json' }
import { adoptedVaultSettingsChanges, parseVaultIdAdoptionRecord } from '../domain/vaultIdAdoption'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { corePlatformApi } from '../platform/platformApi'
import { updateAppSettingsEntries } from './appSettingsPatch'
import { readVaultTextIfPresent } from './vaultFileRead'
import { logRuntimeError } from './logger'
import { deleteRemoteSyncToken } from './remoteSyncConfig'

/**
 * The durable half of the adoption carry (the live half is the `joined` vault_join event,
 * src/domain/vaultIdAdoption.ts). Native writes each adoption to the vault's device-local record
 * before it stamps the new id (`VaultIdentity.recordAdoption`, under `.poutine/sync/`, never synced,
 * moved with the folder). At a vault open the record's adoptions are carried in order, then the
 * record goes: an event no app-settings owner ran (the app killed or suspended mid-sync, Electron
 * main gone between the stamp and the event) still moves the vault's device-local settings, from
 * whatever folder the vault opens from. After the live event this finds nothing left to move.
 *
 * `currentVaultId` is the id settings.yaml holds now. A record whose last adoption is not that id
 * describes a stamp that did not happen, and goes without carrying anything. A record that can't be
 * read or parsed is kept and nothing is carried (READ-2); native replaces it at its next adoption.
 */
export async function carryRecordedVaultIdAdoptions(root: string, currentVaultId: string | undefined): Promise<void> {
  const api = corePlatformApi()
  if (!api) return
  const path = joinVaultPath(root, syncSidecars.vaultIdAdoptions)
  let adoptions: ReturnType<typeof parseVaultIdAdoptionRecord>
  try {
    const text = await readVaultTextIfPresent(path)
    if (text === null) return
    adoptions = parseVaultIdAdoptionRecord(text)
  } catch (error) {
    logRuntimeError('vault.id_adoptions_unreadable', error)
    return
  }
  if (currentVaultId && adoptions.at(-1)?.vaultId === currentVaultId) {
    for (const adoption of adoptions) {
      const changes = adoptedVaultSettingsChanges(await api.readAppSettings(), adoption)
      for (const [key, change] of Object.entries(changes)) await updateAppSettingsEntries(key, change)
      // The relay refuses the adopted id: the old id's token goes too, entry or not (best-effort, idempotent).
      await deleteRemoteSyncToken(adoption.previousVaultId)
    }
  }
  await api.deleteFile(path)
}
