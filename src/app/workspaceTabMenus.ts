import type { MouseEvent } from 'react'
import type { OpenPanelMenuState, WorkspacePanel } from './types'

type CloseTabsMenuOption = NonNullable<NonNullable<OpenPanelMenuState>['options']>[number]

/** The tab group holding the last opened tab: its right group, or the left group's tabs. */
export function lastOpenedGroupIds(panels: readonly WorkspacePanel[], rightGroups: readonly string[][]): string[] {
  const lastPanelId = panels.at(-1)?.id
  if (!lastPanelId) return []
  const rightGroup = rightGroups.find((group) => group.includes(lastPanelId))
  if (rightGroup) return [...rightGroup]
  const rightIds = new Set(rightGroups.flat())
  return panels.filter((panel) => !rightIds.has(panel.id)).map((panel) => panel.id)
}

/** The sidebar close-tabs menu: close all, all but the last opened tab, all but its group. */
export function closeTabsMenuOptions(
  panels: readonly WorkspacePanel[],
  rightGroups: readonly string[][],
  closeWorkspacePanelsByIds: (ids: string[]) => void,
): CloseTabsMenuOption[] {
  const lastTabId = panels.at(-1)?.id
  const lastGroupSet = new Set(lastOpenedGroupIds(panels, rightGroups))
  return [
    {
      label: 'Close All Tabs',
      action: () => closeWorkspacePanelsByIds(panels.map((panel) => panel.id)),
      disabled: panels.length === 0,
    },
    {
      label: 'Close All But Last Opened Tab',
      action: () => closeWorkspacePanelsByIds(panels.filter((panel) => panel.id !== lastTabId).map((panel) => panel.id)),
      disabled: panels.length <= 1 || !lastTabId,
    },
    {
      label: 'Close All But Last Opened Group',
      action: () => closeWorkspacePanelsByIds(panels.filter((panel) => !lastGroupSet.has(panel.id)).map((panel) => panel.id)),
      disabled: panels.length <= lastGroupSet.size || lastGroupSet.size === 0,
    },
  ]
}

export interface OpenCloseTabsMenuDeps {
  workspacePanelsRef: { current: WorkspacePanel[] }
  rightWorkspaceTabGroupsRef: { current: string[][] }
  closeWorkspacePanelsByIds: (ids: string[]) => void
  setObjectContextMenu: (menu: null) => void
  setWorkspaceTabContextMenu: (menu: null) => void
  setOpenPanelMenu: (menu: OpenPanelMenuState) => void
}

/** Opens the close-tabs menu under its sidebar button, for the tabs open right now. */
export function makeOpenCloseTabsMenu(deps: OpenCloseTabsMenuDeps) {
  return function openCloseTabsMenu(event: MouseEvent<HTMLElement>) {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    deps.setObjectContextMenu(null)
    deps.setWorkspaceTabContextMenu(null)
    deps.setOpenPanelMenu({
      x: rect.left,
      y: rect.bottom,
      label: 'tabs',
      onOpen: () => undefined,
      options: closeTabsMenuOptions(deps.workspacePanelsRef.current, deps.rightWorkspaceTabGroupsRef.current, deps.closeWorkspacePanelsByIds),
    })
  }
}
