import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { uniqueInOrder } from '../domain/references'
import { tabGroupsWithout } from './appState'
import { panelWithOpenHighlight } from './noteLineHighlight'
import type { DiscardWorkspacePanelDraftsOptions } from './discardWorkspacePanelDrafts'
import { closePanelActionOverflows } from './panelActionOverflowEvents'
import { closePanelsAction, releaseClosingPanels } from './panelLifecycle'
import type { ActionRegistry } from './actions/actionRegistry'
import { makeTabNavigationStore, type NavigablePanel, type TabNavigationStore } from './tabNavigationHistory'
import type { OpenFocusOptions, WorkspaceOpenMode, WorkspacePanel } from './types'
import { canOpenAnotherWorkspaceGroup } from './workspaceGroupCapacity'
import { moveFocusedTabToAdjacentGroup as moveFocusedTabLayout, withFreshTabGroup } from './workspaceTabGroups'
import { backgroundOpenMode, focusOpenTabInPlace, newGroupBesideSource, plainClickOpenMode } from './openModeForClick'
import { publishAppNotice } from './appNoticeStore'
import { workspaceColumnsFullNotice } from '../domain/appNotices'
import { focusOpenedTabPanel } from '../components/modalLayer'

export interface WorkspaceTabMutatorsContext {
  activeWorkspaceTabId: string
  activeRightWorkspaceTabIds: string[]
  rightWorkspaceTabGroups: string[][]
  focusedWorkspacePanelId: string

  activeWorkspaceTabIdRef: MutableRefObject<string>
  activeRightWorkspaceTabIdsRef: MutableRefObject<string[]>
  rightWorkspaceTabGroupsRef: MutableRefObject<string[][]>
  focusedWorkspacePanelIdRef: MutableRefObject<string>
  workspacePanelsRef: MutableRefObject<WorkspacePanel[]>

  setFocusedWorkspacePanelId: Dispatch<SetStateAction<string>>
  setActiveWorkspaceTabId: Dispatch<SetStateAction<string>>
  setActiveRightWorkspaceTabIds: Dispatch<SetStateAction<string[]>>
  setRightWorkspaceTabGroups: Dispatch<SetStateAction<string[][]>>
  setWorkspacePanels: Dispatch<SetStateAction<WorkspacePanel[]>>

  requestStopLiveTranscriptIfClosing: (ids: string[]) => void
  stopOneShotRecordingIfClosing: (ids: string[]) => void
  clearWorkspacePanelAutosaveTimers: (ids: Iterable<string>) => void
  discardWorkspacePanelDrafts: (panels: WorkspacePanel[], options?: DiscardWorkspacePanelDraftsOptions) => void
  /** Saves a replaced panel's unsaved edits first, as every close does ("Replace Current Tab"). */
  saveWorkspacePanelBeforeClose: (panel: WorkspacePanel) => unknown
  /** The panels among these ids a close would lose edits from (A5). */
  panelsThatLoseEditsOnClose: (ids: string[]) => WorkspacePanel[]
  /** Asks whether to close them anyway; false keeps them open. */
  confirmCloseWithLostEdits: (panels: WorkspacePanel[]) => Promise<boolean>
  /** The registry the workspace's one close owner registered `panel.close-many` on; it closes ids a replaced panel's save re-keyed it to. Set once the composites are built. */
  actionsRef: MutableRefObject<ActionRegistry | undefined>
  /**
   * How many side-by-side groups fit now (workspaceGroupCapacity.ts). A 'new-group' open
   * past it opens in the group it came from, with a notice. Omitted: unlimited (Mac).
   */
  workspaceGroupCapacity?: () => number
  /**
   * Whether a refused new-group open says so. 'always' (Mac: a plain open asks for a group), 'asked' (iPad: only an
   * open that named a new group, 'new-group-asked'; a plain open there just reuses the group), 'never' (phone: one
   * panel at a time, so no group was ever on offer).
   */
  announceColumnsFull?: 'always' | 'asked' | 'never'
}

export interface WorkspaceTabMutators {
  arrangeWorkspacePanelTab: (id: string, mode?: WorkspaceOpenMode, focusOptions?: OpenFocusOptions) => void
  focusWorkspacePanelTab: (id: string) => void
  /** `navigation`: 'push' records the replaced panel as the tab's back entry; 'history' (back and forward) does not. */
  openObjectPanel: (panel: NavigablePanel, mode?: WorkspaceOpenMode, navigation?: 'push' | 'history', focusOptions?: OpenFocusOptions) => void
  /** Back or forward in the focused tab: its previous or next panel replaces it in place. */
  navigateTab: (direction: 'back' | 'forward') => void
  /** Cmd-Shift-T: the most recently closed panel opens again in a new group. */
  reopenClosedTab: () => void
  /** Move Tab to Next / Previous Group: the focused tab joins the adjacent group and stays active; nothing at the edge. */
  moveFocusedTabToAdjacentGroup: (direction: 'next' | 'previous') => void
  /** This window's closed-tab stack and per-tab histories; the close owner records into it. */
  tabNavigation: TabNavigationStore
}

export function useWorkspaceTabMutators(ctx: WorkspaceTabMutatorsContext): WorkspaceTabMutators {
  const {
    activeWorkspaceTabId, activeRightWorkspaceTabIds, rightWorkspaceTabGroups, focusedWorkspacePanelId,
    activeWorkspaceTabIdRef, activeRightWorkspaceTabIdsRef, rightWorkspaceTabGroupsRef, focusedWorkspacePanelIdRef,
    workspacePanelsRef,
    setFocusedWorkspacePanelId, setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds,
    setRightWorkspaceTabGroups, setWorkspacePanels,
    requestStopLiveTranscriptIfClosing, stopOneShotRecordingIfClosing,
    clearWorkspacePanelAutosaveTimers, discardWorkspacePanelDrafts, saveWorkspacePanelBeforeClose, actionsRef,
    panelsThatLoseEditsOnClose, confirmCloseWithLostEdits,
    workspaceGroupCapacity,
    announceColumnsFull = 'always',
  } = ctx

  const closeIds = useCallback((ids: string[], options?: { discard?: boolean }) => {
    if (actionsRef.current) closePanelsAction(actionsRef.current, ids, options)
  }, [actionsRef])
  const tabNavigation = useMemo(() => makeTabNavigationStore(), [])

  // The context resolver (plan R9): an open comes from the panel the last press or focus move was in,
  // from the focused panel for one on a tab strip, and from no panel for one outside every tab group,
  // as on the sidebar (null). A popup (the palette, a menu) keeps the origin it was opened from,
  // also when it closes and gives focus back to whatever had it before (49c).
  const openOriginRef = useRef<string | null>('')
  useEffect(() => {
    const popup = '[role="dialog"], [role="menu"]'
    const noteOrigin = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null
      const from = event instanceof FocusEvent && event.relatedTarget instanceof Element ? event.relatedTarget : null
      if (!target || target.closest(popup) || from?.closest(popup)) return
      openOriginRef.current = target.closest('[data-workspace-group]') ? target.closest('[data-panel-id]')?.getAttribute('data-panel-id') ?? '' : null
    }
    window.addEventListener('pointerdown', noteOrigin, true)
    window.addEventListener('focusin', noteOrigin, true)
    return () => {
      window.removeEventListener('pointerdown', noteOrigin, true)
      window.removeEventListener('focusin', noteOrigin, true)
    }
  }, [])

  const focusWorkspacePanelTab = useCallback((id: string) => {
    closePanelActionOverflows()
    setFocusedWorkspacePanelId(id)
    focusedWorkspacePanelIdRef.current = id
    const currentRightGroups = rightWorkspaceTabGroupsRef.current
    const rightGroupIndex = currentRightGroups.findIndex((group) => group.includes(id))
    if (rightGroupIndex >= 0) {
      setActiveRightWorkspaceTabIds((current) => {
        const next = [...current]
        next[rightGroupIndex] = id
        return next
      })
      return
    }
    setActiveWorkspaceTabId(id)
    activeWorkspaceTabIdRef.current = id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** The placement owner: every open lands through here (plan addendum 4, P1). */
  const arrangeWorkspacePanelTab = useCallback((id: string, requestedMode: WorkspaceOpenMode = plainClickOpenMode, { moveFocus = true }: OpenFocusOptions = {}) => {
    closePanelActionOverflows()
    const asked = requestedMode === 'new-group-asked'
    let mode: WorkspaceOpenMode = asked ? 'new-group' : requestedMode
    const currentRightGroups = rightWorkspaceTabGroupsRef.current
    const currentActiveRightIds = activeRightWorkspaceTabIdsRef.current
    const origin = openOriginRef.current
    const originPanelId = origin && workspacePanelsRef.current.some((panel) => panel.id === origin) ? origin : ''
    const activeId = originPanelId || focusedWorkspacePanelIdRef.current || currentActiveRightIds.find(Boolean) || activeWorkspaceTabIdRef.current
    const activeRightGroupIndex = currentRightGroups.findIndex((group) => group.includes(activeId))

    if (!asked && mode === 'new-group' && focusOpenTabInPlace && workspacePanelsRef.current.some((panel) => panel.id === id)) {
      focusWorkspacePanelTab(id)
      if (moveFocus) focusOpenedTabPanel(id)
      return
    }

    if (mode === 'new-group' && workspaceGroupCapacity) {
      const otherRightGroups = tabGroupsWithout(currentRightGroups, id)
      const otherRightIds = new Set(otherRightGroups.flat())
      const hasLeftGroup = workspacePanelsRef.current.some((panel) => panel.id !== id && !otherRightIds.has(panel.id))
      if (!canOpenAnotherWorkspaceGroup({ hasLeftGroup, rightGroups: otherRightGroups }, workspaceGroupCapacity())) {
        mode = 'same-group'
        if (announceColumnsFull === 'always' || (announceColumnsFull === 'asked' && asked)) publishAppNotice(workspaceColumnsFullNotice())
      }
    }

    // A background open with nothing open has no tab to stay behind.
    const background = mode === backgroundOpenMode && Boolean(activeId) && activeId !== id
    // Every open but a background one takes keyboard focus into the opened tab's panel (49c).
    if (!background && moveFocus) focusOpenedTabPanel(id)
    if (mode === 'new-group') {
      setFocusedWorkspacePanelId(id)
      focusedWorkspacePanelIdRef.current = id
      const sourceId = origin === null ? null : activeId
      const next = withFreshTabGroup(currentRightGroups, currentActiveRightIds, id, sourceId, newGroupBesideSource)
      rightWorkspaceTabGroupsRef.current = next.groups
      activeRightWorkspaceTabIdsRef.current = next.activeIds
      setActiveRightWorkspaceTabIds(next.activeIds)
      setRightWorkspaceTabGroups(next.groups)
      return
    }

    if (!background) {
      setFocusedWorkspacePanelId(id)
      focusedWorkspacePanelIdRef.current = id
    }

    if (activeRightGroupIndex >= 0) {
      setRightWorkspaceTabGroups((current) => current.map((group, index) => {
        const withoutPanel = group.filter((tabId) => tabId !== id)
        return index === activeRightGroupIndex ? uniqueInOrder([...withoutPanel, id]) : withoutPanel
      }).filter((group) => group.length > 0))
      if (background) return
      setActiveRightWorkspaceTabIds((current) => {
        const next = [...current]
        next[activeRightGroupIndex] = id
        return next
      })
    } else {
      setRightWorkspaceTabGroups((current) => tabGroupsWithout(current, id))
      if (background) return
      setActiveWorkspaceTabId(id)
    }
  }, [announceColumnsFull, activeRightWorkspaceTabIds, activeWorkspaceTabId, focusedWorkspacePanelId, focusWorkspacePanelTab, rightWorkspaceTabGroups]) // eslint-disable-line react-hooks/exhaustive-deps

  const openObjectPanelNow = useCallback((panel: NavigablePanel, mode: WorkspaceOpenMode = plainClickOpenMode, navigation: 'push' | 'history' = 'push', focusOptions: OpenFocusOptions = {}) => {
    closePanelActionOverflows()
    const activeId = focusedWorkspacePanelId || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId
    const activeRightGroupIndex = rightWorkspaceTabGroups.findIndex((group) => group.includes(activeId))

    // The replaced panel leaves like a closed one: recordings stop, unsaved edits are saved, then its drafts go.
    // One whose save is still resolving stays open until it is written (then it closes as a close would), so
    // the new panel opens beside it in the same group instead.
    const replaceRequested = mode === 'replace-current' && Boolean(activeId) && activeId !== panel.id
    const leavingIds = replaceRequested ? releaseClosingPanels(workspacePanelsRef.current, [activeId], {
      requestStopLiveTranscriptIfClosing, stopOneShotRecordingIfClosing, saveWorkspacePanelBeforeClose,
      clearWorkspacePanelAutosaveTimers, discardWorkspacePanelDrafts,
    }, 'workspaceTabMutators:replaceCurrent:saveBeforeClose', (lateIds, ...rest) => closeIds(lateIds, ...rest)) : new Set<string>()
    const replacing = leavingIds.has(activeId)
    if (replacing) {
      const leaving = workspacePanelsRef.current.find((item) => item.id === activeId)
      if (leaving && navigation === 'push') tabNavigation.recordReplace(leaving, panel.id)
      const rekeyedIds = [...leavingIds].filter((id) => id !== activeId && id !== panel.id)
      if (rekeyedIds.length > 0) closeIds(rekeyedIds)
      setFocusedWorkspacePanelId(panel.id)
      if (activeRightGroupIndex >= 0) {
        setRightWorkspaceTabGroups((current) => current.map((group, index) => {
          const withoutDuplicate = group.filter((tabId) => tabId !== panel.id)
          return index === activeRightGroupIndex
            ? uniqueInOrder(withoutDuplicate.map((tabId) => tabId === activeId ? panel.id : tabId))
            : withoutDuplicate
        }).filter((group) => group.length > 0))
        setActiveRightWorkspaceTabIds((current) => {
          const next = [...current]
          next[activeRightGroupIndex] = panel.id
          return next
        })
      } else {
        setRightWorkspaceTabGroups((current) => tabGroupsWithout(current, panel.id))
        setActiveWorkspaceTabId(panel.id)
      }
    } else {
      arrangeWorkspacePanelTab(panel.id, replaceRequested ? 'same-group' : mode, focusOptions)
    }
    if (replacing) {
      setWorkspacePanels((current) => {
        const withoutOld = current.filter((item) => item.id !== activeId && item.id !== panel.id)
        return [...withoutOld, panel]
      })
    } else {
      setWorkspacePanels((current) => {
        const existing = current.find((item) => item.id === panel.id)
        if (!existing) return [...current, panel]
        const next = panelWithOpenHighlight(existing, panel)
        if (next === existing) return current
        return current.map((item) => item.id === panel.id ? next : item)
      })
    }
  }, [activeRightWorkspaceTabIds, activeWorkspaceTabId, arrangeWorkspacePanelTab, focusedWorkspacePanelId, rightWorkspaceTabGroups, tabNavigation]) // eslint-disable-line react-hooks/exhaustive-deps

  const openObjectPanel = useCallback((panel: NavigablePanel, mode: WorkspaceOpenMode = plainClickOpenMode, navigation: 'push' | 'history' = 'push', focusOptions: OpenFocusOptions = {}) => {
    const activeId = focusedWorkspacePanelId || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId
    const losing = mode === 'replace-current' && activeId && activeId !== panel.id ? panelsThatLoseEditsOnClose([activeId]) : []
    if (losing.length === 0) {
      openObjectPanelNow(panel, mode, navigation, focusOptions)
      return
    }
    void (async () => { if (await confirmCloseWithLostEdits(losing)) openObjectPanelNow(panel, mode, navigation, focusOptions) })()
  }, [activeRightWorkspaceTabIds, activeWorkspaceTabId, focusedWorkspacePanelId, openObjectPanelNow, panelsThatLoseEditsOnClose, confirmCloseWithLostEdits])

  const navigateTab = (direction: 'back' | 'forward') => {
    const currentId = focusedWorkspacePanelIdRef.current || activeRightWorkspaceTabIdsRef.current.find(Boolean) || activeWorkspaceTabIdRef.current
    const current = workspacePanelsRef.current.find((item) => item.id === currentId)
    const target = current ? tabNavigation.step(direction, current) : undefined
    if (target) openObjectPanel(target, 'replace-current', 'history')
  }

  const reopenClosedTab = () => {
    const panel = tabNavigation.popClosed(new Set(workspacePanelsRef.current.map((item) => item.id)))
    if (panel) openObjectPanel(panel, 'new-group-asked')
  }

  const moveFocusedTabToAdjacentGroup = (direction: 'next' | 'previous') => {
    const move = moveFocusedTabLayout({
      panelIds: workspacePanelsRef.current.map((panel) => panel.id),
      rightGroups: rightWorkspaceTabGroupsRef.current,
      activeLeftId: activeWorkspaceTabIdRef.current,
      activeRightIds: activeRightWorkspaceTabIdsRef.current,
      focusedId: focusedWorkspacePanelIdRef.current,
    }, direction)
    if (!move) return
    rightWorkspaceTabGroupsRef.current = move.rightGroups
    activeRightWorkspaceTabIdsRef.current = move.activeRightIds
    activeWorkspaceTabIdRef.current = move.activeLeftId
    setRightWorkspaceTabGroups(move.rightGroups)
    setActiveRightWorkspaceTabIds(move.activeRightIds)
    setActiveWorkspaceTabId(move.activeLeftId)
    focusWorkspacePanelTab(move.tabId)
  }

  return { arrangeWorkspacePanelTab, focusWorkspacePanelTab, openObjectPanel, navigateTab, reopenClosedTab, moveFocusedTabToAdjacentGroup, tabNavigation }
}
