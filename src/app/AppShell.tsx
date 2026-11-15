/**
 * AppShell — thin provider wrapper. The full body lives in AppShellInner.tsx.
 *
 * VaultOpsHandle is re-exported here so existing imports (`./AppShell`) remain
 * stable for the useAppShellForwardRefs hook.
 */
import {
  ModelConfigProvider, SessionProvider, VaultSettingsProvider, WorkspaceProvider,
  VaultRecordsProvider, VaultDraftsProvider, ReferencesProvider,
} from './contexts'
import { useCallback } from 'react'
import { AppShellInner } from './AppShellInner'
import { WorkspaceErrorBoundary } from '../components/WorkspaceErrorBoundary'
import { useVaultSettings } from './contexts/VaultSettingsContextHooks'
import { deviceIndexVaultReady } from '../services/deviceIndexService'
import { noVaultSelectedLabel } from '../domain/vaultSelection'

/**
 * A throw while AppShellInner renders shows the workspace error state instead of a
 * blank app. Reload index waits until the device index owner holds the vault again (READ-6);
 * the shell then remounts and re-runs the vault boot.
 */
function AppShellBody() {
  const { vaultPath } = useVaultSettings()
  const reloadIndex = useCallback(async () => {
    if (vaultPath && vaultPath !== noVaultSelectedLabel) await deviceIndexVaultReady(vaultPath)
  }, [vaultPath])
  return (
    <WorkspaceErrorBoundary region="app-shell" onReloadIndex={reloadIndex}>
      <AppShellInner />
    </WorkspaceErrorBoundary>
  )
}

export function AppShell() {
  return (
    <ModelConfigProvider><SessionProvider><VaultSettingsProvider><WorkspaceProvider>
      <VaultRecordsProvider><VaultDraftsProvider><ReferencesProvider>
        <AppShellBody />
      </ReferencesProvider></VaultDraftsProvider></VaultRecordsProvider>
    </WorkspaceProvider></VaultSettingsProvider></SessionProvider></ModelConfigProvider>
  )
}
