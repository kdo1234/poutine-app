import { useEffect, useMemo, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { handleAppKeyDown } from '../appKeyHandler'
import { registerPanelFindRunner, type PanelFindRunner } from '../panelFindCommands'
import { selectedTextForEvent } from '../../domain/textSelection'
import type { PoutineAppCommand, PoutineAppCommandId } from '../../platform/appCommandTypes'
import { KeyboardShortcutsInnerProvider } from './KeyboardShortcutsContextHooks'
import { requestFrame } from '../../platform/animationFrame'
import type { KeyboardShortcutsApi } from './KeyboardShortcutsContextTypes'

type PanelFindEntry = { open: boolean; query: string }
type PanelFindState = Record<string, PanelFindEntry>

/**
 * Single KeyboardShortcuts provider rendered inside AppShellInner. Owns the
 * global `keydown` listener that was previously inlined in AppShellInner —
 * props supply the closure-dependent inputs the handler needs to dispatch app
 * commands, open/run panel find, and target the currently focused workspace
 * panel.
 */
export interface KeyboardShortcutsProviderProps {
  children: ReactNode
  runAppCommand: (command: PoutineAppCommandId | PoutineAppCommand) => unknown
  runPageFind: (query: string, backwards?: boolean, panelId?: string) => void
  focusedWorkspacePanelId: string
  activeRightWorkspaceTabIds: readonly string[]
  activeWorkspaceTabId: string
  visibleWorkspacePanelIds: Set<string>
  panelFindState: PanelFindState
  setPanelFindState: Dispatch<SetStateAction<PanelFindState>>
  setFocusedWorkspacePanelId: (id: string) => void
  panelFindInputRefs: RefObject<Record<string, HTMLInputElement | null>>
}

export function KeyboardShortcutsProvider({
  children,
  runAppCommand,
  runPageFind,
  focusedWorkspacePanelId,
  activeRightWorkspaceTabIds,
  activeWorkspaceTabId,
  visibleWorkspacePanelIds,
  panelFindState,
  setPanelFindState,
  setFocusedWorkspacePanelId,
  panelFindInputRefs,
}: KeyboardShortcutsProviderProps) {
  useEffect(() => {
    const panelIdForFind = (forcedPanelId?: string) => (
      forcedPanelId
      || (focusedWorkspacePanelId && visibleWorkspacePanelIds.has(focusedWorkspacePanelId)
        ? focusedWorkspacePanelId
        : activeRightWorkspaceTabIds.find((id) => id && visibleWorkspacePanelIds.has(id)) || activeWorkspaceTabId)
    )
    const openPanelFind = (query?: string, forcedPanelId?: string) => {
      const panelId = panelIdForFind(forcedPanelId)
      if (!panelId) return false
      setFocusedWorkspacePanelId(panelId)
      setPanelFindState((current) => ({ ...current, [panelId]: { open: true, query: query ?? current[panelId]?.query ?? '' } }))
      requestFrame(() => {
        const input = panelFindInputRefs.current?.[panelId]
        input?.focus()
        input?.select()
      })
      return true
    }
    const findAgain = (backwards: boolean, forcedPanelId?: string) => {
      const panelId = panelIdForFind(forcedPanelId)
      const query = panelFindState[panelId]?.query
      if (!query) return false
      runPageFind(query, backwards, panelId)
      return true
    }
    // Edit ▸ Find (SM8): the key path and the menu both run these.
    const runFind: PanelFindRunner = (id, forcedPanelId) => {
      if (id === 'find.open') return openPanelFind(undefined, forcedPanelId)
      if (id === 'find.next' || id === 'find.previous') return findAgain(id === 'find.previous', forcedPanelId)
      const selection = selectedTextForEvent(document.activeElement)
      if (!selection || !openPanelFind(selection, forcedPanelId)) return false
      runPageFind(selection, false, panelIdForFind(forcedPanelId))
      return true
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      handleAppKeyDown(event, {
        runAppCommand: (id) => { void runAppCommand(id) },
        runFind,
      })
    }
    const unregisterFind = registerPanelFindRunner(runFind)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      unregisterFind()
    }
  }, [
    runAppCommand,
    runPageFind,
    focusedWorkspacePanelId,
    activeRightWorkspaceTabIds,
    activeWorkspaceTabId,
    visibleWorkspacePanelIds,
    panelFindState,
    setPanelFindState,
    setFocusedWorkspacePanelId,
    panelFindInputRefs,
  ])

  const value = useMemo<KeyboardShortcutsApi>(() => ({}), [])
  return <KeyboardShortcutsInnerProvider value={value}>{children}</KeyboardShortcutsInnerProvider>
}
