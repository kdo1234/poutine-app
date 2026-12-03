import type { MouseEvent } from 'react'
import type { ActionRegistry } from './actions/actionRegistry'
import { runPanelAction } from './panelLifecycle'
import { shellCallbacks } from './actions/shellActions'
import { getDeviceClass, isMobileDeviceClass } from './deviceClass'
import { sidebarListMenuOptions } from './sidebarRegistry'
import type { SidebarWorkspaceSectionMeta } from './sidebarRegistry'
import type { OpenPanelMenuState, WorkspaceOpenMode, WorkspacePanel, WorkspaceSection } from './types'

export interface OpenSidebarListTabMenuDeps {
  workspaceReady: boolean
  clearOpenPanelMenuTimer: () => void
  setObjectContextMenu: (next: null) => void
  setWorkspaceTabContextMenu: (next: null) => void
  workspaceSectionMeta: Record<WorkspaceSection, SidebarWorkspaceSectionMeta>
  workspacePanels: WorkspacePanel[]
  setOpenPanelMenu: (next: OpenPanelMenuState) => void
  setActiveWorkspaceSection: (section: WorkspaceSection) => void
  navActions: ActionRegistry
  /** Sources only: pick a file and save it as a source. */
  importSourceFile?: () => void
  /** Sources only: From Camera… (and Scan Document… on a touch device) saves the captured pages as one source. */
  captureSourceFromCamera?: (mode: 'photo' | 'document') => void
}

export function openSidebarListTabMenu(
  event: MouseEvent<HTMLElement>,
  section: WorkspaceSection,
  deps: OpenSidebarListTabMenuDeps,
): void {
  const {
    workspaceReady, clearOpenPanelMenuTimer, setObjectContextMenu,
    setWorkspaceTabContextMenu, workspaceSectionMeta, workspacePanels, setOpenPanelMenu,
    setActiveWorkspaceSection,
    navActions,
    importSourceFile,
    captureSourceFromCamera,
  } = deps
  if (!workspaceReady) return
  event.preventDefault()
  event.stopPropagation()
  clearOpenPanelMenuTimer()
  setObjectContextMenu(null)
  setWorkspaceTabContextMenu(null)
  const meta = workspaceSectionMeta[section]
  const { openListPanel, options } = sidebarListMenuOptions(section, workspacePanels, getDeviceClass())
  const { openWorkspaceSection, openWorkspaceSectionInstance } = shellCallbacks(navActions)
  const openNewInstance = (mode: WorkspaceOpenMode) => openWorkspaceSectionInstance(section, mode)
  const menuOptions = options.map((option) => option.action === 'focus-open-tab'
      ? {
        label: option.label,
        disabled: option.disabled,
        action: () => {
          if (!openListPanel) return
          setActiveWorkspaceSection(section)
          runPanelAction(navActions, 'panel.focus', openListPanel.id)
        },
      }
      : { label: option.label, mode: option.mode, disabled: option.disabled })
  if (section === 'sources' && importSourceFile) menuOptions.push({ label: 'Import file…', disabled: false, action: () => importSourceFile() })
  if (section === 'sources' && captureSourceFromCamera) {
    menuOptions.push({ label: 'From Camera…', disabled: false, action: () => captureSourceFromCamera('photo') })
    if (isMobileDeviceClass(getDeviceClass())) menuOptions.push({ label: 'Scan Document…', disabled: false, action: () => captureSourceFromCamera('document') })
  }
  setOpenPanelMenu({
    x: event.clientX,
    y: event.clientY,
    label: meta.title,
    onOpen: openListPanel ? openNewInstance : (mode) => openWorkspaceSection(section, mode),
    options: menuOptions,
  })
}
