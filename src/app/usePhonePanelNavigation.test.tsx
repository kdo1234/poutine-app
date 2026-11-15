import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { touchEvent } from '../test/touchEvents'
import { usePhonePanelNavigation } from './usePhonePanelNavigation'
import { objectListSectionConfigs } from '../domain/objectListConfig'
import { objectPanelIdKey } from '../platform/objectPanelIdentity'
import type { WorkspacePanel, WorkspaceSection } from './types'
import { panelActionSpies } from './panelActions.testkit'

function renderPhoneNavigation(overrides: Partial<Parameters<typeof usePhonePanelNavigation>[0]> = {}) {
  const workspacePanels: WorkspacePanel[] = [
    { id: 'tasks:list', vaultId: 'vault_test', type: 'list', section: 'tasks' },
    { id: 'chat:1', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260606_120000_0a0a' },
    { id: 'note:1', vaultId: 'vault_test', type: 'note', noteId: 'note_260606_120000' },
  ]
  const workspacePanelsRef = { current: workspacePanels }
  const props: Parameters<typeof usePhonePanelNavigation>[0] = {
    deviceClass: 'iphone',
    workspacePanels,
    workspacePanelsRef,
    focusedWorkspacePanelId: '',
    activeRightWorkspaceTabIds: [],
    activeWorkspaceTabId: 'tasks:list',
    workspacePanelTitle: (panel) => panel.id,
    workspacePanelNativeIcon: (panel) => panel.type,
    navActions: panelActionSpies().navActions,
    setActiveWorkspaceTabId: vi.fn(),
    setPhoneMenuOpen: vi.fn(),
    setActiveWorkspaceSection: vi.fn(),
    ...overrides,
  }
  return renderHook((props: Parameters<typeof usePhonePanelNavigation>[0]) => usePhonePanelNavigation(props), {
    initialProps: props,
  })
}

function swipeBackFromEdge() {
  act(() => {
    window.dispatchEvent(touchEvent('touchstart', { clientX: 8, clientY: 400 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 90, clientY: 400 }))
    window.dispatchEvent(touchEvent('touchend', { clientX: 90, clientY: 400 }))
  })
}

describe('usePhonePanelNavigation', () => {
  it('derives the active phone panel, section, and native title refresh key', () => {
    const { result } = renderPhoneNavigation({ activeWorkspaceTabId: 'chat:1' })

    expect(result.current.isPhone).toBe(true)
    expect(result.current.activePhonePanelId).toBe('chat:1')
    expect(result.current.activePhoneSection).toBe('chats')
    expect(result.current.phoneNativeTitleRefreshKey).toBe('chat:1\u0000chat')
  })

  it('keeps phone panel ids in visible order when focus changes', () => {
    const { result, rerender } = renderPhoneNavigation()
    const baseProps = {
      deviceClass: 'iphone' as const,
      workspacePanels: [
        { id: 'tasks:list', vaultId: 'vault_test', type: 'list' as const, section: 'tasks' as const },
        { id: 'chat:1', vaultId: 'vault_test', type: 'chat' as const, chatId: 'chat_260606_120000_0a0a' },
        { id: 'note:1', vaultId: 'vault_test', type: 'note' as const, noteId: 'note_260606_120000' },
      ],
      workspacePanelsRef: { current: [
        { id: 'tasks:list', vaultId: 'vault_test', type: 'list' as const, section: 'tasks' as const },
        { id: 'chat:1', vaultId: 'vault_test', type: 'chat' as const, chatId: 'chat_260606_120000_0a0a' },
        { id: 'note:1', vaultId: 'vault_test', type: 'note' as const, noteId: 'note_260606_120000' },
      ] },
      focusedWorkspacePanelId: '',
      activeRightWorkspaceTabIds: [],
      workspacePanelTitle: (panel: WorkspacePanel) => panel.id,
      workspacePanelNativeIcon: (panel: WorkspacePanel) => panel.type,
      navActions: panelActionSpies().navActions,
      setActiveWorkspaceTabId: vi.fn(),
      setPhoneMenuOpen: vi.fn(),
      setActiveWorkspaceSection: vi.fn(),
    }

    rerender({
      ...baseProps,
      activeWorkspaceTabId: 'chat:1',
    })
    rerender({
      ...baseProps,
      activeWorkspaceTabId: 'note:1',
    })

    expect(result.current.phoneTabOrderIds).toEqual(['tasks:list', 'chat:1', 'note:1'])
  })

  it('does not add the Tabs utility panel to phone order', () => {
    const workspacePanels: WorkspacePanel[] = [
      { id: 'tasks:list', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'chat:1', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260606_120000_0a0a' },
      { id: 'utility:tabs', vaultId: 'vault_test', type: 'utility', utility: 'tabs' },
    ]
    const workspacePanelsRef = { current: workspacePanels }
    const { result, rerender } = renderPhoneNavigation({
      workspacePanels,
      workspacePanelsRef,
      activeWorkspaceTabId: 'tasks:list',
    })

    rerender({
      deviceClass: 'iphone',
      workspacePanels,
      workspacePanelsRef,
      focusedWorkspacePanelId: 'chat:1',
      activeRightWorkspaceTabIds: [],
      activeWorkspaceTabId: 'chat:1',
      workspacePanelTitle: (panel) => panel.id,
      workspacePanelNativeIcon: (panel) => panel.type,
      navActions: panelActionSpies().navActions,
      setActiveWorkspaceTabId: vi.fn(),
      setPhoneMenuOpen: vi.fn(),
      setActiveWorkspaceSection: vi.fn(),
    })
    rerender({
      deviceClass: 'iphone',
      workspacePanels,
      workspacePanelsRef,
      focusedWorkspacePanelId: 'utility:tabs',
      activeRightWorkspaceTabIds: [],
      activeWorkspaceTabId: 'utility:tabs',
      workspacePanelTitle: (panel) => panel.id,
      workspacePanelNativeIcon: (panel) => panel.type,
      navActions: panelActionSpies().navActions,
      setActiveWorkspaceTabId: vi.fn(),
      setPhoneMenuOpen: vi.fn(),
      setActiveWorkspaceSection: vi.fn(),
    })

    expect(result.current.phoneTabOrderIds).toEqual(['tasks:list', 'chat:1'])
  })

  it('updates activeWorkspaceSection when swipe-navigating back to a list panel', () => {
    const setActiveWorkspaceSection = vi.fn()
    const setActiveWorkspaceTabId = vi.fn()
    const { navActions, focus: focusWorkspacePanelTab } = panelActionSpies()
    const workspacePanels: WorkspacePanel[] = [
      { id: 'tasks:list', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'note:1', vaultId: 'vault_test', type: 'note', noteId: 'note_260606_120000' },
    ]
    const workspacePanelsRef = { current: workspacePanels }
    const { result, rerender } = renderPhoneNavigation({
      workspacePanels,
      workspacePanelsRef,
      activeWorkspaceTabId: 'tasks:list',
      navActions,
      setActiveWorkspaceTabId,
      setActiveWorkspaceSection,
    })

    // Simulate navigating to a note (history: [tasks:list, note:1])
    rerender({
      deviceClass: 'iphone',
      workspacePanels,
      workspacePanelsRef,
      focusedWorkspacePanelId: 'note:1',
      activeRightWorkspaceTabIds: [],
      activeWorkspaceTabId: 'note:1',
      workspacePanelTitle: (panel) => panel.id,
      workspacePanelNativeIcon: (panel) => panel.type,
      navActions,
      setActiveWorkspaceTabId,
      setPhoneMenuOpen: vi.fn(),
      setActiveWorkspaceSection,
    })

    // Trigger a swipe-back gesture; onBack is called internally by useIOSSwipeGestures.
    swipeBackFromEdge()

    expect(focusWorkspacePanelTab).toHaveBeenCalledWith('tasks:list')
    expect(setActiveWorkspaceTabId).toHaveBeenCalledWith('tasks:list')
    expect(setActiveWorkspaceSection).toHaveBeenCalledWith('tasks')
    expect(result.current.activePhonePanelId).toBe('tasks:list')
  })

  it('swipe-navigates by open phone panel order when history has only the current panel', () => {
    const setActiveWorkspaceSection = vi.fn()
    const setActiveWorkspaceTabId = vi.fn()
    const { navActions, focus: focusWorkspacePanelTab } = panelActionSpies()
    const workspacePanels: WorkspacePanel[] = [
      { id: 'people:list', vaultId: 'vault_test', type: 'list', section: 'people' },
      { id: 'projects:list', vaultId: 'vault_test', type: 'list', section: 'projects' },
      { id: 'tasks:list', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'utility:tabs', vaultId: 'vault_test', type: 'utility', utility: 'tabs' },
    ]
    const workspacePanelsRef = { current: workspacePanels }
    renderPhoneNavigation({
      workspacePanels,
      workspacePanelsRef,
      focusedWorkspacePanelId: 'projects:list',
      activeWorkspaceTabId: 'projects:list',
      navActions,
      setActiveWorkspaceTabId,
      setActiveWorkspaceSection,
    })

    swipeBackFromEdge()

    expect(focusWorkspacePanelTab).toHaveBeenCalledWith('people:list')
    expect(setActiveWorkspaceTabId).toHaveBeenCalledWith('people:list')
    expect(setActiveWorkspaceSection).toHaveBeenCalledWith('people')
  })

  it('returns correct activePhoneSection for document panels', () => {
    const workspacePanels: WorkspacePanel[] = [
      { id: 'doc:1', vaultId: 'vault_test', type: 'source', sourceId: 'source_260606_120000' },
    ]
    const workspacePanelsRef = { current: workspacePanels }
    const { result } = renderPhoneNavigation({
      workspacePanels,
      workspacePanelsRef,
      activeWorkspaceTabId: 'doc:1',
    })

    expect(result.current.activePhoneSection).toBe('sources')
  })

  it('derives object panel phone sections from configured object list sections', () => {
    for (const config of objectListSectionConfigs) {
      const panel = {
        id: `${config.kind}:1`,
        type: config.kind,
        [objectPanelIdKey(config.kind)]: `${config.kind}_260606_120000`,
      } as WorkspacePanel
      const workspacePanels = [panel]
      const workspacePanelsRef = { current: workspacePanels }
      const { result, unmount } = renderPhoneNavigation({
        workspacePanels,
        workspacePanelsRef,
        activeWorkspaceTabId: panel.id,
      })

      expect(result.current.activePhoneSection).toBe(config.section as WorkspaceSection)
      unmount()
    }
  })
})
