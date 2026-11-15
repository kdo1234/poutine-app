import type { WorkspacePanel } from './types'
import { isObjectWorkspacePanel } from '../platform/objectPanelIdentity'

export function isTabsOverviewPanel(panel: WorkspacePanel) {
  return panel.type === 'utility' && panel.utility === 'tabs'
}

export function panelOwnsPhoneActionBar(panel: WorkspacePanel) {
  return isObjectWorkspacePanel(panel) || panel.type === 'object-history' || panel.type === 'chat' || panel.type === 'date'
}
