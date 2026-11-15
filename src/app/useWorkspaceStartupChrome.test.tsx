import { act, render, renderHook } from '@testing-library/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { WorkspacePanel } from './types'
import { useWorkspaceStartupChrome, type UseWorkspaceStartupChromeDeps } from './useWorkspaceStartupChrome'

function defaultDeps(overrides: Partial<UseWorkspaceStartupChromeDeps> = {}): UseWorkspaceStartupChromeDeps {
  return {
    workspaceReady: true,
    tabLayoutPersistenceReady: true,
    workspacePanels: [],
    openWelcomePanel: vi.fn(),
    focusedWorkspacePanelId: '',
    activeRightWorkspaceTabIds: [],
    activeWorkspaceTabId: '',
    workspacePanelTitle: () => '',
    workspacePanelNativeIcon: () => 'square',
    ...overrides,
  }
}

describe('useWorkspaceStartupChrome', () => {
  it('opens the welcome tab when there are no tabs to restore', () => {
    const openWelcomePanel = vi.fn()

    renderHook(() => useWorkspaceStartupChrome(defaultDeps({ openWelcomePanel })))

    expect(openWelcomePanel).toHaveBeenCalledTimes(1)
  })

  it('does not reopen the welcome tab after an existing tab is closed', () => {
    const openWelcomePanel = vi.fn()
    const { rerender } = renderHook((deps: UseWorkspaceStartupChromeDeps) => useWorkspaceStartupChrome(deps), {
      initialProps: defaultDeps({
        openWelcomePanel,
        workspacePanels: [{ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }],
        activeWorkspaceTabId: 'list:tasks',
      }),
    })

    rerender(defaultDeps({ openWelcomePanel, workspacePanels: [] }))

    expect(openWelcomePanel).not.toHaveBeenCalled()
  })

  // tracker-mirror.e2e.ts flake: "Settings" clicked right as the vault became ready opened
  // Settings, then Welcome was added in front of it, so the Settings region never showed.
  it('does not put Welcome in front of a panel opened between the ready commit and its effects', () => {
    const settings: WorkspacePanel = { id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' }
    let state: { panels: WorkspacePanel[]; focused: string } = { panels: [], focused: '' }
    let makeReady: () => void = () => undefined

    function Shell() {
      const [ready, setReady] = useState(false)
      const [panels, setPanels] = useState<WorkspacePanel[]>([])
      const [focused, setFocused] = useState('')
      // Like useAppShellLocalState: refs follow state on commit; openers set them at once.
      const panelsRef = useRef<WorkspacePanel[]>([])
      const focusedRef = useRef('')
      useLayoutEffect(() => {
        panelsRef.current = panels
        focusedRef.current = focused
      }, [panels, focused])
      const open = (panel: WorkspacePanel) => {
        focusedRef.current = panel.id
        setFocused(panel.id)
        setPanels((current) => (current.some((item) => item.id === panel.id) ? current : [...current, panel]))
      }
      // The click lands right after the ready render commits: its update is sync, so React
      // flushes the ready render's passive effects (with workspacePanels = []) before
      // rendering it — the window a slow renderer widens.
      const clicked = useRef(false)
      useLayoutEffect(() => {
        if (!ready || clicked.current) return
        clicked.current = true
        open(settings)
      })
      makeReady = () => setReady(true)
      state = { panels, focused }
      useWorkspaceStartupChrome({
        workspaceReady: ready,
        tabLayoutPersistenceReady: true,
        workspacePanels: panels,
        hasOpenWorkspacePanel: () => panelsRef.current.length > 0 || Boolean(focusedRef.current),
        openWelcomePanel: () => open({ id: 'welcome', vaultId: 'vault_test', type: 'welcome' }),
        focusedWorkspacePanelId: focused,
        activeRightWorkspaceTabIds: [],
        activeWorkspaceTabId: focused,
        workspacePanelTitle: () => '',
        workspacePanelNativeIcon: () => 'square',
      })
      return null
    }

    render(<Shell />)
    act(() => { makeReady() })

    expect(state.panels.map((panel) => panel.id)).toEqual(['utility:settings'])
    expect(state.focused).toBe('utility:settings')
  })
})
