import { type ReactNode } from 'react'
import { type MenuActionRegistry, MenuActionRegistryContext, CurrentPanelIdContext, CurrentPanelVaultIdContext } from './menuActionRegistryModel'

export function MenuActionRegistryProvider({ registry, children }: { registry: MenuActionRegistry; children: ReactNode }) {
  return <MenuActionRegistryContext.Provider value={registry}>{children}</MenuActionRegistryContext.Provider>
}

/** Names the workspace panel its children render in, so a panel-owned menu can look up its panel's handlers. */
export function CurrentPanelIdProvider({ panelId, vaultId, children }: { panelId: string; vaultId?: string; children: ReactNode }) {
  return (
    <CurrentPanelIdContext.Provider value={panelId}>
      <CurrentPanelVaultIdContext.Provider value={vaultId ?? null}>{children}</CurrentPanelVaultIdContext.Provider>
    </CurrentPanelIdContext.Provider>
  )
}
