import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createMountedVaultSession, mergePrimaryRuntime, type MountedVaultSessionDeps } from './mountedVaultSession'
import { platformMountedVaultSyncRegistry } from './mountedVaultSyncRegistry'
import { knownVaultOriginalFolder } from './knownVaultOriginalFolder'
import type { MountedVaultRuntime, MountedVaultRuntimesApi } from './mountedVaultRuntime'

/**
 * The window's mounted-vault session (one per AppShell): the React-booted primary
 * runtime is published into it, and the returned value — primary first, then every
 * other mounted vault — feeds MountedVaultRuntimesInnerProvider. The primary is
 * merged synchronously so a one-vault session renders the same instances it booted.
 */
export function useMountedVaultRuntimesStore(
  primary: MountedVaultRuntime | null,
  deps?: MountedVaultSessionDeps,
): MountedVaultRuntimesApi {
  const [session] = useState(() => createMountedVaultSession(deps ?? { syncRegistry: platformMountedVaultSyncRegistry(), originalFolderFor: (vaultId, path) => knownVaultOriginalFolder(vaultId, path) }))
  useEffect(() => {
    session.publishPrimary(primary)
  }, [session, primary])
  useEffect(() => () => {
    void session.dispose()
  }, [session])
  const stored = useSyncExternalStore(session.subscribe, session.getSnapshot)
  return useMemo(() => ({ ...mergePrimaryRuntime(stored, primary), session }), [stored, primary, session])
}
