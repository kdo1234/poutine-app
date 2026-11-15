import { useEffect, useRef, type MutableRefObject } from 'react'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { modelForLocalSettings } from '../services/ai'
import { persistedTabCount } from './appState'
import { installInstantTooltips } from './instantTooltips'
import { corePlatformApi } from '../platform/platformApi'
import { savedWindowSessionFromTabLayout } from '../platform/vaultIdentity'
import { rendererFlushSucceeded } from '../domain/vaultFlush'
import { shouldStopTranscriptionForFlushReason } from './transcriptionFlushPolicy'
import { lockInputForQuit, locksInputForFlushReason, releaseQuitInputLock } from './quitInputLock'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { flushedEvent, flushListenerReadyEvent, flushRequestEvent, quitCancelledEvent, reportsUnsavableForFlushReason } from '../platform/unsavedFlushBridge'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { logRuntimeError, poutineRuntimeLogger } from '../services/logger'
import { type AppSettingsPatchTracker, queueAppSettingsPatch } from '../services/appSettingsPatch'
import type { ModelConfig } from '../domain/types'
import type { PersistedTabLayout, WorkspacePanel } from './types'
import type { PoutineAppCommand } from '../platform/appCommandTypes'
import { subscribeAppCommandRequests } from '../platform/appCommandRequests'
import { shouldRunAppCommand } from './appKeyHandler'
import { reportUiPromiseFailure } from './appNoticeStore'
import type { FlushUnsavedDataOptions } from './vaultSwitchGuard'

export interface UseAppShellSideEffectsDeps {
  // boot + stale cleanup
  expandedWorkspacePanelId: string
  workspacePanels: WorkspacePanel[]
  setExpandedWorkspacePanelId: (id: string) => void

  // app command listener
  runAppCommand: (command: PoutineAppCommand) => Promise<void> | void
  flushUnsavedData: (reason: string, options?: FlushUnsavedDataOptions) => Promise<unknown> | void

  // settings autosave
  vaultSettingsDirty: boolean
  settingsAutosaveKey: string
  workspaceReady: boolean
  /** Resolves false when the save failed (its error is shown); the autosave then waits for the next edit. */
  saveSystemPromptSetting: () => Promise<boolean | void> | boolean | void

  // app-settings persistence
  appSettingsLoadedRef: MutableRefObject<boolean>
  appSettingsPatchTracker: AppSettingsPatchTracker
  tabLayoutPersistenceReady: boolean
  theme: string
  layoutDensity: string
  fontScalePercent: number
  selectedModel: ModelConfig
  ollamaBaseUrl: string
  embeddingModel: string
  transcriptBackend: string
  transcriptLanguage: string
  transcriptOnDeviceOnly: boolean
  notificationsEnabled: boolean
  lockEnabled: boolean
  lockTimeout: string
  vaultPath: string
  windowId: string
  vaultId: string

  // tab-layout persistence + power events
  currentWorkspaceTabLayout: () => PersistedTabLayout
  // these are listed only to keep the effect's dependency array stable
  activeRightWorkspaceTabIds: string[]
  activeWorkspaceTabId: string
  rightWorkspaceTabGroups: string[][]
  workspaceGroupShares: number[]
  workspaceSplitPercent: number
  /** Saved with the tab layout (Y7) while `sidebarSaved`; an iPad compact window's forced collapse is not. */
  sidebarWidth: number
  sidebarCollapsed: boolean
  sidebarSaved: boolean
}

/**
 * Owns the boot + persistence + housekeeping effects relocated from AppShell
 * during wave 10. Each effect's dependency array is preserved verbatim.
 */
export function useAppShellSideEffects(d: UseAppShellSideEffectsDeps) {
  const latestSettingsSaveRef = useRef(d.saveSystemPromptSetting)
  const settingsSaveInFlightRef = useRef(false)
  const pendingSettingsAutosaveKeyRef = useRef('')
  const failedSettingsAutosaveKeyRef = useRef<string | null>(null)
  const tabLayoutPersistenceDiagnosticKeyRef = useRef('')
  const {
    activeRightWorkspaceTabIds,
    activeWorkspaceTabId,
    appSettingsLoadedRef,
    appSettingsPatchTracker,
    currentWorkspaceTabLayout,
    expandedWorkspacePanelId,
    flushUnsavedData,
    fontScalePercent,
    layoutDensity,
    lockEnabled,
    lockTimeout,
    notificationsEnabled,
    embeddingModel,
    ollamaBaseUrl,
    rightWorkspaceTabGroups,
    runAppCommand,
    saveSystemPromptSetting,
    selectedModel,
    setExpandedWorkspacePanelId,
    settingsAutosaveKey,
    tabLayoutPersistenceReady,
    theme,
    transcriptBackend,
    transcriptLanguage,
    transcriptOnDeviceOnly,
    vaultId,
    vaultPath,
    vaultSettingsDirty,
    windowId,
    workspaceGroupShares,
    workspacePanels,
    workspaceReady,
    workspaceSplitPercent,
    sidebarWidth,
    sidebarCollapsed,
    sidebarSaved,
  } = d

  useEffect(() => {
    latestSettingsSaveRef.current = saveSystemPromptSetting
  }, [saveSystemPromptSetting])

  // Install instant-tooltip handler (boot-time, install-once).
  useEffect(() => installInstantTooltips(), [])

  // Stale-panel cleanup: clear expandedWorkspacePanelId if the panel is gone.
  useEffect(() => {
    if (!expandedWorkspacePanelId) return
    if (!workspacePanels.some((panel) => panel.id === expandedWorkspacePanelId)) setExpandedWorkspacePanelId('')
  }, [expandedWorkspacePanelId, workspacePanels, setExpandedWorkspacePanelId])

  // An expanded panel hides every other panel and the tab strips, so opening or activating
  // another panel (sidebar, command, link) leaves expanded mode; otherwise the new panel
  // opened invisibly behind it (random UI walk, desktop seed 1). Expanding a panel does not
  // activate a different one, so it is not undone here.
  const previousActiveTabIdsRef = useRef<string[]>([])
  useEffect(() => {
    const active = [activeWorkspaceTabId, ...activeRightWorkspaceTabIds].filter(Boolean)
    const previous = previousActiveTabIdsRef.current
    previousActiveTabIdsRef.current = active
    if (!expandedWorkspacePanelId) return
    const newlyActive = active.filter((id) => !previous.includes(id))
    if (newlyActive.some((id) => id !== expandedWorkspacePanelId)) setExpandedWorkspacePanelId('')
  }, [activeWorkspaceTabId, activeRightWorkspaceTabIds, expandedWorkspacePanelId, setExpandedWorkspacePanelId])

  // App-command listener: subscribed once per page, calling the latest runAppCommand. Each
  // subscription tells main the page is ready (`app:command-listener-ready`), and main reads
  // the Mac share folder on it, so re-subscribing on every render re-read the folder per render.
  const runAppCommandRef = useRef(runAppCommand)
  useEffect(() => {
    runAppCommandRef.current = runAppCommand
  })
  useEffect(() => {
    const unsubscribe = window.poutine?.onAppCommand?.((command) => {
      if (!shouldRunAppCommand(command)) return
      void runAppCommandRef.current(command)
    })
    // Panel requests (N1 note editor bottom toolbar: new note, quick capture).
    const unsubscribeRequests = subscribeAppCommandRequests((command) => {
      void runAppCommandRef.current(command)
    })
    return () => {
      unsubscribe?.()
      unsubscribeRequests()
    }
  }, [])

  // Loss-boundary checkpoints. These events are intentionally broad: Electron
  // close/quit, browser dev reload, Capacitor backgrounding, page discard, and
  // native iOS lifecycle events all converge here.
  useEffect(() => {
    // Concurrent lifecycle events share one in-flight flush, except that a
    // recording-stopping reason (e.g. iOS willTerminate) must not be
    // swallowed by an in-flight flush-only reason (e.g. visibilitychange), and the
    // quit's flush runs afresh: one in flight read the drafts before edits stopped.
    let pendingFlush: { promise: Promise<boolean>; stopsTranscription: boolean } | null = null
    const flush = (reason: string): Promise<boolean> => {
      const stopsTranscription = shouldStopTranscriptionForFlushReason(reason)
      const shareable = !locksInputForFlushReason(reason) && (pendingFlush?.stopsTranscription === true || !stopsTranscription)
      if (pendingFlush && shareable) return pendingFlush.promise
      const run = async () => {
        try {
          const report = await Promise.resolve((reportsUnsavableForFlushReason(reason) ? flushUnsavedData(reason, { reportUnsavable: true }) : flushUnsavedData(reason)))
          return rendererFlushSucceeded(report)
        } catch (error) {
          logRuntimeError('vault.flush_failed', error)
          return false
        }
      }
      const entry = {
        stopsTranscription,
        promise: (pendingFlush ? (async () => {
          // best-effort: a failed flush is already false and must not block the next
          await pendingFlush.promise.catch(() => false)
          return run()
        })() : run())
          .finally(() => {
            if (pendingFlush === entry) pendingFlush = null
          }),
      }
      pendingFlush = entry
      return entry.promise
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      void flush('beforeunload')
      event.preventDefault()
      event.returnValue = ''
    }
    const pageHide = () => { void flush('pagehide') }
    const visibilityChange = () => {
      if (document.visibilityState === 'hidden') void flush('visibilitychange:hidden')
    }
    const freeze = () => { void flush('freeze') }
    const checkpoint = (event: Event) => {
      const detail = (event as CustomEvent<{ reason?: string }>).detail
      void flush(detail?.reason ? `native:${detail.reason}` : 'native:checkpoint')
    }
    const flushRequest = (event: Event) => {
      // Taken: preload keeps a quit request no listener took and sends it again on ready.
      event.preventDefault()
      const detail = (event as CustomEvent<{ requestId?: string; reason?: string }>).detail
      const flushed = (ok: boolean) => {
        dispatchTypedEvent(flushedEvent, window, { detail: { requestId: detail?.requestId, ok } })
      }
      const reason = detail?.reason ?? 'main-process-request'
      // The quit's flush is the last one: edits stop before it reads the drafts.
      if (locksInputForFlushReason(reason)) lockInputForQuit()
      void (async () => {
        const pending = flush(reason)
        let value: Awaited<typeof pending>
        try {
          value = await pending
        } catch (error: unknown) {
          reportUiPromiseFailure(error)
          flushed(false)
          return
        }
        return flushed(value)
      })()
    }

    window.addEventListener('beforeunload', beforeUnload)
    window.addEventListener('pagehide', pageHide)
    window.addEventListener('freeze', freeze)
    window.addEventListener('poutineAppCheckpoint', checkpoint)
    window.addEventListener(flushRequestEvent, flushRequest)
    window.addEventListener(quitCancelledEvent, releaseQuitInputLock)
    document.addEventListener('visibilitychange', visibilityChange)
    // A window still loading when the quit started missed its flush request: preload sends it now.
    window.dispatchEvent(new Event(flushListenerReadyEvent))
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      window.removeEventListener('pagehide', pageHide)
      window.removeEventListener('freeze', freeze)
      window.removeEventListener('poutineAppCheckpoint', checkpoint)
      window.removeEventListener(flushRequestEvent, flushRequest)
      window.removeEventListener(quitCancelledEvent, releaseQuitInputLock)
      document.removeEventListener('visibilitychange', visibilityChange)
    }
  }, [flushUnsavedData])

  // Auto-save settings whenever they change (no save button, no delay). One save per change:
  // a save that fails is not retried for the same drafts (a re-render, a vault reload or a
  // workspaceReady flip must not loop); the draft stays, the error is shown, and the next
  // edit (a new key) saves again.
  useEffect(() => {
    // An invalid current-user draft blocks only its own field: the save still writes the others (ST4).
    if (!vaultSettingsDirty || !workspaceReady) return
    if (settingsAutosaveKey === failedSettingsAutosaveKeyRef.current) return
    pendingSettingsAutosaveKeyRef.current = settingsAutosaveKey
    if (settingsSaveInFlightRef.current) return
    settingsSaveInFlightRef.current = true

    const drainSettingsSaves = async () => {
      let lastSavedKey = ''
      try {
        while (pendingSettingsAutosaveKeyRef.current && pendingSettingsAutosaveKeyRef.current !== lastSavedKey) {
          const keyToSave = pendingSettingsAutosaveKeyRef.current
          let saved = false
          try {
            saved = (await latestSettingsSaveRef.current()) !== false
          } catch (error) {
            poutineRuntimeLogger.exception('settings.autosave_failed', error, {})
          }
          if (!saved) {
            failedSettingsAutosaveKeyRef.current = keyToSave
            if (pendingSettingsAutosaveKeyRef.current === keyToSave) break
            continue
          }
          failedSettingsAutosaveKeyRef.current = null
          lastSavedKey = keyToSave
        }
      } finally {
        settingsSaveInFlightRef.current = false
      }
    }

    void drainSettingsSaves()
  }, [vaultSettingsDirty, settingsAutosaveKey, workspaceReady])

  // App-settings persistence: theme / model / transcript / notifications / vaultPath.
  useEffect(() => {
    if (!tabLayoutPersistenceReady || !appSettingsLoadedRef.current) return
    const values: Record<string, unknown> = {
      theme,
      layoutDensity,
      fontScalePercent,
      selectedModel: modelForLocalSettings(selectedModel, ollamaBaseUrl),
      ollamaBaseUrl,
      embeddingModel,
      transcriptBackend,
      transcriptLanguage,
      transcriptOnDeviceOnly,
      notificationsEnabled,
      lockEnabled,
      lockTimeout,
    }
    if (vaultPath !== noVaultSelectedLabel) values.vaultPath = vaultPath
    // Only the keys this window changed (ST1): another window's edits are never sent back stale.
    queueAppSettingsPatch(appSettingsPatchTracker.changed(values))
  }, [embeddingModel, fontScalePercent, layoutDensity, lockEnabled, lockTimeout, notificationsEnabled, ollamaBaseUrl, selectedModel, tabLayoutPersistenceReady, theme, transcriptBackend, transcriptLanguage, transcriptOnDeviceOnly, vaultPath, appSettingsLoadedRef, appSettingsPatchTracker])

  // Tab-layout persistence: writes the current saved window session when the layout changes.
  useEffect(() => {
    if (!tabLayoutPersistenceReady || !windowId) return
    const tabLayout = currentWorkspaceTabLayout()
    const tabCount = persistedTabCount(tabLayout)
    if (!workspaceReady) {
      const diagnosticKey = `skip:not-ready:${windowId}:${tabCount}:${workspacePanels.length}`
      if (tabLayoutPersistenceDiagnosticKeyRef.current !== diagnosticKey) {
        tabLayoutPersistenceDiagnosticKeyRef.current = diagnosticKey
        recordRuntimeDiagnostic({
          category: 'tabs',
          event: 'tab_layout_persist_skipped',
          details: {
            reasonCode: 'workspace_not_ready',
            windowId,
            vaultId,
            tabCount,
            workspacePanelCount: workspacePanels.length,
          },
        })
      }
      return
    }
    const session = savedWindowSessionFromTabLayout({
      id: windowId,
      vaultId,
      tabLayout,
    })
    const diagnosticKey = `persist:${windowId}:${tabCount}:${session.groups.length}:${activeWorkspaceTabId}:${activeRightWorkspaceTabIds.join(',')}`
    if (tabLayoutPersistenceDiagnosticKeyRef.current !== diagnosticKey) {
      tabLayoutPersistenceDiagnosticKeyRef.current = diagnosticKey
      recordRuntimeDiagnostic({
        category: 'tabs',
        event: 'tab_layout_persist',
        details: {
          windowId,
          vaultId,
          tabCount,
          groupCount: session.groups.length,
          workspacePanelCount: workspacePanels.length,
          activeWorkspaceTabId,
          activeRightWorkspaceTabIds,
        },
      })
    }
    void corePlatformApi()?.saveWindowTabLayout({
      sessionId: windowId,
      vaultId,
      layout: tabLayout,
      ...(sidebarSaved ? { sidebar: { width: sidebarWidth, collapsed: sidebarCollapsed } } : {}),
    }).catch((error: unknown) => logRuntimeError('window.tab_layout_save_failed', error))
  }, [activeRightWorkspaceTabIds, activeWorkspaceTabId, rightWorkspaceTabGroups, tabLayoutPersistenceReady, vaultId, windowId, workspaceGroupShares, workspacePanels, workspaceReady, workspaceSplitPercent, currentWorkspaceTabLayout, sidebarCollapsed, sidebarSaved, sidebarWidth])

  // Power event listener: logs power events, and checkpoints the app on suspend.
  useEffect(() => {
    if (!tabLayoutPersistenceReady) return undefined
    return window.poutine?.onPowerEvent?.((event) => {
      const tabLayout = currentWorkspaceTabLayout()
      void window.poutine?.appendPowerLog?.({
        ...event,
        source: 'renderer',
        tabLayout,
      })?.catch((error) => poutineRuntimeLogger.exception('power_event.log_failed', error, { eventType: event.type }))
      if (event.type === 'suspend') dispatchTypedEvent('poutineAppCheckpoint', window, { detail: { reason: 'macos-suspend' } })
    })
  }, [activeRightWorkspaceTabIds, activeWorkspaceTabId, rightWorkspaceTabGroups, selectedModel, tabLayoutPersistenceReady, theme, transcriptBackend, transcriptLanguage, vaultPath, workspaceGroupShares, workspacePanels, workspaceSplitPercent, currentWorkspaceTabLayout, flushUnsavedData])

  // Scroll active workspace tab into view whenever tab state changes.
  useEffect(() => {
    const activeTabs = document.querySelectorAll<HTMLElement>('.workspace-tab[data-active="true"]')
    activeTabs.forEach((tab) => {
      if (typeof tab.scrollIntoView === 'function') tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }, [activeRightWorkspaceTabIds, activeWorkspaceTabId, rightWorkspaceTabGroups, workspacePanels])

  // No Ollama warmup here: opening a vault must not load a (possibly
  // multi-GB) model. The model loads on the first explicit AI request.
}
