import type { MouseEvent } from 'react'
import type { OpenPanelMenuState, WorkspaceOpenMode } from './types'
import { getDeviceClass } from './deviceClass'
import { sidebarPlacementMenuOptions } from './sidebarRegistry'

interface Deps {
  workspaceReady: boolean
  openPanelMenuTimerRef: { current: number | null }
  openPanelMenuPointerRef: { current: { itemId: string; startX: number; startY: number } | null }
  setObjectContextMenu: (next: null) => void
  setWorkspaceTabContextMenu: (next: null) => void
  setOpenPanelMenu: (next: OpenPanelMenuState) => void
}

/**
 * Wave 11: pulls open-panel menu helpers out of AppShell.
 */
export function makeOpenPanelMenuHandlers(deps: Deps) {
  const {
    workspaceReady,
    openPanelMenuTimerRef, openPanelMenuPointerRef,
    setObjectContextMenu, setWorkspaceTabContextMenu,
    setOpenPanelMenu,
  } = deps

  function clearOpenPanelMenuTimer() {
    if (openPanelMenuTimerRef.current !== null) {
      window.clearTimeout(openPanelMenuTimerRef.current)
      openPanelMenuTimerRef.current = null
    }
    openPanelMenuPointerRef.current = null
  }

  function openSidebarTabMenu(
    event: MouseEvent<HTMLElement>,
    label: string,
    onOpen: (mode: WorkspaceOpenMode) => void,
  ) {
    if (!workspaceReady) return
    event.preventDefault(); event.stopPropagation()
    clearOpenPanelMenuTimer()
    setObjectContextMenu(null); setWorkspaceTabContextMenu(null)
    setOpenPanelMenu({
      x: event.clientX, y: event.clientY, label, onOpen, options: sidebarPlacementMenuOptions(getDeviceClass()),
    })
  }

  return {
    clearOpenPanelMenuTimer, openSidebarTabMenu,
  }
}
