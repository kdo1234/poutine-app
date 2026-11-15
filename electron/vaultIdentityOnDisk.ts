import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCode } from '../src/domain/errors'
import { vaultIdFromSettingsYaml, vaultSettingsKeyFor } from '../src/services/vaultSettings'
import { logElectronError } from './logger'

/** The vault's synced `vaultId` (settings/settings.yaml), or undefined while unstamped or unreadable. */
export async function stampedVaultId(vaultPath: string): Promise<string | undefined> {
  const settingsPath = join(vaultPath, 'settings/settings.yaml')
  if (!existsSync(settingsPath)) return undefined
  try {
    return vaultIdFromSettingsYaml(await readFile(settingsPath, 'utf8'))
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') logElectronError('vault.stamped_id_unreadable', error)
    return undefined
  }
}

/** The key a vault's rows are indexed under (`vaultSettingsKeyFor`: the stamped id, else the path id). */
export async function vaultKeyForRoot(root: string): Promise<string> {
  return vaultSettingsKeyFor({ vaultId: await stampedVaultId(root) }, root)
}
