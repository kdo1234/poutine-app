import type { ReactNode } from 'react'
import { ObjectDetailPanel, type PanelBodyRole } from '../components/ObjectDetailPanel'
import type { WorkspacePanel } from './types'
import { focusPanelOnPointerDown } from './panelFocusEvents'

export type RenderPanelShellOptions = {
  bodyRole?: PanelBodyRole
  bodyClassName?: string
}

/** The panel shell renderer every panel receives in its deps. */
export type RenderPanelShell = (
  panel: WorkspacePanel,
  title: string,
  icon: ReactNode,
  children: ReactNode,
  kindLabel?: ReactNode,
  rawAction?: ReactNode,
  headerActions?: ReactNode,
  headerMeta?: ReactNode,
  showExpandAction?: boolean,
  options?: RenderPanelShellOptions,
) => ReactNode

export interface RenderPanelShellDeps {
  renderPanelFindBar: (panelId: string) => ReactNode
  renderPanelExpandAction: (panel: Pick<WorkspacePanel, 'id'>) => ReactNode
  setFocusedWorkspacePanelId: (id: string) => void
}

export function makeRenderPanelShell(deps: RenderPanelShellDeps) {
  return function renderPanelShell(
    panel: WorkspacePanel,
    title: string,
    _icon: ReactNode,
    children: ReactNode,
    kindLabel?: ReactNode,
    rawAction?: ReactNode,
    headerActions?: ReactNode,
    headerMeta?: ReactNode,
    showExpandAction = true,
    options: RenderPanelShellOptions = {},
  ) {
    const findBar = deps.renderPanelFindBar(panel.id)
    const expandAction = showExpandAction ? deps.renderPanelExpandAction(panel) : null
    return (
      <ObjectDetailPanel
        key={panel.id}
        title={title}
        kindLabel={kindLabel}
        findBar={findBar}
        metadata={headerMeta}
        actions={headerActions}
        rawAction={rawAction}
        expandAction={expandAction}
        bodyRole={options.bodyRole}
        bodyClassName={options.bodyClassName}
        onFocusCapture={() => deps.setFocusedWorkspacePanelId(panel.id)}
        onPointerDown={(event) => focusPanelOnPointerDown(event, () => deps.setFocusedWorkspacePanelId(panel.id))}
      >
        {children}
      </ObjectDetailPanel>
    )
  }
}
