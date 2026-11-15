import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { evalPanelId } from '../eval/taskEvalPanelIds'
import type { DiscardWorkspacePanelDraftsOptions } from './discardWorkspacePanelDrafts'
import { closePanelActionOverflows } from './panelActionOverflowEvents'
import { focusAfterTabClose, tabCloseFocusBefore } from '../components/modalLayer'
import { activeRightTabIdsAfterClosing, layoutAfterClosing, tabGroupsWithout } from './appState'
import type { TaskEvalViewerTab, WorkspacePanel, WorkspaceTabContextMenu } from './types'
import type { TabNavigationStore } from './tabNavigationHistory'
import { debugPeoplePickerFlow, workspacePanelSummary } from './peoplePickerFlowDebug'
import { logRuntimeError } from '../services/logger'
import { isPromiseLike, unknownErrorMessage } from '../domain/unknownText'
import { setPanelSaveHold } from './panelSaveHold'

/** Closes the ids a late save held open; `discard` closes without saving first (Close anyway). */
export type CloseLateIds = (ids: string[], options?: { discard?: boolean }) => void
import type { ActionId, ActionRegistry } from './actions/actionRegistry'

/** A closing panel whose save was still resolving at close: the id its save re-keyed it to, if any. */
interface LatePanelSave {
  panel: WorkspacePanel
  /** Resolves with the id the save re-keyed the object to (a new person under its minted id), else undefined; rejects when the save failed. */
  saved: Promise<string | undefined>
}

/**
 * Saves each closing panel that has unsaved edits before it closes. A save can retarget a
 * panel to a new id (a new person saved under its minted id); that id closes too, and the
 * closing panel keeps its pending reference targets for the save.
 *
 * A save that resolves later (event-time saves dispatch once the read-model client answers,
 * and the write runs after that) holds its panel open with its drafts (W6a): `lateSaves`
 * lists them and `settleLatePanelSaves` closes each once its save is written, or leaves it
 * open, edits and all, beside the save error when the save failed.
 */
function savePanelsBeforeClose(
  panels: readonly WorkspacePanel[],
  ids: Iterable<string>,
  saveWorkspacePanelBeforeClose: (panel: WorkspacePanel) => unknown,
  debugLabel: string,
  discard = false,
) {
  const closeIds = new Set(ids)
  const preservePendingTargetsForPanelIds = new Set<string>()
  const lateSaves: LatePanelSave[] = []
  for (const panel of panels.filter((item) => closeIds.has(item.id))) {
    const savedPanelId = discard ? undefined : saveWorkspacePanelBeforeClose(panel)
    if (isPromiseLike(savedPanelId)) {
      closeIds.delete(panel.id)
      setPanelSaveHold(panel.id, { status: 'saving' })
      lateSaves.push({
        panel,
        saved: (async () => {
          const resolved = await Promise.resolve(savedPanelId)
          const saved = typeof resolved === 'string' && resolved ? resolved : undefined
          debugPeoplePickerFlow(`${debugLabel}:settled`, { panel: workspacePanelSummary(panel), savedPanelId: saved })
          return saved
        })(),
      })
    } else if (typeof savedPanelId === 'string' && savedPanelId) {
      closeIds.add(savedPanelId)
      preservePendingTargetsForPanelIds.add(panel.id)
    }
    debugPeoplePickerFlow(debugLabel, {
      panel: workspacePanelSummary(panel),
      savedPanelId: isPromiseLike(savedPanelId) ? 'pending' : savedPanelId,
      closeIds: [...closeIds],
      preservePendingTargetsForPanelIds: [...preservePendingTargetsForPanelIds],
    })
  }
  return { closeIds, preservePendingTargetsForPanelIds, closingPanels: panels.filter((panel) => closeIds.has(panel.id)), lateSaves }
}

/**
 * Finishes a close whose saves were still resolving (see `savePanelsBeforeClose`): each held
 * panel closes once its save is written, with the id a save re-keyed it to, through the
 * caller's close (which saves again first, so an edit typed meanwhile is never lost); a
 * failed save leaves the panel open. Resolves once every late save settled.
 */
async function settleLatePanelSaves(lateSaves: readonly LatePanelSave[], closePanelIds: CloseLateIds): Promise<void> {
  await Promise.all(lateSaves.map(async ({ panel, saved }) => {
    let savedPanelId: string | undefined
    try {
      savedPanelId = await saved
    } catch (error) {
      logRuntimeError('panel.late_save_failed', error)
      // This panel's own object failed to save: it stays open with its edits, with the reason.
      setPanelSaveHold(panel.id, {
        status: 'failed',
        reason: unknownErrorMessage(error),
        retry: () => { setPanelSaveHold(panel.id, { status: 'saving' }); closePanelIds([panel.id]) },
        closeAnyway: () => { setPanelSaveHold(panel.id, null); closePanelIds([panel.id], { discard: true }) },
      })
      return undefined
    }
    setPanelSaveHold(panel.id, null)
    return closePanelIds(savedPanelId && savedPanelId !== panel.id ? [panel.id, savedPanelId] : [panel.id])
  }))
}

export interface ReleaseClosingPanelsDeps {
  requestStopLiveTranscriptIfClosing: (ids: string[]) => void
  stopOneShotRecordingIfClosing: (ids: string[]) => void
  saveWorkspacePanelBeforeClose: (panel: WorkspacePanel) => unknown
  clearWorkspacePanelAutosaveTimers: (ids: Iterable<string>) => void
  dismissPanelOwnedPopovers?: (ids: Iterable<string>) => void
  discardWorkspacePanelDrafts: (panels: WorkspacePanel[], options?: DiscardWorkspacePanelDraftsOptions) => void
}

/**
 * What every panel that leaves the workspace goes through, closed or replaced (UI-2): its
 * recordings stop, its unsaved edits are saved (`savePanelsBeforeClose`), its autosave
 * timers and popovers go and its drafts are discarded. A panel whose save is still resolving
 * stays open with its drafts and leaves through `closeLateIds` once the save is written
 * (`settleLatePanelSaves`). Returns every id that leaves now (a save may re-key a panel to
 * an id that leaves too); the caller lays out what is left.
 */
export function releaseClosingPanels(
  panels: readonly WorkspacePanel[],
  ids: Iterable<string>,
  deps: ReleaseClosingPanelsDeps,
  debugLabel: string,
  closeLateIds: CloseLateIds,
  options: { discard?: boolean } = {},
): Set<string> {
  const requestedIds = [...new Set(ids)]
  deps.requestStopLiveTranscriptIfClosing(requestedIds)
  deps.stopOneShotRecordingIfClosing(requestedIds)
  const { closeIds, preservePendingTargetsForPanelIds, closingPanels, lateSaves } = savePanelsBeforeClose(
    panels, requestedIds, deps.saveWorkspacePanelBeforeClose, debugLabel, options.discard,
  )
  for (const id of closeIds) setPanelSaveHold(id, null)
  deps.clearWorkspacePanelAutosaveTimers(closeIds)
  deps.dismissPanelOwnedPopovers?.(closeIds)
  if (closingPanels.length > 0) deps.discardWorkspacePanelDrafts(closingPanels, { preservePendingTargetsForPanelIds })
  void settleLatePanelSaves(lateSaves, closeLateIds)
  return closeIds
}

export interface CloseWorkspacePanelsDeps extends ReleaseClosingPanelsDeps {
  /** The closed-tab stack Cmd-Shift-T pops. */
  tabNavigation: TabNavigationStore
  workspacePanelsRef: MutableRefObject<WorkspacePanel[]>
  rightWorkspaceTabGroupsRef: MutableRefObject<string[][]>
  activeWorkspaceTabIdRef: MutableRefObject<string>
  activeRightWorkspaceTabIdsRef: MutableRefObject<string[]>
  focusedWorkspacePanelIdRef: MutableRefObject<string>
  setWorkspacePanels: Dispatch<SetStateAction<WorkspacePanel[]>>
  setRightWorkspaceTabGroups: Dispatch<SetStateAction<string[][]>>
  setActiveWorkspaceTabId: Dispatch<SetStateAction<string>>
  setActiveRightWorkspaceTabIds: Dispatch<SetStateAction<string[]>>
  setFocusedWorkspacePanelId: Dispatch<SetStateAction<string>>
  setWorkspaceGroupShares: Dispatch<SetStateAction<number[]>>
  setWorkspaceTabContextMenu: Dispatch<SetStateAction<WorkspaceTabContextMenu | null>>
  /** The panels among these ids a close would lose edits from (A5). */
  panelsThatLoseEditsOnClose: (ids: string[]) => WorkspacePanel[]
  /** Asks whether to close them anyway; false keeps them open. */
  confirmCloseWithLostEdits: (panels: WorkspacePanel[]) => Promise<boolean>
}

function groupCount(panels: readonly WorkspacePanel[], rightGroups: readonly (readonly string[])[]) {
  const rightIds = new Set(rightGroups.flat())
  return rightGroups.length + (panels.some((panel) => !rightIds.has(panel.id)) ? 1 : 0)
}

/**
 * The workspace's one tab-closing owner (UI-2): a tab's close button, the panel header, the
 * close-tabs menu and the group menus all close through it. Each closing panel leaves through
 * `releaseClosingPanels`; the next layout comes from `layoutAfterClosing` over the current
 * layout (the refs, so a late save's close never uses an older render's layout), and the
 * refs follow at once so a second close in the same tick sees it. No state is set from
 * inside another state's updater.
 */
export function makeCloseWorkspacePanels(deps: CloseWorkspacePanelsDeps) {
  function closeNow(requestedIds: string[], options: { discard?: boolean } = {}) {
    closePanelActionOverflows()
    const panelsSnapshot = deps.workspacePanelsRef.current
    const closeIds = releaseClosingPanels(
      panelsSnapshot, requestedIds, deps, 'panelLifecycle:closeWorkspacePanels:saveBeforeClose',
      (lateIds, lateOptions) => closeNow(lateIds, lateOptions),
      options,
    )
    deps.tabNavigation.recordClosed(panelsSnapshot.filter((panel) => closeIds.has(panel.id)))
    for (const id of closeIds) deps.tabNavigation.forget(id)
    const groupsBefore = deps.rightWorkspaceTabGroupsRef.current
    const focusBefore = typeof document === 'undefined' ? null : tabCloseFocusBefore(closeIds)
    const next = layoutAfterClosing({
      workspacePanels: panelsSnapshot,
      rightWorkspaceTabGroups: groupsBefore,
      activeWorkspaceTabId: deps.activeWorkspaceTabIdRef.current,
      activeRightWorkspaceTabIds: deps.activeRightWorkspaceTabIdsRef.current,
      focusedWorkspacePanelId: deps.focusedWorkspacePanelIdRef.current,
    }, closeIds)
    deps.workspacePanelsRef.current = next.workspacePanels
    deps.rightWorkspaceTabGroupsRef.current = next.rightWorkspaceTabGroups
    deps.activeWorkspaceTabIdRef.current = next.activeWorkspaceTabId
    deps.activeRightWorkspaceTabIdsRef.current = next.activeRightWorkspaceTabIds
    deps.focusedWorkspacePanelIdRef.current = next.focusedWorkspacePanelId
    // `current` may already hold a panel a save before close retargeted: filter it, never replace it.
    deps.setWorkspacePanels((current) => current.filter((panel) => !closeIds.has(panel.id)))
    deps.setRightWorkspaceTabGroups((current) => tabGroupsWithout(current, closeIds))
    deps.setActiveRightWorkspaceTabIds((current) => activeRightTabIdsAfterClosing(groupsBefore, current, closeIds))
    deps.setActiveWorkspaceTabId(next.activeWorkspaceTabId)
    deps.setFocusedWorkspacePanelId(next.focusedWorkspacePanelId)
    // Resized group widths stay unless a whole group closed.
    if (groupCount(panelsSnapshot, groupsBefore) !== groupCount(next.workspacePanels, next.rightWorkspaceTabGroups)) deps.setWorkspaceGroupShares([])
    deps.setWorkspaceTabContextMenu(null)
    if (focusBefore) focusAfterTabClose(focusBefore, next.focusedWorkspacePanelId)
  }
  return function closeWorkspacePanels(ids: Iterable<string>, options: { discard?: boolean } = {}) {
    const requestedIds = [...new Set(ids)]
    if (requestedIds.length === 0) return
    if (options.discard) {
      closeNow(requestedIds, options)
      return
    }
    const losing = deps.panelsThatLoseEditsOnClose(requestedIds)
    if (losing.length === 0) {
      closeNow(requestedIds)
      return
    }
    void (async () => { if (await deps.confirmCloseWithLostEdits(losing)) closeNow(requestedIds) })()
  }
}

export interface RetargetEvalPanelDeps {
  activeRightWorkspaceTabIds: string[]
  workspacePanels: WorkspacePanel[]
  setRightWorkspaceTabGroups: Dispatch<SetStateAction<string[][]>>
  setActiveRightWorkspaceTabIds: Dispatch<SetStateAction<string[]>>
  setWorkspacePanels: Dispatch<SetStateAction<WorkspacePanel[]>>
  openEvalPanel: (evalTab: TaskEvalViewerTab, filePath?: string) => void
}

export function makeRetargetEvalPanel(deps: RetargetEvalPanelDeps) {
  return function retargetEvalPanel(evalTab: TaskEvalViewerTab, filePath: string, sourcePanelId?: string) {
    const nextId = evalPanelId(evalTab, filePath)
    const activeEvalId = sourcePanelId ?? deps.activeRightWorkspaceTabIds.find((tabId) => {
      const panel = deps.workspacePanels.find((item) => item.id === tabId)
      return panel?.type === 'eval' && panel.evalTab === evalTab
    })
    if (!activeEvalId) {
      deps.openEvalPanel(evalTab, filePath)
      return
    }
    if (activeEvalId === nextId) {
      deps.setWorkspacePanels((current) => current.map((panel) => panel.id === nextId && panel.type === 'eval' ? { ...panel, filePath } : panel))
      return
    }
    deps.setRightWorkspaceTabGroups((current) => current.map((group) => group.map((tabId) => tabId === activeEvalId ? nextId : tabId)))
    deps.setActiveRightWorkspaceTabIds((current) => current.map((tabId) => tabId === activeEvalId ? nextId : tabId))
    deps.setWorkspacePanels((current) => {
      const withoutDuplicate = current.filter((panel) => panel.id !== nextId || panel.id === activeEvalId)
      return withoutDuplicate.map((panel) => panel.id === activeEvalId && panel.type === 'eval'
        ? { ...panel, id: nextId, evalTab, filePath }
        : panel)
    })
  }
}

/** Toggles one panel's expanded state and focuses it; any other panel's state is untouched. */
export function makeToggleExpandedPanel(deps: {
  setFocusedWorkspacePanelId: Dispatch<SetStateAction<string>>
  setExpandedWorkspacePanelId: Dispatch<SetStateAction<string>>
}) {
  return function toggleExpandedPanel(id: string) {
    deps.setFocusedWorkspacePanelId(id)
    deps.setExpandedWorkspacePanelId((current) => current === id ? '' : id)
  }
}

interface PanelLifecycleHandlers {
  close: (ids: string[], options?: { discard?: boolean }) => void
  focus: (id: string) => void
  expand: (id: string) => void
  replace: (evalTab: TaskEvalViewerTab, filePath: string, sourcePanelId?: string) => void
}

/** Registers the panel lifecycle owner's five `panel.*` ids (docs/design/action-registry.md, unit 4). Each acts on its target's panel only (APP-2). */
export function registerPanelLifecycleActions(actions: ActionRegistry, handlers: PanelLifecycleHandlers): void {
  const panelIdOf = (target: { kind: string; panelId?: string }) => target.kind === 'panel' ? target.panelId : undefined
  actions.register('panel.close', (target) => {
    const id = panelIdOf(target)
    if (id) handlers.close([id])
  })
  actions.register('panel.close-many', (_target, args) => {
    const { ids, discard } = args as { ids: readonly string[]; discard?: boolean }
    handlers.close([...ids], discard ? { discard } : undefined)
  })
  actions.register('panel.focus', (target) => {
    const id = panelIdOf(target)
    if (id) handlers.focus(id)
  })
  actions.register('panel.expand', (target) => {
    const id = panelIdOf(target)
    if (id) handlers.expand(id)
  })
  actions.register('panel.replace', (target, args) => {
    const { tab, path } = args as { tab: TaskEvalViewerTab; path: string }
    handlers.replace(tab, path, panelIdOf(target))
  })
}

/** Runs a panel lifecycle action on the named panel (none for a replace that names no source); a failure notifies once and never rejects (UI-4). */
export function runPanelAction(actions: ActionRegistry, id: Extract<ActionId, `panel.${string}`>, panelId: string | undefined, args?: unknown): void {
  void actions.run(id, panelId ? { kind: 'panel', panelId } : { kind: 'none' }, args)
}

/** Closes the named panels through the workspace's one close owner (`panel.close-many`): the save, the lost-edits confirm and the layout follow-up all run there. A failure notifies once (UI-4). */
export function closePanelsAction(actions: ActionRegistry, ids: readonly string[], options: { discard?: boolean } = {}): void {
  void actions.run('panel.close-many', { kind: 'none' }, { ids, ...(options.discard ? { discard: true } : {}) })
}
