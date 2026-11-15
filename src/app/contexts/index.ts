// Barrel for the AppShell-only domain contexts. Consumers can pull provider +
// hook from one import instead of one-per-context.
export { ModelConfigProvider } from './ModelConfigContext'
export { useModelConfig } from './ModelConfigContextHooks'
export { SessionProvider } from './SessionContext'
export { useSession } from './SessionContextHooks'
export { ReferencesProvider } from './ReferencesContext'
export { useReferencesCore } from './ReferencesContextHooks'
export { VaultSettingsProvider } from './VaultSettingsContext'
export { useVaultSettings } from './VaultSettingsContextHooks'
export { VaultRecordsProvider } from './VaultRecordsContext'
export { useVaultRecordsCore } from './VaultRecordsHooks'

export { VaultDraftsProvider } from './VaultDraftsContext'
export { useVaultDraftsCore } from './VaultDraftsContextHooks'
export { WorkspaceProvider } from './WorkspaceContext'
export { useWorkspace } from './WorkspaceContextHooks'
