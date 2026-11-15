import { useMemo } from 'react'
import { createMenuActionRegistry, useRegisterMenuActions, type MenuActionRegistry } from '../menu/menuActionRegistryModel'
import { panelMenuActionProviders, type PanelMenuActionDeps } from './actions/panelActions'

export function usePanelMenuActions(deps: PanelMenuActionDeps): MenuActionRegistry {
  const registry = useMemo(() => createMenuActionRegistry(), [])
  useRegisterMenuActions(registry, panelMenuActionProviders(deps))
  return registry
}
