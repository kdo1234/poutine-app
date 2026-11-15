import { useEffect, useState, useSyncExternalStore } from 'react'
import { currentUserChangeCount, subscribeCurrentUserChanges } from '../services/currentUserChanges'
import { currentUserForVaultAt } from '../services/vaultIdentityService'
import { loadVaultSettings } from '../services/vaultSettings'
import { logRuntimeError } from '../services/logger'

/**
 * The device-local "current user" person id for the vault at `vaultPath` ('' until known / unset).
 * Loaded again whenever a current user is saved (`saveCurrentUserForVault`: Settings, a people
 * merge), so Vault Members and the pairing binding never keep showing the user from before.
 */
export function useVaultCurrentUserId(vaultPath: string): string {
  const [loaded, setLoaded] = useState({ vaultPath: '', personId: '' })
  const changes = useSyncExternalStore(subscribeCurrentUserChanges, currentUserChangeCount)
  useEffect(() => {
    if (!vaultPath) return
    let cancelled = false
    void (async () => {
      const settings = await loadVaultSettings(vaultPath).catch((error: unknown) => { logRuntimeError('vault.current_user_settings_failed', error); return ({}) })
      const personId = await currentUserForVaultAt(settings as { vaultId?: string }, vaultPath).catch((error: unknown) => { logRuntimeError('vault.current_user_read_failed', error); return '' })
      if (!cancelled) setLoaded({ vaultPath, personId })
    })()
    return () => { cancelled = true }
  }, [vaultPath, changes])
  return loaded.vaultPath === vaultPath ? loaded.personId : ''
}
