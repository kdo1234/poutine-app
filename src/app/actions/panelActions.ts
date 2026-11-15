import type { MenuActionBinding } from '../../menu/menuActionRegistryModel'
import { rawPanelActionForPanel, type RawPanelActionDeps } from '../rawObjectTarget'
import { panelHasTitleField, renamePanel } from '../renameFlow'
import { taskDoneMenuAction, type TaskTabContextActionDeps } from '../taskTabContextActions'
import type { WorkspacePanel } from '../types'
import { runPanelAction } from '../panelLifecycle'
import type { ActionRegistry } from './actionRegistry'

export type PanelMenuActionDeps = TaskTabContextActionDeps & {
  workspacePanels: readonly WorkspacePanel[]
  rawTargetDeps: RawPanelActionDeps
  expandedWorkspacePanelId: string
  /** The registry the panel lifecycle owner registered `panel.*` on. */
  actions: ActionRegistry
}

/**
 * The panel menu actions the workspace features register (C14b): expand, rename, Done, raw and
 * close, looked up by registry id from the tab menu and the panel "..." menu instead of being
 * threaded through the app shell as props. The app shell creates the registry once and provides it.
 */
export function panelMenuActionProviders(deps: PanelMenuActionDeps): Record<string, (target: { id: string }) => MenuActionBinding | null> {
  const panelFor = (id: string) => deps.workspacePanels.find((panel) => panel.id === id)
  return {
    expand: ({ id }) => ({
      active: deps.expandedWorkspacePanelId === id,
      run: () => {
        runPanelAction(deps.actions, 'panel.expand', id)
      },
    }),
    rename: ({ id }) => {
      const panel = panelFor(id)
      return panel && panelHasTitleField(panel) ? { run: () => renamePanel(id, (panelId) => runPanelAction(deps.actions, 'panel.focus', panelId)) } : null
    },
    done: ({ id }) => taskDoneMenuAction(panelFor(id), deps, deps.actions),
    raw: ({ id }) => {
      const panel = panelFor(id)
      const action = panel ? rawPanelActionForPanel(panel, deps.rawTargetDeps) : null
      return action ? { run: action.onClick } : null
    },
    close: ({ id }) => ({ run: () => runPanelAction(deps.actions, 'panel.close', id) }),
  }
}
