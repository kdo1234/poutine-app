import { createExternalStore } from '../domain/externalStore'
/**
 * In-window notice that a device-local current user changed (`saveCurrentUserForVault`), so
 * readers that load it once per vault (`useVaultCurrentUserId`: Vault Members, the pairing
 * binding) load it again instead of showing the user from before the change.
 */
const changeCount = createExternalStore(0)

/** For useSyncExternalStore: the number of changes so far. */
export const currentUserChangeCount = changeCount.get
export const subscribeCurrentUserChanges = changeCount.subscribe

export function notifyCurrentUserChanged(): void {
  changeCount.update((count) => count + 1)
}
