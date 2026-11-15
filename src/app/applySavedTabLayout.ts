import type { Dispatch, SetStateAction } from 'react'
import { defaultLeftTabIdForLayout, defaultRightTabGroupsForLayout, normalizeWorkspaceGroupShares, tabGroupCountForLayout } from './appState'
import { initialWorkspacePanels } from './runtimeConfig'
import type { PersistedTabLayout, WorkspacePanel, WorkspaceSection } from './types'

export interface ApplySavedTabLayoutContext {
  workspaceSplitPercent: number
  /** The tabs open now (the opener keeps it current): a restore keeps every one of them (SJ2). */
  workspacePanelsRef: { readonly current: readonly WorkspacePanel[] }
  setRestoredChatPanelIds: Dispatch<SetStateAction<Set<string>>>
  setWorkspacePanels: Dispatch<SetStateAction<WorkspacePanel[]>>
  setRightWorkspaceTabGroups: Dispatch<SetStateAction<string[][]>>
  setActiveWorkspaceTabId: Dispatch<SetStateAction<string>>
  setActiveRightWorkspaceTabIds: Dispatch<SetStateAction<string[]>>
  setWorkspaceGroupShares: Dispatch<SetStateAction<number[]>>
  setActiveWorkspaceSection: Dispatch<SetStateAction<WorkspaceSection>>
  hydrateTaskEvalPanel: (panel: WorkspacePanel | undefined) => unknown
}

/**
 * Opens a saved tab layout in the window, next to the tabs already open (SJ2): a tab opened before
 * the layout arrived stays, in the left group (or the first group when none was saved) behind the
 * restored active tab. `onRestored` gets the ids of the tabs the restore opened (the ones not
 * open already), which its Undo closes again. They are read from the state's own list, not from the
 * ref (which lags a tab opened a moment ago), and delivered after the update, not from inside it.
 */
/** The tabs a window starts with before any is opened (the test build's one chat): not the user's, so a restore replaces them. */
const bootPlaceholderIds = new Set(initialWorkspacePanels.map((panel) => panel.id))

export function applySavedTabLayoutWith(
  ctx: ApplySavedTabLayoutContext,
  layout: PersistedTabLayout,
  splitPercent: number = ctx.workspaceSplitPercent,
  onRestored: (panelIds: readonly string[]) => void = () => undefined,
): void {
  ctx.setRestoredChatPanelIds(new Set(layout.workspacePanels.filter((panel) => panel.type === 'chat').map((panel) => panel.id)))
  const savedIds = new Set(layout.workspacePanels.map((panel) => panel.id))
  const replaced = (panel: WorkspacePanel) => savedIds.has(panel.id) || bootPlaceholderIds.has(panel.id)
  const keptOpen = ctx.workspacePanelsRef.current.filter((panel) => !replaced(panel))
  const workspacePanels = [...layout.workspacePanels, ...keptOpen]
  const savedRightGroups = defaultRightTabGroupsForLayout(layout)
  // With no left group saved, the tabs kept open join the first group, so the saved widths still fit.
  const savedLeftGroup = tabGroupCountForLayout({ rightWorkspaceTabGroups: savedRightGroups, workspacePanels: layout.workspacePanels }) > savedRightGroups.length
  const [firstRightGroup] = savedRightGroups
  const rightGroups = keptOpen.length > 0 && !savedLeftGroup && firstRightGroup
    ? [[...firstRightGroup, ...keptOpen.map((panel) => panel.id)], ...savedRightGroups.slice(1)]
    : savedRightGroups
  const leftActiveId = defaultLeftTabIdForLayout({ workspacePanels }, rightGroups, layout.activeWorkspaceTabId)
  const rightActiveIds = rightGroups.map((group, index) => {
    const preferred = layout.activeRightWorkspaceTabIds[index]
    if (preferred && group.includes(preferred)) return preferred
    if (group.includes(layout.activeWorkspaceTabId)) return layout.activeWorkspaceTabId
    return group.at(-1) ?? ''
  })
  const groupCount = tabGroupCountForLayout({ rightWorkspaceTabGroups: rightGroups, workspacePanels })
  let told = false
  ctx.setWorkspacePanels((current) => {
    if (!told) {
      told = true
      // A tab the ref already lists but the state does not yet is open too: Undo must not close it.
      const open = new Set([...current, ...ctx.workspacePanelsRef.current].map((panel) => panel.id))
      const opened = layout.workspacePanels.filter((panel) => !open.has(panel.id)).map((panel) => panel.id)
      queueMicrotask(() => onRestored(opened))
    }
    return [...layout.workspacePanels, ...current.filter((panel) => !replaced(panel))]
  })
  ctx.setRightWorkspaceTabGroups(rightGroups)
  ctx.setActiveWorkspaceTabId(leftActiveId)
  ctx.setActiveRightWorkspaceTabIds(rightActiveIds)
  ctx.setWorkspaceGroupShares(normalizeWorkspaceGroupShares(layout.workspaceGroupShares ?? [], groupCount, splitPercent))
  const activePanel = layout.workspacePanels.find((panel) => panel.id === layout.activeWorkspaceTabId)
  if (activePanel?.type === 'list') {
    ctx.setActiveWorkspaceSection(activePanel.section)
  }
  void ctx.hydrateTaskEvalPanel(activePanel)
  rightActiveIds.forEach((id) => {
    void ctx.hydrateTaskEvalPanel(layout.workspacePanels.find((panel) => panel.id === id))
  })
}
