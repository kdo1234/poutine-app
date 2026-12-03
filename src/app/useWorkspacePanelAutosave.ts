import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import { objectPanelObjectId } from '../platform/objectPanelIdentity'
import { isObjectKind } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import { vaultWriteTarget } from '../services/vaultWriteCoordinator'
import { registerLanSyncVaultFlush } from './lanSyncAdapter'
import { objectDeletedLocally, objectRemovedElsewhere, type LocalObjectMergeHints } from '../services/localObjectMergeHints'
import { shouldStopTranscriptionForFlushReason } from './transcriptionFlushPolicy'
import type { ObjectEditorState, WorkspacePanel } from './types'
import { objectAutosaveDelayMs } from './uiText'
import { flushPendingEditorCommits } from './pendingEditorCommits'
import { useObjectDraft, type ObjectAutosaveTimerEntry } from './useObjectDraft'
import { uiHooks } from './kindHooks/uiHooks.generated'
import { kindHookIfDeclared, type AutosaveContext } from './kindHooks/kindHooks'
import type { FlushUnsavedDataOptions, UnsavedDataFlush } from './vaultSwitchGuard'
import {
  autosaveModeForWorkspacePanel,
  autosaveSignatureForWorkspacePanel,
  hasAutosaveDraftChangesForWorkspacePanel,
  panelFieldProblems,
  panelFieldStateKey,
  type WorkspacePanelAutosaveDeps,
} from './workspacePanelDraft'
import { confirmCloseWithLostEdits } from './closeWithLostEdits'

export interface WorkspacePanelAutosaveInput {
  workspacePanels: WorkspacePanel[]
  workspacePanelsRef: MutableRefObject<WorkspacePanel[]>
  /** The panel's editor state (dirty, valid), from the shell's per-kind wiring. */
  stateForWorkspacePanel: (panel: WorkspacePanel) => ObjectEditorState
  /** Saves the panel's draft, from the shell's per-kind wiring (a promise resolves once the save is dispatched). */
  saveWorkspacePanelDraft: (panel: WorkspacePanel) => unknown
  saveWorkspacePanelDraftRef: MutableRefObject<(panel: WorkspacePanel) => unknown>
  objectAutosaveTimersRef: MutableRefObject<Record<string, ObjectAutosaveTimerEntry>>
  objectFieldDraftsRef: { current: WorkspacePanelAutosaveDeps['draftFieldsByKey'] }
  localObjectMergeHintsRef: { current: LocalObjectMergeHints }
  isWorkspaceObjectPersisted: (objectId: string | undefined) => boolean
  /** The open panels' own records and labels the base drafts compare against. */
  lookups: Omit<WorkspacePanelAutosaveDeps, 'draftFieldsByKey'>
  transcription: {
    recordingStartedTranscriptIds: ReadonlySet<string>
    stopAllTranscriptionActivity: (reason: string) => Promise<unknown>
  }
  vaultWriteCoordinator: { flush: () => Promise<unknown>; failedWriteCount?: () => number; failureSince?: (target: string, since: number) => string | undefined }
  /** Shows every field error of the object's panel from now on (a refused save, SAVE-VALID). */
  markObjectSaveAttempted: (objectKey: string) => void
}

/**
 * The workspace panels' draft autosave (useObjectDraft): when each panel saves
 * (debounced while only free text changed, immediately otherwise), whether it may
 * autosave at all, and the flushes before close, reload, sync and tests (APP-2: each
 * panel's draft is keyed by its object id).
 */
export function useWorkspacePanelAutosave(input: WorkspacePanelAutosaveInput) {
  const {
    workspacePanels, workspacePanelsRef, stateForWorkspacePanel, saveWorkspacePanelDraft, saveWorkspacePanelDraftRef,
    objectAutosaveTimersRef, objectFieldDraftsRef, localObjectMergeHintsRef, isWorkspaceObjectPersisted,
    lookups, transcription, vaultWriteCoordinator, markObjectSaveAttempted,
  } = input
  /** Per unsaved note: the references it was first seen with (NF4). */
  const openedNoteReferencesRef = useRef(new Map<string, string>())
  const { personRecords: _personRecords, ...modeLookups } = lookups
  const autosaveContext: AutosaveContext = { objectFieldDraftsRef, openedNoteReferencesRef, recordingStartedTranscriptIds: transcription.recordingStartedTranscriptIds }
  /** When an unsaved object of the kind may first be autosaved (its `unsavedAutosaveReady` hook); undefined for any other kind. */
  const unsavedAutosaveReady = (kind: ObjectKind): ((objectId: string) => boolean) | undefined => {
    const ready = kindHookIfDeclared(uiHooks, kind, 'unsavedAutosaveReady')
    return ready ? (objectId) => ready(objectId, autosaveContext) : undefined
  }
  /** Kinds whose untouched new object is not written by save-all (NF4). */
  const unsavedHeldBackOnSaveAll = (kind: ObjectKind) => kindHookIfDeclared(uiHooks, kind, 'heldBackOnSaveAll') !== undefined
  /** APP-4: an object this window deleted is never written again by autosave, save-all or the test flush. */
  const deletedHere = (panel: WorkspacePanel) => objectDeletedLocally(localObjectMergeHintsRef.current, objectPanelObjectId(panel), panel.vaultId)
  /** NF4: false for an unsaved object whose kind still waits for its first-save event (an untouched new note). */
  const unsavedPanelReady = (panel: WorkspacePanel) => {
    const objectId = objectPanelObjectId(panel)
    const unsavedReady = isObjectKind(panel.type) ? unsavedAutosaveReady(panel.type) : undefined
    return isWorkspaceObjectPersisted(objectId ?? undefined) || !unsavedReady || unsavedReady(objectId ?? '')
  }
  const objectDraftController = useObjectDraft({
    panels: workspacePanels, getPanelId: (panel) => panel.id,
    getSaveKey: (panel) => objectPanelObjectId(panel) ?? panel.id,
    getState: stateForWorkspacePanel, save: saveWorkspacePanelDraft, delayMs: objectAutosaveDelayMs,
    saveMode: (panel) => autosaveModeForWorkspacePanel(panel, { draftFieldsByKey: objectFieldDraftsRef.current, ...modeLookups }),
    getChangeSignature: (panel) => autosaveSignatureForWorkspacePanel(panel, {
      draftFieldsByKey: objectFieldDraftsRef.current,
      panelPersonName: lookups.panelPersonName,
      panelProjectName: lookups.panelProjectName,
    }),
    canAutosave: (panel) => {
      if (deletedHere(panel)) return false
      const objectId = objectPanelObjectId(panel)
      // FR6/FR7: never recreate a file a sync or another app removed; the panel offers Restore.
      if (objectRemovedElsewhere(localObjectMergeHintsRef.current, objectId)) return false
      // KIND-2: persistence is a vault fact for every kind's object id, not a per-kind field.
      const persisted = isWorkspaceObjectPersisted(objectId ?? undefined)
      if (persisted && !hasAutosaveDraftChangesForWorkspacePanel(panel, { draftFieldsByKey: objectFieldDraftsRef.current, ...lookups })) return false
      // A kind whose unsaved objects wait for an event before their first save declares `unsavedAutosave`.
      return unsavedPanelReady(panel)
    },
    panelsRef: workspacePanelsRef, saveRef: saveWorkspacePanelDraftRef, timersRef: objectAutosaveTimersRef,
  })

  /** The test bridge's flush: saves every dirty, valid panel once per object, then waits for the writes. */
  async function forceSaveDirtyWorkspacePanelsForTests() {
    const savedKeys = new Set<string>()
    const saves: unknown[] = []
    const panels = workspacePanelsRef.current
    // The editors' uncommitted typing goes into the drafts first (pendingEditorCommits.ts).
    const flushed = flushPendingEditorCommits(panels.map((panel) => objectPanelObjectId(panel) ?? panel.id))
    for (const panel of panels) {
      if (deletedHere(panel)) continue
      const state = stateForWorkspacePanel(panel)
      const saveKey = objectPanelObjectId(panel) ?? panel.id
      if (!(state.dirty || flushed.has(saveKey)) || !state.valid) continue
      // NF4: only an untouched new note is held back. The editor commit just flushed is a touch (the draft ref
      // may not show it yet), and an unsaved transcript has no recording yet when the user saves it by hand.
      const untouchedNewNote = isObjectKind(panel.type) && unsavedHeldBackOnSaveAll(panel.type) && !flushed.has(saveKey) && !unsavedPanelReady(panel)
      if (savedKeys.has(saveKey) || untouchedNewNote) continue
      savedKeys.add(saveKey)
      saves.push(saveWorkspacePanelDraftRef.current(panel))
    }
    // Each save dispatches after the read-model client answers: flush once all are dispatched.
    await Promise.allSettled(saves)
    await vaultWriteCoordinator.flush()
  }
  const clearWorkspacePanelAutosaveTimers = useCallback((ids: Iterable<string>) => {
    objectDraftController.clearAutosaveTimers(ids)
  }, [objectDraftController])
  /**
   * The save a close runs first. One that resolves later (dispatched once the read model
   * answers) settles once the writes are done, and fails when a write failed meanwhile, so
   * the close keeps the panel and its edits open until the edit is on disk (W6a).
   */
  const saveWorkspacePanelBeforeClose = (panel: WorkspacePanel) => {
    const failedBefore = vaultWriteCoordinator.failedWriteCount?.() ?? 0
    const objectId = objectPanelObjectId(panel)
    const target = objectId && isObjectKind(panel.type) ? vaultWriteTarget(panel.type, objectId) : null
    return objectDraftController.saveBeforeClose(panel, async (savedPanelId) => {
      await vaultWriteCoordinator.flush()
      // Only this panel's own object holds it open (its write failed). A panel with no known
      // target, or a coordinator that cannot tell, keeps the strict rule: any failure holds it.
      const reason = target && vaultWriteCoordinator.failureSince
        ? vaultWriteCoordinator.failureSince(target, failedBefore)
        : (vaultWriteCoordinator.failedWriteCount?.() ?? 0) > failedBefore ? 'A save failed.' : undefined
      if (reason !== undefined) throw new Error(reason)
      return savedPanelId
    })
  }
  /**
   * Saves every dirty panel and drains the writes. `refuseUnsavable` (a vault switch, which
   * discards the drafts next): a panel whose draft can't be saved stops it before anything is
   * saved or stopped; the report also counts the writes that failed meanwhile (STORE-4).
   */
  /**
   * The panels whose draft cannot be saved and that hold edits worth keeping (A5): a persisted panel always does; a new one
   * only when something was typed (NF4), which includes typing an editor has not committed yet (`flushed`). One filter for the
   * close question and the quit question.
   */
  const unsavablePanelsWithEdits = (flushed: ReadonlySet<string>): WorkspacePanel[] => objectDraftController.unsavablePanels().filter((panel) => {
    const objectId = objectPanelObjectId(panel)
    return isWorkspaceObjectPersisted(objectId ?? undefined) || flushed.has(objectId ?? panel.id) || hasAutosaveDraftChangesForWorkspacePanel(panel, { draftFieldsByKey: objectFieldDraftsRef.current, ...lookups })
  })

  // The quit flush stays one stable callback; it reads the latest filter (which reads this render's lookups) through the ref.
  const unsavableWithEditsRef = useRef(unsavablePanelsWithEdits)
  useEffect(() => { unsavableWithEditsRef.current = unsavablePanelsWithEdits })

  /**
   * The panels among `ids` a close would lose edits from without a word (A5): a field is invalid, so nothing can save the
   * panel, or a transcript was named but never saved (it saves by hand before its recording starts). Editors' pending typing
   * is committed first, so a close within their debounce sees it.
   */
  const panelsThatLoseEditsOnClose = (ids: Iterable<string>): WorkspacePanel[] => {
    const wanted = new Set(ids)
    const flushed = flushPendingEditorCommits(workspacePanelsRef.current.filter((panel) => wanted.has(panel.id)).map((panel) => objectPanelObjectId(panel) ?? panel.id))
    const unsavable = new Set(unsavablePanelsWithEdits(flushed).map((panel) => panel.id))
    return workspacePanelsRef.current.filter((panel) => {
      if (!wanted.has(panel.id) || deletedHere(panel)) return false
      if (unsavable.has(panel.id)) return true
      const objectId = objectPanelObjectId(panel)
      // A kind that waits for a first-save event and is saved by hand (not held back, like a new note): a transcript.
      const savedByHand = isObjectKind(panel.type) && Boolean(unsavedAutosaveReady(panel.type)) && !unsavedHeldBackOnSaveAll(panel.type)
      // An untouched one is dirty by its defaults only: it needs a typed difference from its base, like any new panel above.
      return savedByHand && !isWorkspaceObjectPersisted(objectId ?? undefined) && stateForWorkspacePanel(panel).dirty && hasAutosaveDraftChangesForWorkspacePanel(panel, { draftFieldsByKey: objectFieldDraftsRef.current, ...lookups })
    })
  }

  /**
   * The close question for panels whose edits can't be saved (A5), naming each failing field (SAVE-VALID). As it is
   * asked, each panel shows every field error it has, so the failing fields are outlined until they pass.
   */
  const confirmPanelsCloseWithLostEdits = (panels: readonly WorkspacePanel[]): Promise<boolean> => {
    for (const panel of panels) {
      const key = panelFieldStateKey(panel)
      if (key) markObjectSaveAttempted(key)
    }
    return confirmCloseWithLostEdits(panels, (panel) => panelFieldProblems(panel, { draftFieldsByKey: objectFieldDraftsRef.current, ...lookups }))
  }

  const flushUnsavedData = useCallback(async (reason: string, options: FlushUnsavedDataOptions = {}): Promise<UnsavedDataFlush> => {
    if (options.refuseUnsavable) {
      const unsavable = objectDraftController.unsavablePanels()
      if (unsavable.length > 0) return { unsavablePanelIds: unsavable.map((panel) => panel.id), failedWrites: 0 }
    }
    if (options.showFieldErrors) {
      // Only the panels that cannot save mark their own fields shown, so one panel's errors never reach another.
      for (const panel of objectDraftController.unsavablePanels()) {
        const key = panelFieldStateKey(panel)
        if (key) markObjectSaveAttempted(key)
      }
    }
    const unsavableAtStart = options.reportUnsavable ? unsavableWithEditsRef.current(flushPendingEditorCommits()).map((panel) => panel.id) : []
    const failedBefore = vaultWriteCoordinator.failedWriteCount?.() ?? 0
    if (shouldStopTranscriptionForFlushReason(reason)) {
      await transcription.stopAllTranscriptionActivity(reason)
    }
    // Every save is dispatched before the flush, so it writes the latest edit.
    await objectDraftController.saveAllDirty()
    await vaultWriteCoordinator.flush()
    return { unsavablePanelIds: unsavableAtStart, failedWrites: (vaultWriteCoordinator.failedWriteCount?.() ?? 0) - failedBefore }
  }, [markObjectSaveAttempted, objectDraftController, transcription, vaultWriteCoordinator])

  // Before a LAN sync, persist dirty drafts + flush pending vault writes so the
  // helper's libgit2 commit captures the latest saved edits. Narrower than
  // flushUnsavedData (no transcription teardown — a sync must not stop an active
  // recording).
  useEffect(() => {
    registerLanSyncVaultFlush(async () => {
      await objectDraftController.saveAllDirty()
      await vaultWriteCoordinator.flush()
    })
    return () => registerLanSyncVaultFlush(null)
  }, [objectDraftController, vaultWriteCoordinator])

  return { clearWorkspacePanelAutosaveTimers, saveWorkspacePanelBeforeClose, panelsThatLoseEditsOnClose, confirmPanelsCloseWithLostEdits, flushUnsavedData, saveAllDirty: objectDraftController.saveAllDirty, forceSaveDirtyWorkspacePanelsForTests }
}
