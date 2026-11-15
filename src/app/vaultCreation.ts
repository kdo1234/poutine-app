import { platformRuntimePolicy } from './platformPolicy'
import type { NewVaultLocation } from '../domain/newVaultLocation'
import { errorMessageOr } from '../domain/errors.ts'
import type { ActionRegistry } from './actions/actionRegistry'
import { openVaultPathAction, type VaultSwitchResult } from './actions/vaultActions'

export type VaultCreationLocation = 'default' | 'choose'

/** Where "Create vault" would put the new vault, for display; null when unknown. */
export async function defaultNewVaultLocation(): Promise<NewVaultLocation | null> {
  try {
    return (await platformRuntimePolicy().vaultCreator?.defaultNewVaultLocation?.()) ?? null
  } catch {
    // best-effort: no default folder means the user picks one
    return null
  }
}

/**
 * Desktop "Create vault": the main process creates the folder (default
 * Documents/Poutine, or inside a folder the user picks) and the renderer opens
 * it through the normal vault-open path, which stamps and initializes it.
 */
export async function createAndOpenVault(
  location: VaultCreationLocation,
  deps: { navActions: ActionRegistry; setRecoveryMessage: (message: string) => void },
): Promise<VaultSwitchResult> {
  const creator = platformRuntimePolicy().vaultCreator
  if (!creator) return { done: false }
  const result = await creator.createVault({ location }).catch((error: unknown) => ({
    ok: false as const,
    reason: errorMessageOr(error, 'Unable to create the vault.'),
  }))
  if (result.ok) {
    return openVaultPathAction(deps.navActions, result.path)
  }
  if (result.reason !== 'cancelled') deps.setRecoveryMessage(result.reason)
  return { done: false }
}
