import { useMemo, useState, type ReactNode } from 'react'
import { defaultVaultSettings, type VaultSettings } from '../../services/vaultSettings'
import { noVaultSelectedLabel } from '../../domain/vaultSelection'
import { resolveAppErrors, setVaultConfigFileErrors, showAppError } from '../appNoticeStore'
import { useSession } from './SessionContextHooks'
import { VaultSettingsInnerProvider } from './VaultSettingsContextHooks'
import type { VaultSettingsApi } from './VaultSettingsContextTypes'

export interface VaultSettingsProviderProps {
  children: ReactNode
}

export function VaultSettingsProvider({ children }: VaultSettingsProviderProps) {
  const { vaultRegistry, vaultId } = useSession()
  const [vaultSettings, setVaultSettings] = useState<VaultSettings>(defaultVaultSettings)
  const [workspaceReady, setWorkspaceReady] = useState(false)
  const currentVaultRecord = vaultId ? vaultRegistry[vaultId] : undefined
  const vaultPath = currentVaultRecord?.path ?? noVaultSelectedLabel
  const value = useMemo<VaultSettingsApi>(() => ({
    vaultPath,
    vaultSettings,
    setVaultSettings,
    workspaceReady,
    setWorkspaceReady,
    showAppError,
    resolveAppErrors,
    setVaultConfigFileErrors,
  }), [
    vaultPath,
    vaultSettings,
    workspaceReady,
  ])
  return <VaultSettingsInnerProvider value={value}>{children}</VaultSettingsInnerProvider>
}
