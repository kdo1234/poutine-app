import { useCallback, type MutableRefObject } from 'react'
import { writeAppSettingsPatch } from '../services/appSettingsPatch'
import { rendererFlushSucceeded } from '../domain/vaultFlush'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { platformApi } from '../platform/platformApi'
import { errorMessage } from '../domain/errors'
import { defaultLayoutDensityForDeviceClass, defaultWorkspaceSplitPercent } from './appState'
import type { DeviceClass } from './deviceClass'
import type { LayoutDensity, PersistedTabLayout, WorkspacePanel } from './types'
import { unsavedFlushFailureReason, type FlushUnsavedDataOptions } from './vaultSwitchGuard'
import { resolveAppNotice } from './appNoticeStore'
import { tabRestoreNoticeKey } from '../domain/appNotices'

export interface ResetViewStateDeps {
  deviceClass: DeviceClass
  windowId: string
  vaultId: string
  workspacePanelsRef: MutableRefObject<WorkspacePanel[]>
  flushUnsavedData: (reason: string, options?: FlushUnsavedDataOptions) => Promise<unknown>
  clearWorkspacePanelAutosaveTimers: (ids: Iterable<string>) => void
  setRestoredChatPanelIds: (ids: Set<string>) => void
  setWorkspacePanels: (panels: WorkspacePanel[]) => void
  setActiveWorkspaceTabId: (id: string) => void
  setRightWorkspaceTabGroups: (groups: string[][]) => void
  setActiveRightWorkspaceTabIds: (ids: string[]) => void
  setWorkspaceGroupShares: (shares: number[]) => void
  setWorkspaceSplitPercent: (percent: number) => void
  setFocusedWorkspacePanelId: (id: string) => void
  setExpandedWorkspacePanelId: (id: string) => void
  setOpenPanelMenu: (menu: null) => void
  setPanelFindState: (state: Record<string, never>) => void
  setChatMessageScrollTargets: (targets: Record<string, never>) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  setPhoneMenuOpen: (open: boolean) => void
  setLayoutDensity: (density: LayoutDensity) => void
  setFontScalePercent: (percent: number) => void
  setSettingsSavedMessage: (message: string) => void
  discardWorkspacePanelDrafts: (panels: WorkspacePanel[]) => void
}

/** The Settings tab the reset is run from stays open, so its result shows where the user is (FR62). */
function settingsPanelOf(panels: readonly WorkspacePanel[]) {
  return panels.filter((panel) => panel.type === 'utility' && panel.utility === 'settings').slice(0, 1)
}

/**
 * Settings → Reset view state: asks first, naming what it closes (FR62); saves unsaved edits
 * and refuses, keeping every tab and draft, when they could not all be saved (CW2); then
 * closes every other tab, restores the device's default density, font scale, split and
 * sidebar, and persists that layout (main's resetViewState, or the app settings plus the
 * window tab layout). The result shows in the Settings tab, which stays open.
 */
export function useResetViewState(deps: ResetViewStateDeps) {
  const {
    deviceClass, windowId, vaultId, workspacePanelsRef, flushUnsavedData, clearWorkspacePanelAutosaveTimers,
    setRestoredChatPanelIds, setWorkspacePanels, setActiveWorkspaceTabId, setRightWorkspaceTabGroups,
    setActiveRightWorkspaceTabIds, setWorkspaceGroupShares, setWorkspaceSplitPercent, setFocusedWorkspacePanelId,
    setExpandedWorkspacePanelId, setOpenPanelMenu, setPanelFindState, setChatMessageScrollTargets, setSidebarCollapsed,
    setPhoneMenuOpen, setLayoutDensity, setFontScalePercent, setSettingsSavedMessage, discardWorkspacePanelDrafts,
  } = deps
  return useCallback(async () => {
    const nextDensity = defaultLayoutDensityForDeviceClass(deviceClass)
    const closing = workspacePanelsRef.current.length - settingsPanelOf(workspacePanelsRef.current).length
    const confirmed = await confirmDestructiveAction({
      title: 'Reset the view?',
      message: `This closes ${closing === 1 ? '1 open tab' : `${closing} open tabs`} (Settings stays open), clears tab groups and widths, restores the sidebar, and resets density and text size. Unsaved edits are saved first.`,
      confirmTitle: 'Reset View',
    })
    if (!confirmed) return
    // A vault switch's rule: a draft that can't be saved yet stops the reset before anything is discarded.
    const flush = await flushUnsavedData('reset-view-state', { refuseUnsavable: true }).catch((error: unknown) => error)
    if (!rendererFlushSucceeded(flush)) {
      setSettingsSavedMessage(`Couldn't save your unsaved changes, so the view wasn't reset. ${unsavedFlushFailureReason(flush)}`)
      return
    }
    const panels = workspacePanelsRef.current
    const kept = settingsPanelOf(panels)
    const closed = panels.filter((panel) => !kept.includes(panel))
    clearWorkspacePanelAutosaveTimers(closed.map((panel) => panel.id))
    discardWorkspacePanelDrafts(closed)
    resolveAppNotice(tabRestoreNoticeKey)
    setRestoredChatPanelIds(new Set())
    setWorkspacePanels(kept)
    setActiveWorkspaceTabId(kept[0]?.id ?? '')
    setRightWorkspaceTabGroups([])
    setActiveRightWorkspaceTabIds([])
    setWorkspaceGroupShares([])
    setWorkspaceSplitPercent(defaultWorkspaceSplitPercent)
    setFocusedWorkspacePanelId(kept[0]?.id ?? '')
    setExpandedWorkspacePanelId('')
    setOpenPanelMenu(null)
    setPanelFindState({})
    setChatMessageScrollTargets({})
    setSidebarCollapsed(false)
    setPhoneMenuOpen(false)
    setLayoutDensity(nextDensity)
    setFontScalePercent(0)
    // The saved layout is the one now shown: only the kept Settings tab, so it is restored on the next launch.
    const layout: PersistedTabLayout = {
      activeWorkspaceTabId: kept[0]?.id ?? '',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: kept,
      workspaceGroupShares: [],
    }
    const api = platformApi()
    try {
      if (api?.resetViewState) {
        await api.resetViewState({
          layoutDensity: nextDensity,
          fontScalePercent: 0,
          workspaceSplitPercent: defaultWorkspaceSplitPercent,
          layout,
        })
      } else {
        await writeAppSettingsPatch({
          layoutDensity: nextDensity,
          fontScalePercent: 0,
        }, api)
        if (windowId) await api?.saveWindowTabLayout?.({ sessionId: windowId, vaultId, layout })
      }
    } catch (error) {
      // The view is reset on screen; a save that failed says so instead of "View reset.".
      setSettingsSavedMessage(`The view was reset, but it couldn't be saved for the next launch. ${errorMessage(error)}`)
      return
    }
    setSettingsSavedMessage('View reset.')
  }, [
    clearWorkspacePanelAutosaveTimers, deviceClass, flushUnsavedData,
    setActiveRightWorkspaceTabIds, setActiveWorkspaceTabId, setChatMessageScrollTargets,
    setExpandedWorkspacePanelId, setFocusedWorkspacePanelId, setFontScalePercent,
    setLayoutDensity, setOpenPanelMenu, setPanelFindState,
    setPhoneMenuOpen, setRestoredChatPanelIds, setRightWorkspaceTabGroups,
    setSettingsSavedMessage, setSidebarCollapsed, setWorkspaceGroupShares, discardWorkspacePanelDrafts,
    setWorkspacePanels, setWorkspaceSplitPercent, vaultId, windowId, workspacePanelsRef,
  ])
}
