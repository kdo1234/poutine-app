import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import { cancelFrame, requestFrame } from '../platform/animationFrame'
import { isPromiseLike } from '../domain/unknownText'
import type { ObjectEditorState } from './types'
import { pendingSavesSettled, startScheduledSaves } from './pendingSaves'
import { flushPendingEditorCommits } from './pendingEditorCommits'

type AutosaveTimer = number
export type ObjectAutosaveTimerEntry = {
  timer: AutosaveTimer
  signature: string
  /** Immediate saves wait one frame. Debounced saves keep a timeout. */
  frame?: boolean
}

function clearAutosaveTimer(entry: ObjectAutosaveTimerEntry) {
  if (entry.frame) cancelFrame(entry.timer)
  else window.clearTimeout(entry.timer)
}

export type ObjectAutosaveMode = 'debounced' | 'immediate' | 'none'

export type UseObjectDraftOptions<TPanel> = {
  panels: TPanel[]
  getPanelId: (panel: TPanel) => string
  getState: (panel: TPanel) => ObjectEditorState
  save: (panel: TPanel) => unknown
  delayMs: () => number
  getSaveKey?: (panel: TPanel) => string
  saveMode?: (panel: TPanel, state: ObjectEditorState) => ObjectAutosaveMode
  getChangeSignature?: (panel: TPanel, state: ObjectEditorState) => string
  canAutosave?: (panel: TPanel) => boolean
  panelsRef?: MutableRefObject<TPanel[]>
  saveRef?: MutableRefObject<(panel: TPanel) => unknown>
  timersRef?: MutableRefObject<Record<string, ObjectAutosaveTimerEntry>>
}

export type ObjectDraftController<TPanel> = {
  clearAutosaveTimers: (ids: Iterable<string>) => void
  /**
   * Saves every dirty, valid panel once per save key, then resolves once every save this
   * controller started (these, earlier autosaves and saves before close) — and every save the
   * window started another way (pendingSaves.ts) — is dispatched to the write coordinator: a
   * flush after it includes the latest edit.
   */
  saveAllDirty: () => Promise<void>
  /**
   * The save a close runs first. `settle` runs once a save that resolves later is dispatched
   * (it waits for the write, and throws when the write failed); a save refused or failed this
   * way rejects, and the next close saves the same state again instead of closing on it (W6a).
   */
  saveBeforeClose: (panel: TPanel, settle?: (saved: unknown) => unknown) => unknown
  saveNow: (panel: TPanel) => unknown
  /**
   * Panels with changes no save can write yet (dirty but invalid, such as reference text that
   * was never picked, KIND-3): a flush skips them, so whatever would discard the drafts next (a
   * vault switch) must refuse instead (STORE-4).
   */
  unsavablePanels: () => TPanel[]
}

function clearAutosaveTimerEntries(
  timersRef: MutableRefObject<Record<string, ObjectAutosaveTimerEntry>>,
  immediateSignatureRef: MutableRefObject<Record<string, string>>,
  ids: Iterable<string>,
) {
  for (const id of ids) {
    const entry = timersRef.current[id]
    if (entry) {
      clearAutosaveTimer(entry)
      delete timersRef.current[id]
    }
    delete immediateSignatureRef.current[id]
  }
}

/** Stores the latest value in a ref; a function of its own so a ref handed in as an option is not modified inside the hook body. */
function setLatest<T>(ref: { current: T }, value: T) {
  ref.current = value
}

export function useObjectDraft<TPanel>({
  panels,
  getPanelId,
  getState,
  save,
  delayMs,
  getSaveKey = getPanelId,
  saveMode = () => 'debounced',
  getChangeSignature = (_panel, state) => JSON.stringify(state),
  canAutosave = () => true,
  panelsRef,
  saveRef,
  timersRef,
}: UseObjectDraftOptions<TPanel>): ObjectDraftController<TPanel> {
  const localPanelsRef = useRef<TPanel[]>(panels)
  const localSaveRef = useRef(save)
  const localTimersRef = useRef<Record<string, ObjectAutosaveTimerEntry>>({})
  const immediateSignatureRef = useRef<Record<string, string>>({})
  /** Saves still resolving (an event-time save dispatches after the read-model client answers). */
  const pendingSavesRef = useRef(new Set<Promise<void>>())
  /** Per closing panel id: the change signature its late save before close was started with. */
  const lateCloseSaveSignaturesRef = useRef<Record<string, string>>({})
  const activePanelsRef = panelsRef ?? localPanelsRef
  const activeSaveRef = saveRef ?? localSaveRef
  const activeTimersRef = timersRef ?? localTimersRef
  /** The latest `canAutosave`: a pending timer asks it again when it fires (APP-4: deleted here since). */
  const canAutosaveRef = useRef(canAutosave)

  useLayoutEffect(() => {
    setLatest(activePanelsRef, panels)
    setLatest(activeSaveRef, save)
    setLatest(canAutosaveRef, canAutosave)
  }, [activePanelsRef, activeSaveRef, canAutosave, panels, save])

  const clearAutosaveTimers = useCallback((ids: Iterable<string>) => {
    const list = [...ids]
    clearAutosaveTimerEntries(activeTimersRef, immediateSignatureRef, list)
    for (const id of list) delete lateCloseSaveSignaturesRef.current[id]
  }, [activeTimersRef])

  /** Runs the panel's save and tracks it until it is dispatched; returns the save's own result. */
  const runSave = useCallback((panel: TPanel) => {
    const result = activeSaveRef.current(panel)
    if (isPromiseLike(result)) {
      const pending = (async () => {
        try {
          await Promise.resolve(result)
        } catch {
          // best-effort: a failed panel save still settles its tracker and the caller keeps the rejection
        }
      })()
      pendingSavesRef.current.add(pending)
      void (async () => {
        try {
          await pending
        } catch {
          // best-effort: removing a settled panel save from the tracker
        }
        return pendingSavesRef.current.delete(pending)
      })()
    }
    return result
  }, [activeSaveRef])

  const saveNow = useCallback((panel: TPanel) => {
    return runSave(panel)
  }, [runSave])

  const saveAllDirty = useCallback(async () => {
    const clearedIds: string[] = []
    const savedKeys = new Set<string>()
    // Typing an editor has not committed yet goes into the drafts first. Those drafts changed
    // only now, so the rendered editor state does not show them dirty yet: they save anyway.
    const panels = activePanelsRef.current
    const flushed = flushPendingEditorCommits(panels.map((panel) => getSaveKey(panel)))
    for (const panel of panels) {
      if (!canAutosave(panel)) continue
      const state = getState(panel)
      if (!(state.dirty || flushed.has(getSaveKey(panel))) || !state.valid) continue
      const panelId = getPanelId(panel)
      const saveKey = getSaveKey(panel)
      clearedIds.push(panelId)
      if (savedKeys.has(saveKey)) continue
      savedKeys.add(saveKey)
      runSave(panel)
    }
    clearAutosaveTimers(clearedIds)
    // And every save started outside this controller (an explicit Save, a transcript save, a
    // debounced notebook or LAN store save, started now): pendingSaves.ts.
    startScheduledSaves()
    await Promise.all([...pendingSavesRef.current, pendingSavesSettled()])
  }, [activePanelsRef, canAutosave, clearAutosaveTimers, getPanelId, getSaveKey, getState, runSave])

  const unsavablePanels = useCallback(() => activePanelsRef.current.filter((panel) => {
    if (!canAutosave(panel)) return false
    const state = getState(panel)
    return state.dirty && !state.valid
  }), [activePanelsRef, canAutosave, getState])

  const saveBeforeClose = useCallback((panel: TPanel, settle?: (saved: unknown) => unknown) => {
    // The closing panel's editor commits its typing before the save (and before the close
    // discards the drafts, so its unmount has nothing left to turn into an orphan draft).
    const flushed = flushPendingEditorCommits([getSaveKey(panel)])
    const state = getState(panel)
    if (!((state.dirty || flushed.size > 0) && state.valid && canAutosave(panel))) return undefined
    // A close held open by its late save closes again once that save is written, saving first
    // so an edit typed meanwhile is kept (W6a). The same state again is the one just written:
    // it can still read dirty until the saved record renders, and saving it again would hold
    // the panel open again, forever (a microtask-only loop that starved the test runner).
    const panelId = getPanelId(panel)
    const signature = getChangeSignature(panel, state)
    if (flushed.size === 0 && lateCloseSaveSignaturesRef.current[panelId] === signature) return undefined
    const result = runSave(panel)
    if (!isPromiseLike(result)) return result
    lateCloseSaveSignaturesRef.current[panelId] = signature
    const settled = settle ? (async () => {
      return settle(await Promise.resolve(result))
    })() : Promise.resolve(result)
    return settled.catch((error: unknown) => {
      // Nothing was written: this state must save again, never pass as the one just written.
      if (lateCloseSaveSignaturesRef.current[panelId] === signature) delete lateCloseSaveSignaturesRef.current[panelId]
      throw error
    })
  }, [canAutosave, getChangeSignature, getPanelId, getSaveKey, getState, runSave])

  useEffect(() => {
    const timers = activeTimersRef.current
    const openPanelIds = new Set(panels.map((panel) => getPanelId(panel)))
    for (const [panelId, entry] of Object.entries(timers)) {
      if (!openPanelIds.has(panelId)) {
        clearAutosaveTimer(entry)
        delete timers[panelId]
        delete immediateSignatureRef.current[panelId]
      }
    }

    for (const panel of panels) {
      const panelId = getPanelId(panel)
      const state = getState(panel)
      if (state.dirty && state.valid && canAutosave(panel)) {
        const mode = saveMode(panel, state)
        if (mode === 'immediate') {
          const signature = getChangeSignature(panel, state)
          if (timers[panelId] && timers[panelId].signature !== signature) {
            clearAutosaveTimer(timers[panelId])
            delete timers[panelId]
          }
          if (timers[panelId]) continue
          if (immediateSignatureRef.current[panelId] === signature) continue
          immediateSignatureRef.current[panelId] = signature
          timers[panelId] = {
            signature,
            frame: true,
            timer: requestFrame(() => {
              delete activeTimersRef.current[panelId]
              const latestPanel = activePanelsRef.current.find((item) => getPanelId(item) === panelId) ?? panel
              if (canAutosaveRef.current(latestPanel)) runSave(latestPanel)
            }),
          }
          continue
        }
        delete immediateSignatureRef.current[panelId]
        if (mode === 'debounced') {
          const signature = getChangeSignature(panel, state)
          if (timers[panelId] && timers[panelId].signature !== signature) {
            clearAutosaveTimer(timers[panelId])
            delete timers[panelId]
          }
          if (!timers[panelId]) {
            timers[panelId] = {
              signature,
              timer: window.setTimeout(() => {
                delete activeTimersRef.current[panelId]
                const latestPanel = activePanelsRef.current.find((item) => getPanelId(item) === panelId) ?? panel
                if (canAutosaveRef.current(latestPanel)) runSave(latestPanel)
              }, delayMs()),
            }
          }
        }
      } else if (timers[panelId]) {
        clearAutosaveTimer(timers[panelId])
        delete timers[panelId]
        delete immediateSignatureRef.current[panelId]
      } else {
        delete immediateSignatureRef.current[panelId]
      }
    }
  })

  useEffect(() => {
    return () => {
      for (const entry of Object.values(activeTimersRef.current)) clearAutosaveTimer(entry)
      activeTimersRef.current = {}
    }
  }, [activeTimersRef])

  return { clearAutosaveTimers, saveAllDirty, saveBeforeClose, saveNow, unsavablePanels }
}
