import { type ReactNode } from 'react'
import type { WorkspacePanel } from '../../app/types'

export interface ListPanelDeps {
  /**
   * Pre-rendered, shell-wrapped body for the list panel (calendar / search /
   * section). AppShellInner builds these inline so that the list-state
   * closures (filteredTasks, dock builders, etc.) keep their existing scope.
   * The returned node is the full <ObjectDetailPanel> wrapper, not an inner
   * body — calling code uses `renderPanelShell` itself.
   */
  renderListBody: (panel: Extract<WorkspacePanel, { type: 'list' }>) => ReactNode
}

export function ListPanel({ panel, deps }: { panel: Extract<WorkspacePanel, { type: 'list' }>; deps: ListPanelDeps }): ReactNode {
  return deps.renderListBody(panel)
}
