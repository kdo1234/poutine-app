import { createVaultWriteCoordinator, type VaultWriteCoordinator } from './vaultWriteCoordinator'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * The write coordinator of each open vault, by root, for code that writes vault
 * files but is not handed the coordinator (editors, import actions). The app and
 * every mounted-vault runtime register theirs (`createAppVaultWriteCoordinator`);
 * a root nobody registered (tests, a vault not open in this window) gets one
 * plain coordinator, so its writes are still one job at a time (STORE-9).
 */
const coordinators = new Map<string, VaultWriteCoordinator>()

function rootKey(root: string) {
  return trimTrailingSlashes(root)
}

export function registerVaultWriteCoordinator(root: string, coordinator: VaultWriteCoordinator) {
  coordinators.set(rootKey(root), coordinator)
}

export function vaultWriteCoordinatorFor(root: string): VaultWriteCoordinator {
  const key = rootKey(root)
  const existing = coordinators.get(key)
  if (existing) return existing
  const created = createVaultWriteCoordinator()
  coordinators.set(key, created)
  return created
}
