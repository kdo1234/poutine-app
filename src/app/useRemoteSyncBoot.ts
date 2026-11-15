import { useEffect } from 'react'
import { loadRemoteSyncConfig, remoteSyncAvailable } from '../services/remoteSyncConfig'
import { vaultSettingsKeyFor } from '../services/vaultSettings'
import { applyRemoteSyncConfigToHelper } from './remoteSyncAdapter'

/**
 * Boot-time remote sync configuration (desktop only). The helper keeps the
 * remote config in memory, so each app launch re-applies the device-local
 * config (URL from app settings; the stored token is filled in by main) for the open
 * vault. Without this, remote sync would stay dormant until the user opened
 * the Sync panel. Always mounted from the app shell; no-op when no remote is
 * configured or the platform lacks the helper bridge. A vault with no remote config sends an
 * explicit disable.
 */
export function useRemoteSyncBoot(options: { enabled: boolean; vaultPath: string; vaultId?: string }) {
  const { enabled, vaultPath, vaultId } = options
  useEffect(() => {
    if (!enabled || !vaultPath || !remoteSyncAvailable()) return
    let cancelled = false
    void (async () => {
      const vaultKey = vaultSettingsKeyFor({ vaultId }, vaultPath)
      const config = await loadRemoteSyncConfig(vaultKey)
      if (cancelled) return
      if (!config) {
        // Explicitly disable: never leave a previous vault's remote (URL +
        // token) running in the helper for this vault.
        void applyRemoteSyncConfigToHelper(null, null)
        return
      }
      void applyRemoteSyncConfigToHelper(config, { vaultKey })
    })()
    return () => { cancelled = true }
  }, [enabled, vaultPath, vaultId])
}
