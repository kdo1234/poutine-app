import type { MouseEvent } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { getDeviceClass, setDeviceClass } from './deviceClass'
import { openSidebarListTabMenu, type OpenSidebarListTabMenuDeps } from './openSidebarListTabMenu'
import { panelActionSpies } from './panelActions.testkit'
import type { OpenPanelMenuState, WorkspacePanel } from './types'

describe('openSidebarListTabMenu', () => {
  it('focuses the open list tab by running panel.focus with that panel as target (APP-6)', async () => {
    const { navActions, focus } = panelActionSpies()
    const setOpenPanelMenu = vi.fn<(next: OpenPanelMenuState) => void>()
    const setActiveWorkspaceSection = vi.fn()
    const panel: WorkspacePanel = { id: 'tasks:list', vaultId: 'vault_test', type: 'list', section: 'tasks' }
    openSidebarListTabMenu({ clientX: 1, clientY: 2, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent<HTMLElement>, 'tasks', {
      workspaceReady: true, clearOpenPanelMenuTimer: vi.fn(), setObjectContextMenu: vi.fn(), setWorkspaceTabContextMenu: vi.fn(),
      workspaceSectionMeta: { tasks: { title: 'Tasks' } } as unknown as OpenSidebarListTabMenuDeps['workspaceSectionMeta'],
      workspacePanels: [panel], setOpenPanelMenu,
      setActiveWorkspaceSection, navActions,
    })
    const focusRow = setOpenPanelMenu.mock.calls[0]?.[0]?.options?.find((option) => 'action' in option && option.action)
    expect(focusRow).toBeTruthy()
    if (focusRow && 'action' in focusRow) focusRow.action?.()
    await vi.waitFor(() => expect(focus).toHaveBeenCalledWith('tasks:list'))
    expect(setActiveWorkspaceSection).toHaveBeenCalledWith('tasks')
  })

  it('opens a new instance of an open list by running nav.open-list-instance, and a closed list by nav.open-list', async () => {
    const { navActions } = panelActionSpies()
    const ran = vi.fn()
    for (const id of ['nav.open-list', 'nav.open-list-instance'] as const) navActions.register(id, (_target, args) => { ran(id, args) })
    const open = (workspacePanels: WorkspacePanel[]) => {
      const setOpenPanelMenu = vi.fn<(next: OpenPanelMenuState) => void>()
      openSidebarListTabMenu({ clientX: 1, clientY: 2, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent<HTMLElement>, 'tasks', {
        workspaceReady: true, clearOpenPanelMenuTimer: vi.fn(), setObjectContextMenu: vi.fn(), setWorkspaceTabContextMenu: vi.fn(),
        workspaceSectionMeta: { tasks: { title: 'Tasks' } } as unknown as OpenSidebarListTabMenuDeps['workspaceSectionMeta'],
        workspacePanels, setOpenPanelMenu, setActiveWorkspaceSection: vi.fn(), navActions,
      })
      return setOpenPanelMenu.mock.calls[0]?.[0]
    }
    open([{ id: 'tasks:list', vaultId: 'vault_test', type: 'list', section: 'tasks' }])?.onOpen('new-group')
    open([])?.onOpen('new-group')
    await vi.waitFor(() => expect(ran).toHaveBeenCalledTimes(2))
    expect(ran.mock.calls.map(([id, args]) => [id, args.section])).toEqual([['nav.open-list-instance', 'tasks'], ['nav.open-list', 'tasks']])
  })

  it('the Sources menu offers From Camera… (and Scan Document… on a touch device) and runs the capture', () => {
    const captureSourceFromCamera = vi.fn()
    const setOpenPanelMenu = vi.fn<(next: OpenPanelMenuState) => void>()
    const { navActions } = panelActionSpies()
    openSidebarListTabMenu({ clientX: 1, clientY: 2, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent<HTMLElement>, 'sources', {
      workspaceReady: true, clearOpenPanelMenuTimer: vi.fn(), setObjectContextMenu: vi.fn(), setWorkspaceTabContextMenu: vi.fn(),
      workspaceSectionMeta: { sources: { title: 'Sources' } } as unknown as OpenSidebarListTabMenuDeps['workspaceSectionMeta'],
      workspacePanels: [], setOpenPanelMenu, setActiveWorkspaceSection: vi.fn(), navActions, captureSourceFromCamera,
    })
    const options = setOpenPanelMenu.mock.calls[0]?.[0]?.options ?? []
    const camera = options.find((option) => option.label === 'From Camera…')
    expect(camera).toBeTruthy()
    if (camera && 'action' in camera) camera.action?.()
    expect(captureSourceFromCamera).toHaveBeenCalledWith('photo')
  })

  it('does not offer Scan Document… on Windows, which has a pointer and no touch camera flow', () => {
    const previous = getDeviceClass()
    const labelsFor = (device: 'windows' | 'ipad') => {
      setDeviceClass(device)
      const setOpenPanelMenu = vi.fn<(next: OpenPanelMenuState) => void>()
      const { navActions } = panelActionSpies()
      openSidebarListTabMenu({ clientX: 1, clientY: 2, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent<HTMLElement>, 'sources', {
        workspaceReady: true, clearOpenPanelMenuTimer: vi.fn(), setObjectContextMenu: vi.fn(), setWorkspaceTabContextMenu: vi.fn(),
        workspaceSectionMeta: { sources: { title: 'Sources' } } as unknown as OpenSidebarListTabMenuDeps['workspaceSectionMeta'],
        workspacePanels: [], setOpenPanelMenu, setActiveWorkspaceSection: vi.fn(), navActions, captureSourceFromCamera: vi.fn(),
      })
      return (setOpenPanelMenu.mock.calls[0]?.[0]?.options ?? []).map((option) => option.label)
    }
    try {
      expect(labelsFor('windows')).not.toContain('Scan Document…')
      expect(labelsFor('ipad')).toContain('Scan Document…')
    } finally {
      setDeviceClass(previous)
    }
  })
})
