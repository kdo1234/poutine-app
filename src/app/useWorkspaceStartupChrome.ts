import { useEffect, useRef } from 'react'
import { currentPlatformUiPolicy } from './platformPolicy'
import type { WorkspacePanel } from './types'
import { logUiPromiseFailure } from './appNoticeStore'

export interface UseWorkspaceStartupChromeDeps {
  workspaceReady: boolean
  tabLayoutPersistenceReady: boolean
  workspacePanels: WorkspacePanel[]
  /**
   * Live check (refs, not this render's props): has a panel been opened that this
   * render's `workspacePanels` does not show yet? A sidebar click can land after the
   * render that made the workspace ready commits but before its effects run; that
   * click's panel is only in the opener's refs and queued state, and Welcome must not
   * be added in front of it.
   */
  hasOpenWorkspacePanel?: () => boolean
  openWelcomePanel: () => void
  focusedWorkspacePanelId: string
  activeRightWorkspaceTabIds: string[]
  activeWorkspaceTabId: string
  workspacePanelTitle: (panel: WorkspacePanel) => string | undefined
  workspacePanelNativeIcon: (panel: WorkspacePanel) => string
  nativeTitleRefreshKey?: string
}

/**
 * Workspace startup/native phone UX wiring extracted from AppShell.
 * - Auto-opens the Welcome panel on every device when the workspace first
 *   becomes ready and there are no tabs to restore and none open (including one
 *   opened since the ready render, which its props cannot show yet).
 * - Syncs the active panel title to the native UINavigationItem via
 *   PoutineNavBar so the iOS chrome stays in sync with the React state.
 */
export function useWorkspaceStartupChrome(deps: UseWorkspaceStartupChromeDeps) {
  const startupFallbackEvaluatedRef = useRef(false)

  useEffect(() => {
    if (!deps.workspaceReady || !deps.tabLayoutPersistenceReady) { startupFallbackEvaluatedRef.current = false; return }
    if (startupFallbackEvaluatedRef.current) return
    startupFallbackEvaluatedRef.current = true
    if (deps.workspacePanels.length > 0 || deps.hasOpenWorkspacePanel?.()) return
    deps.openWelcomePanel()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps.workspaceReady, deps.tabLayoutPersistenceReady, deps.workspacePanels.length])

  useEffect(() => {
    if (!currentPlatformUiPolicy().isPhone) return
    let disposed = false
    const phoneActiveId = deps.focusedWorkspacePanelId || deps.activeRightWorkspaceTabIds.find(Boolean) || deps.activeWorkspaceTabId
    const activePanel = deps.workspacePanels.find((p) => p.id === phoneActiveId) ?? deps.workspacePanels[0]
    // Chat panels: the native title is owned by <PhoneChatNavTitle>, which runs under the assistant
    // runtime and reads the live thread title (the same source as the desktop tab). Setting it here
    // from the pure workspacePanelTitle would clobber it with the "Chat" fallback — so skip chat.
    if (activePanel?.type === 'chat') return
    void import('../platform/capacitorPlatformApi').then(({ PoutineNavBar }) => {
      if (disposed) return
      const panelTitle = (activePanel ? deps.workspacePanelTitle(activePanel) : '') ?? ''
      const systemImage = activePanel ? deps.workspacePanelNativeIcon(activePanel) : undefined
      void PoutineNavBar.setTitle({ title: panelTitle, systemImage })
    }).catch((error: unknown) => logUiPromiseFailure(error))
    return () => { disposed = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps.focusedWorkspacePanelId, deps.activeRightWorkspaceTabIds, deps.activeWorkspaceTabId, deps.workspacePanels, deps.nativeTitleRefreshKey])
}
