import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { useVaultConfigFileErrors } from './appNoticeStore'
import { panelArg, recordForPanel as recordForPanelOf } from './kindHooks/kindPanelArgs'
import type { PanelArgContext, RecordForPanel } from './objectStateHelperDeps'
import { useAppSetting } from './useAppSetting'
import { lanOllamaEnabledStore } from '../services/appPreferenceStores'
import {
  useAppShellForwardRefs, useAppSettingsBoot, useAppShellSideEffects, usePoutineTestBridge,
  useAppShellLocalState, useCalendarMemos, currentUserDraftState, vaultSettingsDirty,
  useAiTaskHelpersWithRefs, useResetViewState,
  useWorkspacePanelAutosave, useAppNoticeWorkspaceOwners, useDeviceAppMode,
} from './appShellHooks'
import { useLockState } from './useLockState'
import { AppLockScreen } from '../components/AppLockScreen'
import { QuickCaptureLauncher } from '../components/quickCapture/QuickCaptureLauncher'
import '@mdxeditor/editor/style.css'
import '../App.css'
import { flatByKind } from '../domain/flatByKind'
import { createKindObject } from './kindHooks/kindHooks'
import { makeKindActionForwarders } from './kindHooks/kindActionForwarders'
import { createInlineQuickAddTask } from './inlineQuickAddTask'
import type { ModelConfig, ObjectKind, TranscriptRecord, WorkspaceObject } from '../domain/types'
import type { TranscriptSaveOverrides } from './kindHooks/kindSaveHooks'
import { AppAction, appActionForCommandId } from './appActions'
import { kindPanelOpeners } from './kindPanelOpeners'
import { useIosNavigationLinks, type UseIosNavigationLinksDeps } from './useIosNavigationLinks'
import { modelForLocalSettings, modelSelectKey, modelWithEffectiveOllamaBaseUrl } from '../services/ai'
import { modelOptionLabel as computeModelOptionLabel, modelAvailabilityError as computeModelAvailabilityError, modelUsageLabel } from '../domain/modelAvailability'
import { saveCurrentUserForVault } from '../services/vaultIdentityService'
import { macShareSidebarAction } from '../components/useBrowserExtension'
import { vaultSettingsKeyFor } from '../services/vaultSettings'
import {
  useGitHistoryState, useObjectHistory, useWorkspaceSplitResize, useObjectFieldRenderers,
  useObjectEditorChrome, useDocsLoader, useNotifications, useModelInvocations,
  useSqlQuery, useTheme, useNoteActiveChatOllamaModel, useOllamaInventory, useRemoteOllamaModels, useChatContext, useContextMenus, useListFilters,
  useCalendarView, useMlxModels, useBrowserExtension, useDockList, useWindowChrome,
  type ActiveChatPanelDeps, type WorkspacePanelOutletDeps,
} from '../components/appShellHooks'
import { nextChatId } from '../services/chatVault'
import { listPersonSummariesFromReadModel, personSummaryForIdFromReadModel } from './personReferenceReadModel'
import { usePersonMergeConvergence } from './usePersonMergeConvergence'
import { flushVaultWritesBeforeSync, subscribeLanSyncEvents } from './lanSyncAdapter'
import { useLanNativeSyncBoot } from './useLanNativeSyncBoot'
import { useConsents } from './useConsents'
import { useVaultWindowTitle } from './useVaultWindowTitle'
import { useRemoteSyncBoot } from './useRemoteSyncBoot'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { linkedObjectsForChat, updateLinkedObjectText } from './chatLinkedObjectActions'
import { makeTaskMenuActions } from './taskMenuActions'
import { recordDeleteOperation, undoLastDeleteOperation, watchDeletedObjectUndoVault, type DeleteUndoDeps } from './objectDeleteUndoActions'
import { appDeletePorts } from './deleteOperationRunnerDeps'
import type { DeleteOperationEntry } from './objectDeleteOperation'
import { scopedVaultReindexDeps } from './appVaultWriteCoordinator'
import { useEditUndoMenuState } from './useEditUndoMenuState'

import { useLazyTaskEval } from './lazyTaskEval'
import { useAssistantChat } from './useAssistantChat'
import { useTranscription } from './useTranscription'
import { catalogOllamaChatModels, remotePickerModels } from '../config/appConfig'
import {
  persistableTabLayout,
  effectiveFontScale,
  normalizeWorkspaceGroupShares,
  tabGroupCountForLayout,
} from './appState'
import {
  sidebarUtilityRows,
  sidebarWorkspaceSectionMeta,
  sidebarPrimaryItems as sidebarPrimaryItemsFn,
  sidebarSettingsItem as sidebarSettingsItemFn,
  type SidebarNewActionId,
} from './sidebarRegistry'
import { buildCommandPaletteItems } from './commandPaletteModel'
import { commandPaletteBrowserHistoryItems, commandPaletteCreateActions, commandPaletteObjectRows, commandPaletteRecentRows, commandPaletteSemanticItems } from './commandPaletteSearch'
import { useBrowserPanelHostLifecycle } from './browserPanelLifecycle'
import { useEmbeddingIndexSync } from './useEmbeddingIndexSync'
import { semanticIndexNoticeLabel } from './backgroundEmbeddingPolicy'
import { makeRunAppCommand } from './appCommandRunner'
import { poutineCommandDefinitions } from './commandDefinitions'
import type {
  BackgroundJob,
  DockListItem,
  ObjectEditorState,
  PersistedTabLayout,
  WorkspaceOpenMode,
  WorkspacePanel,
  WorkspaceSection,
} from './types'
import {
  withoutRecordKey,
} from './appHelpers'
import {
  useModelConfig, useSession,
  useReferencesCore, useVaultSettings,
  useVaultRecordsCore, useVaultDraftsCore,
  useWorkspace,
} from './contexts'
import { getDeviceClass, isMobileDeviceClass, isIPadDeviceClass, isPhoneDeviceClass } from './deviceClass'
import { measuredWorkspaceWidth, useWorkspaceGroupCapacityFold, workspaceGroupCapacity } from './workspaceGroupCapacity'
import { useIPadCompactSidebar } from './ipadCompactSidebar'
import { canCreateVault, lanSyncBackgroundDriver, platformUiPolicy } from './platformPolicy'
import { useObjectDragAndDrop } from './useObjectDragAndDrop'
import { useInstallPowerDimRuntime } from './usePowerDim'
import { compareNotesByTaskSequence, compareTasksBySequence, sameTaskOrderContext, taskMatchesOrderContext } from '../domain/taskOrdering'
import { platformCapability, platformMethod } from '../platform/platformApi'
import { confirmNoteMerge, confirmPersonMerge, confirmTaskMerge } from './mergeConfirmations'
import { useMobileKeyboardInsets } from '../platform/mobileKeyboardInsets'
import {
  recordRuntimeBreadcrumb,
  recordRuntimeDiagnostic,
  setRuntimeDiagnosticsVaultRoot,
} from '../services/runtimeDiagnostics'

// === Post-inversion AppShell-only imports (merged in from previous AppShell.tsx) ===
import { applySavedTabLayoutWith } from './applySavedTabLayout'
import { useRuntimeErrorNotices } from './useRuntimeErrorNotices'
import type { ActionRegistry } from './actions/actionRegistry'
import { openObjectAction, registerObjectActions, registerObjectCreateAction, runObjectAction } from './actions/objectActions'
import { openChatAction, registerChatActions, registerChatCreateActions } from './actions/chatActions'
import { registerVaultActions } from './actions/vaultActions'
import { refreshOllamaAction, registerSettingsActions } from './actions/settingsActions'
import { lateShellCallbacks, registerShellActions, shellCallbacks } from './actions/shellActions'
import { type ReleaseClosingPanelsDeps, makeToggleExpandedPanel, closePanelsAction, registerPanelLifecycleActions, runPanelAction } from './panelLifecycle'
import {
  makeRetargetEvalPanel, makeCloseWorkspacePanels,
  useQuickEntryQueue, setupWorkspaceObjectMutationCoordinator,
  buildRecordOrchestratorsFromFlat, buildRecordActions,
  buildWorkspacePanelOutletDepsFromFlat, buildAppShellChromeProps,
  noteFromChatMessageClip,
  makeCrud,
  copyText, showDeleteBlocked,
  isObjectContextMenuTarget as isObjectContextMenuTargetFn,
  buildWorkspaceTabsDeps, buildWorkspaceOverlayMenusDeps,
  makeToggleAppMode,
  type RawPanelActionDeps, makeFocusedPanelCommands,
  makeOpenCloseTabsMenu,
} from './appShellFactories'
import { makeAppShellComposites, bindAppShellComposeRefs, type AppShellComposites } from './makeAppShellComposites'
import { useProjectTreeCollapsed } from './useProjectTreeCollapsed'
import { vaultRecordDisplayName } from '../platform/vaultIdentity'
import { mobileNavigationItems } from './mobileNavigationRegistry'
import { useIOSNativeChrome } from './useIOSNativeChrome'
import { AppShellChrome } from './AppShellChrome'
import { computeAvailableModels } from './availableModels'
import { useModelReadinessReason } from './useModelReadiness'
import { useWorkspaceTabMutators } from './useWorkspaceTabMutators'
import { useMountedVaultBoot } from './useVaultBoot'
import { useNativePaperEditorEvents } from './useNativePaperEditorEvents'
import { useMountedVaultRuntimesStore } from './useMountedVaultRuntimesStore'
import { MountedVaultRuntimesInnerProvider } from './contexts/MountedVaultRuntimesHooks'
import { MountedVaultsProvider } from './contexts/MountedVaultsContext'
import { useMountedVaultsController } from './useMountedVaultsController'
import { resolveReadModelView, useAppShellReadModel, writeFollowUpReader } from './useAppShellReadModel'
import { labelCommandPaletteRead } from './vaultRowScope'
import { mergedListRows, useMergedMainLists } from './useMergedMainLists'
import { useMergedListPaging } from './useMergedListPaging'
import { useListVaultControls } from './useListVaultControls'
import { usePhonePanelNavigation } from './usePhonePanelNavigation'
import { useVaultBackgroundServices } from './useVaultBackgroundServices'
import { useSandboxAgentBridge } from './useSandboxAgentBridge'
import { discardWorkspacePanelDrafts as discardWorkspacePanelDraftsHelper } from './discardWorkspacePanelDrafts'
import { openSidebarListTabMenu as openSidebarListTabMenuHelper } from './openSidebarListTabMenu'
import { requestCameraSource } from './cameraSourceRequest'
import { useReferenceHelpers } from './useReferenceHelpers'
import { useDerivedFilteredLists } from './useDerivedFilteredLists'
import { useWorkspaceStartupChrome } from './useWorkspaceStartupChrome'
import { dirtyBaseChangesForIncomingObjects, incomingObjectHasDirtyDraft } from './dirtyBaseTracking'
import { adoptDiskBasesForCleanObjects } from '../services/vaultObjectBaseRevisions'
import { markSaveConflictsAsDirtyBaseChanged, useVaultSaveConflictSurface } from './useVaultSaveConflictSurface'
import { preferInAppVersionOnNextSave, reloadObjectFromDisk } from '../services/vaultSaveBoundary'
import { createAppVaultWriteCoordinator } from './appVaultWriteCoordinator'
import {
  saveWorkspacePanelDraft as saveWorkspacePanelDraftHelper,
  stateForWorkspacePanel as stateForWorkspacePanelHelper, type StateForWorkspacePanelDeps, isUnsavedDraftObjectPanel,
} from './workspacePanelDraft'
import { objectPanelObjectId } from '../platform/objectPanelIdentity'
import { workspaceObjectKindFromId } from '../domain/objectReferenceLinks'
import { isActiveBackgroundJob, openBackgroundJobTab as openBackgroundJobTabHelper } from './workspaceTabActions'
import { usePanelMenuActions } from './panelMenuRegistry'
import { MenuActionRegistryProvider } from '../menu/menuActionRegistry'
import { useDueCards } from './useDueCards'
import { useLocalDateKey } from './useLocalDateKey'
import { loadSettledReferrerObjects, settleWritesForReferrers } from './objectReferrerObjects'
import { makeLearnObjectLookups } from './learnObjectLookups'
import { chatContextRecordLookup, chatContextRecordResolver } from './chatContextRecords'
import { useReadModelReferenceServices } from './useReadModelReferenceServices'
import { makeReferencedObjectLoader } from './referencedObjectLoader'
import { quickAddTagSearch } from './quickAddTagSearch'
import { createInlineQuickAddNote } from './inlineQuickAddNote'
import { quickAddTriggerKind } from '../domain/quickAddChips'
import { referenceDraftValueId } from '../domain/referenceDraft'
import type { QuickAddDictation } from '../components/QuickAddField'
import { appErrorDetailEntry } from '../services/vaultFileErrorMessage'

const currentUserSettingsField: ObjectFieldSchema = {
  key: 'currentUserId', label: 'Current User', type: 'id',
  references: 'person', idPrefix: 'person',
  ui: { control: 'reference', order: 0 },
}

export function AppShellInner() {
  const mc = useModelConfig()
  const { selectedModel, setSelectedModel, ollamaBaseUrl, setOllamaBaseUrl, embeddingModel, setEmbeddingModel, transcriptBackend, setTranscriptBackend, transcriptLanguage, setTranscriptLanguage, transcriptOnDeviceOnly, setTranscriptOnDeviceOnly } = mc
  const sx = useSession()
  const { session, setSession, windowId, setWindowId, vaultId, setVaultId, vaultRegistry, setVaultRegistry, currentUserDraft, setCurrentUserDraft, systemPromptDraft, setSystemPromptDraft } = sx
  const systemPromptDraftRef = useRef(systemPromptDraft)
  systemPromptDraftRef.current = systemPromptDraft
  const { projectTreeCollapsed, toggleProjectTreeCollapsed } = useProjectTreeCollapsed(vaultId)
  const vs = useVaultSettings()
  const { vaultPath, vaultSettings, setVaultSettings, workspaceReady, setWorkspaceReady, showAppError, resolveAppErrors } = vs
  const vaultConfigFileErrors = useVaultConfigFileErrors()
  const fr = useAppShellForwardRefs()
  const local = useAppShellLocalState()
  const ws = useWorkspace()
  const vaultRecords = useVaultRecordsCore()
  const refs = useReferencesCore()
  const drafts = useVaultDraftsCore()
  const cm = useContextMenus()
  const brExt = useBrowserExtension({ showAppError })
  const effectiveSelectedModel = useMemo(() => modelWithEffectiveOllamaBaseUrl(selectedModel, ollamaBaseUrl), [ollamaBaseUrl, selectedModel])
  const setSelectedModelFromUi = useCallback((model: ModelConfig) => {
    setSelectedModel(modelForLocalSettings(model, ollamaBaseUrl))
  }, [ollamaBaseUrl, setSelectedModel])
  const mlx = useMlxModels({ selectedModel, setSelectedModel, selectedModelChangedBeforeSettingsLoadRef: local.selectedModelChangedBeforeSettingsLoadRef })
  const lf = useListFilters()
  const cv = useCalendarView()
  const themeBag = useTheme()
  const docsBag = useDocsLoader()
  const deviceClass = getDeviceClass()
  const platform = platformUiPolicy(deviceClass)
  useInstallPowerDimRuntime(platform.sidebar.showIPadPowerDimToggle)

  const { chooseReferenceDraftValue } = refs
  const { objectRepository, reindexStatus, setReindexStatus, confirmDelete, offerMoveProjectChildren, showServerConnectionError, relatedFilters, expandedTextareas, setExpandedTextareas } = ws
  const { records, byId, workspaceObjects, setWorkspaceObjects, persistedObjectIds, setPersistedObjectIds, persistedObjectIdsKnown, setPersistedObjectIdsKnown, isWorkspaceObjectPersisted } = vaultRecords
  const { objectFieldDrafts, setObjectFieldDrafts, objectFieldDraftsRef, draftField, draftFieldRef, patchDraft, patchDrafts, clearDraft, clearDraftField, setObjectSaveErrors, setObjectSaveAttempts, setObjectTouchedFields, markObjectFieldTouched, discardObjectEditState, pendingPeopleArrayPersonTargets, pendingSingleReferenceTargets, undoLastFieldChange, canUndoFieldChange } = drafts
  const { selectedObjectIds, setSelectedObjectIds, setMarkdownDraft, layoutDensity, setLayoutDensity, fontScalePercent, setFontScalePercent, systemTextScale, sidebarCollapsed, setSidebarCollapsed, sidebarWidth, setSidebarWidth, workspaceSplitPercent, setWorkspaceSplitPercent, workspaceGroupShares, setWorkspaceGroupShares, activeWorkspaceSection, setActiveWorkspaceSection, workspacePanels, setWorkspacePanels, activeWorkspaceTabId, setActiveWorkspaceTabId, rightWorkspaceTabGroups, setRightWorkspaceTabGroups, activeRightWorkspaceTabIds, setActiveRightWorkspaceTabIds, expandedWorkspacePanelId, setExpandedWorkspacePanelId, restoredChatPanelIds, setRestoredChatPanelIds, draggedWorkspaceTabId, setDraggedWorkspaceTabId, tabDropPreviewGroup, setTabDropPreviewGroup, commandPaletteOpen, setCommandPaletteOpen, recoveryMessage, setRecoveryMessage, focusedWorkspacePanelId, setFocusedWorkspacePanelId, openPanelMenu, setOpenPanelMenu, panelFindState, setPanelFindState, chatMessageScrollTargets, setChatMessageScrollTargets, settingsSavedMessage, setSettingsSavedMessage, phoneMenuOpen, setPhoneMenuOpen, objectAutosaveTimersRef, localObjectMergeHintsRef, workspacePanelsRef, rightWorkspaceTabGroupsRef, activeRightWorkspaceTabIdsRef, activeWorkspaceTabIdRef, focusedWorkspacePanelIdRef, workspaceTabsRef, workspaceTabGroupsRef, panelFindInputRefs, workspaceSplitResizeRef, workspaceTabPointerDragRef, openPanelMenuTimerRef, openPanelMenuPointerRef, suppressNextTabClickRef, selectedModelChangedBeforeSettingsLoadRef, transcriptBackendChangedBeforeSettingsLoadRef, transcriptLanguageChangedBeforeSettingsLoadRef, transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef, saveWorkspacePanelDraftRef, pairsPanelRef, jobsPanelRef, officialTaskExtractorConfig, setOfficialTaskExtractorConfig, officialTaskExtractorTomlDraft, setOfficialTaskExtractorTomlDraft, backgroundJobs, setBackgroundJobs } = local
  const { current: quickEntryRequest, waiting: quickEntryWaiting, enqueue: enqueueQuickEntryRequest, finish: finishQuickEntryRequest } = useQuickEntryQueue() // one at a time (quickEntryQueue.ts)
  const [deleteOperationEntries, setDeleteOperationEntries] = useState<DeleteOperationEntry[]>([])
  useEditUndoMenuState(deleteOperationEntries)
  const [linkedObjectsVisibleByChatId, setLinkedObjectsVisibleByChatId] = useState<Record<string, boolean>>({})
  const [dirtyDraftBaseChangedByObjectId, setDirtyDraftBaseChangedByObjectId] = useState<Record<string, boolean>>({})
  const deleteOperationEntriesRef = useRef<DeleteOperationEntry[]>([])
  /** The latest delete deps: the vault watch reads the ports when the vault changes, not on every render. */
  const deleteUndoDepsRef = useRef<() => DeleteUndoDeps>(() => { throw new Error('The delete deps are set during render.') })
  const { workspaceTabContextMenu, setWorkspaceTabContextMenu, objectContextMenu, setObjectContextMenu, objectChatMenu, setObjectChatMenu, idPopover, setIdPopover } = cm
  const {
    browserExtensionNotice, setBrowserExtensionNotice,
    browserExtensionStatus, setBrowserExtensionStatus,
    macShareExtensionStatus, setMacShareExtensionStatus,
    openBrowserExtensionInstaller, openBrowserExtensionTarget,
    openMacShareExtensionInstaller, openMacShareExtensionTarget,
  } = brExt
  const { mlxModels, downloadMlxModel, deleteMlxModel, cancelMlxDownload } = mlx
  const { workspaceSearch, setWorkspaceSearch, objectListFiltersByKind, globalSearchQuery, globalSearchFilters } = lf
  const { calendarFilters, updateCalendarFilter } = cv
  const { theme, setTheme, resolvedTheme, themeChangedBeforeSettingsLoadRef } = themeBag
  const { docs, activeDoc, setActiveDoc, docSearch, setDocSearch } = docsBag
  const workspaceObjectsRef = useRef<readonly typeof workspaceObjects[number][]>(workspaceObjects)
  const persistedObjectIdsRef = useRef<ReadonlySet<string>>(persistedObjectIds)
  workspaceObjectsRef.current = workspaceObjects
  persistedObjectIdsRef.current = persistedObjectIds
  const { editorStates, vaultOpsRef, kindActionsRef, retargetEvalPanelRef, retargetEvalPanel, openObjectContextMenuForTargets, openObjectLinkMenu, openObjectChatMenuForwarded, queryPersonToolForEval, taskEvalAssigneeContext, taskEvalPeopleToolContext, callOfficialTaskExtractor, workspacePanelTitleForwarded, saveObjectMutation, saveManyObjectMutations, publishLoadedWorkspaceObject, invalidateWorkspaceObject, discardUnsavedWorkspaceObject, nextTaskSequenceForContext, nextNoteSequenceForTask, tasksForOrderContext, notesForTaskInSequence } = fr

  const kindActions = makeKindActionForwarders(() => kindActionsRef.current)
  const transcriptDraftSave = (record: TranscriptRecord, overrides: TranscriptSaveOverrides | undefined) => kindActions.transcript.saveWith(record, overrides, undefined)
  const projectRemove = (projectId: string, options?: { confirm?: boolean }) => kindActions.project.removeObject(projectId, options)
  useRuntimeErrorNotices()

  useEffect(() => {
    setRuntimeDiagnosticsVaultRoot(vaultPath)
    recordRuntimeDiagnostic({
      category: 'vault',
      event: 'diagnostics_root_set',
      details: { vaultPath, workspaceReady },
    })
    return watchDeletedObjectUndoVault(vaultPath, workspaceReady, deleteUndoDepsRef.current().ports, () => deleteOperationEntriesRef.current, storeDeleteOperationEntries)
  }, [vaultPath, workspaceReady])

  useEffect(() => {
    const unsubscribe = platformMethod('onMemoryWarning')?.((event) => {
      recordRuntimeBreadcrumb({
        category: 'ios',
        event: 'memory_warning',
        at: event.at,
        details: {
          level: event.level,
          message: event.message,
          workspacePanels: workspacePanelsRef.current.length,
          activePanelId: focusedWorkspacePanelIdRef.current || activeWorkspaceTabIdRef.current,
        },
      })
    })
    return () => unsubscribe?.()
  }, [activeWorkspaceTabIdRef, focusedWorkspacePanelIdRef, workspacePanelsRef])

  const applySavedTabLayoutRef = useRef(applySavedTabLayout)
  const currentVaultRecord = vaultId ? vaultRegistry[vaultId] : undefined
  const { beginWorkspaceSplitResize, beginWorkspaceSplitMouseResize, beginWorkspaceSplitTouchResize } = useWorkspaceSplitResize({
    workspaceSplitPercent, windowId, vaultId, workspaceTabGroupsRef, workspaceSplitResizeRef,
    setWorkspaceGroupShares, setWorkspaceSplitPercent, currentWorkspaceTabLayout,
  })
  const gitHistory = useGitHistoryState(vaultPath, workspaceReady)
  const cacheWorkspaceObjects = useCallback((objects: readonly typeof workspaceObjects[number][]) => {
    for (const object of objects) {
      const kind = workspaceObjectKindFromId(object.id)
      if (kind) objectRepository['cacheObject'](kind, object)
    }
  }, [objectRepository])
  const vaultWriteCoordinator = useMemo(() => createAppVaultWriteCoordinator({
    vaultPath,
    setWorkspaceObjects,
    setPersistedObjectIds,
    localObjectMergeHintsRef,
    onIncomingWorkspaceObjects: cacheWorkspaceObjects, readModel: writeFollowUpReader(() => vaultId),
  }), [
    vaultId, vaultPath,
    setWorkspaceObjects,
    setPersistedObjectIds,
    localObjectMergeHintsRef,
    cacheWorkspaceObjects,
  ])

  // Multi-vault runtime (docs/multi-vault-session-design.md): the primary vault's
  // runtime, published into the window's mounted-vault session (the one owner).
  const primaryVaultRuntime = useMemo(() => ({
    vaultId,
    path: vaultPath,
    records: vaultRecords, writeCoordinator: vaultWriteCoordinator,
  }), [vaultRecords, vaultId, vaultPath, vaultWriteCoordinator])
  const mountedVaultRuntimes = useMountedVaultRuntimesStore(primaryVaultRuntime)
  // Multi-vault M2: the mount UI's controller; the read model's session view the main lists read.
  const mountedVaults = useMountedVaultsController({
    runtimes: mountedVaultRuntimes, windowId, vaultRegistry, setVaultRegistry, primaryReady: workspaceReady,
    // Read when a vault opens an object, after the composites are built.
    get navActions() { return comp.navActions }, runAppAction: (action) => comp.runAppAction(action),
  })
  const { reader: readModel, readModelView, sessionView, searchVaults } = useAppShellReadModel(mountedVaultRuntimes)
  const mergedListPaging = useMergedListPaging()
  const listVaults = useListVaultControls({ mountedVaults, primaryVaultId: mountedVaultRuntimes.primaryVaultId, sessionView, searchVaults, paging: mergedListPaging })

  // Late-bound holder for the composite — declared up-front so hoisted
  // function declarations below can reference it safely. Assigned after all
  // composite inputs are ready.
  let comp: AppShellComposites = undefined as unknown as AppShellComposites
  function clearOpenPanelMenuTimer() { return comp.clearOpenPanelMenuTimer() }
  function openSidebarTabMenu(...a: Parameters<AppShellComposites['openPanelMenuHandlers']['openSidebarTabMenu']>) { return comp.openPanelMenuHandlers.openSidebarTabMenu(...a) }
  function setSelectedObjectId(kind: Parameters<AppShellComposites['setSelectedObjectId']>[0], id: Parameters<AppShellComposites['setSelectedObjectId']>[1]) { return comp.setSelectedObjectId(kind, id) }
  function openWorkspaceSectionInstance(...a: Parameters<AppShellComposites['panelOpeners']['openWorkspaceSectionInstance']>) { return comp.panelOpeners.openWorkspaceSectionInstance(...a) }
  function openEvalPanel(...a: Parameters<AppShellComposites['panelOpeners']['openEvalPanel']>) { return comp.panelOpeners.openEvalPanel(...a) }
  function evalPanelFilePath(...a: Parameters<AppShellComposites['panelOpeners']['evalPanelFilePath']>) { return comp.panelOpeners.evalPanelFilePath(...a) }
  function openNotePanel(...a: Parameters<AppShellComposites['panelOpeners']['openNotePanel']>) { return comp.panelOpeners.openNotePanel(...a) }
  function openPersonPanel(...a: Parameters<AppShellComposites['panelOpeners']['openPersonPanel']>) { return comp.panelOpeners.openPersonPanel(...a) }
  function openObjectKindPanel(...a: Parameters<AppShellComposites['panelOpeners']['openObjectKindPanel']>) { return comp.panelOpeners.openObjectKindPanel(...a) }

  const [appMode, setAppMode] = useDeviceAppMode()
  const toggleAppMode = makeToggleAppMode({ appMode, setAppMode })

  /** The registry the object delete and the history restore run on; set once the composites are built (those hooks run before them). */
  const navActionsRef = useRef<ActionRegistry | undefined>(undefined)
  const late = useMemo(() => lateShellCallbacks(navActionsRef), [])
  const lateClosePanels = useCallback((ids: string[]) => { if (navActionsRef.current) closePanelsAction(navActionsRef.current, ids) }, [])
  const lateRefreshOllama = useCallback(() => (navActionsRef.current ? refreshOllamaAction(navActionsRef.current) : Promise.resolve()), [])
  /** What a panel that leaves the workspace releases (UI-2), built once for the tab mutators and the close runner. */
  const releaseClosing: ReleaseClosingPanelsDeps = {
    requestStopLiveTranscriptIfClosing: (ids) => transcription.requestStopLiveTranscriptIfClosing(ids),
    stopOneShotRecordingIfClosing: (ids) => transcription.stopOneShotRecordingIfClosing(ids),
    saveWorkspacePanelBeforeClose: (panel) => saveWorkspacePanelBeforeClose(panel),
    clearWorkspacePanelAutosaveTimers: (ids) => clearWorkspacePanelAutosaveTimers(ids),
    discardWorkspacePanelDrafts: (panels, options) => discardWorkspacePanelDrafts(panels, options),
  }
  const { arrangeWorkspacePanelTab, focusWorkspacePanelTab, openObjectPanel, navigateTab, reopenClosedTab, moveFocusedTabToAdjacentGroup, tabNavigation } = useWorkspaceTabMutators({
    activeWorkspaceTabId, activeRightWorkspaceTabIds, rightWorkspaceTabGroups, focusedWorkspacePanelId,
    activeWorkspaceTabIdRef, activeRightWorkspaceTabIdsRef, rightWorkspaceTabGroupsRef, focusedWorkspacePanelIdRef, workspacePanelsRef,
    setFocusedWorkspacePanelId, setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds, setRightWorkspaceTabGroups, setWorkspacePanels,
    ...releaseClosing, panelsThatLoseEditsOnClose: (ids) => panelsThatLoseEditsOnClose(ids), confirmCloseWithLostEdits: (panels) => confirmPanelsCloseWithLostEdits(panels),
    actionsRef: navActionsRef,
    workspaceGroupCapacity: () => workspaceGroupCapacity(deviceClass, measuredWorkspaceWidth(workspaceTabsRef.current)),
    announceColumnsFull: isPhoneDeviceClass(deviceClass) ? 'never' : isIPadDeviceClass(deviceClass) ? 'asked' : 'always',
  })
  useWorkspaceGroupCapacityFold({
    deviceClass, workspaceTabsRef, workspacePanelIds: workspacePanels.map((panel) => panel.id),
    rightWorkspaceTabGroupsRef, activeRightWorkspaceTabIdsRef, activeWorkspaceTabIdRef,
    setRightWorkspaceTabGroups, setActiveRightWorkspaceTabIds, setActiveWorkspaceTabId,
  })
  const { compact: ipadCompactWidth, restoreSidebarCollapsed } = useIPadCompactSidebar({
    deviceClass, sidebarCollapsed, setSidebarCollapsed,
    navigationKey: `${focusedWorkspacePanelId}|${workspacePanels.length}`,
  })
  const objectHistory = useObjectHistory({ sessionVaultId: vaultId, vaultPath, actionsRef: navActionsRef, openObjectPanel: late.openObjectPanel })
  const visibleWorkspacePanelIds = useMemo(
    () => new Set([activeWorkspaceTabId, ...activeRightWorkspaceTabIds.filter(Boolean)]),
    [activeRightWorkspaceTabIds, activeWorkspaceTabId],
  )
  const configuredOllamaModels = useMemo(
    () => catalogOllamaChatModels.map((model) => modelWithEffectiveOllamaBaseUrl(model, ollamaBaseUrl)),
    [ollamaBaseUrl],
  )
  const configuredRemoteModels = remotePickerModels
  const ollamaBag = useOllamaInventory({ selectedModel: effectiveSelectedModel, configuredOllamaModels, ollamaBaseUrl, showServerConnectionError })
  const { ollamaInventory, ollamaInventoryStatus, ollamaInventoryError, refreshOllamaInventory, ollamaModelAvailability, chatOllamaModel, rememberSavedOllamaModel } = ollamaBag
  // Mobile only: models served by a PAIRED Mac's Ollama over the LAN.
  const lanOllamaEnabled = useAppSetting(lanOllamaEnabledStore)
  const { remoteOllamaModels, pairedMacModels, pairedOllamaDevices } = useRemoteOllamaModels(lanOllamaEnabled)
  // Stable while the model inventories are: the chat's model menu re-renders with them, so a new identity per shell render rebuilt every row.
  const modelAvailabilityErrorStable = useCallback((model: ModelConfig) => computeModelAvailabilityError(model, mlxModels, ollamaModelAvailability, pairedMacModels), [mlxModels, ollamaModelAvailability, pairedMacModels])
  const modelReadinessReason = useModelReadinessReason(modelAvailabilityErrorStable, ollamaInventory)
  const modelOptionLabel = useCallback((model: ModelConfig) => computeModelOptionLabel(model, mlxModels, ollamaModelAvailability), [mlxModels, ollamaModelAvailability])
  const availableModels = useMemo(
    () => computeAvailableModels({ selectedModel: effectiveSelectedModel, configuredOllamaModels, configuredRemoteModels, mlxModels, ollamaInventory, remoteOllamaModels }),
    [configuredOllamaModels, configuredRemoteModels, effectiveSelectedModel, mlxModels, ollamaInventory, remoteOllamaModels],
  )
  const { embeddingStatus, rebuildEmbeddings, backgroundEmbeddingConsent, setBackgroundEmbeddingConsent, remoteConsentHost: remoteEmbeddingConsentHost } = useEmbeddingIndexSync({
    readModel, workspaceReady, vaultPath, embeddingModel, ollamaBaseUrl,
  })
  const sqlBag = useSqlQuery()
  const { sqlQuery, setSqlQuery, sqlResults, sqlError, setSqlError, sqlPanelProps } = sqlBag
  const miBag = useModelInvocations({ vaultPath, vaultId, sessionId: session.id })
  const { setUsageTotals, modelInvocationTrackerRef, beginModelInvocation, finishModelInvocation, failModelInvocation } = miBag
  const lockBag = useLockState()
  const { isLocked, lockEnabled, lockTimeout, biometricType, setLockEnabled, setLockTimeout, unlock: unlockApp, onLockSettingsLoaded } = lockBag
  const noteBag = useNotifications({ locked: isLocked })
  const { notificationsEnabled, setNotificationsEnabled, notificationsChangedBeforeSettingsLoadRef, showCompletionNotification, showChatResponseNotification } = noteBag
  const { taskEval, taskEvalHost } = useLazyTaskEval({
    vaultPath, availableModels, selectedModel: effectiveSelectedModel, backgroundJobs, setBackgroundJobs,
    workspacePanels, pairsPanelRef, evalPanelFilePath, isActiveBackgroundJob,
    beginModelInvocation, finishModelInvocation, failModelInvocation,
    modelAvailabilityError, ollamaModelAvailability, refreshOllamaInventory: lateRefreshOllama,
    openEvalPanel, retargetEvalPanel, queryPersonToolForEval,
    showCompletionNotification, showServerConnectionError,
    taskEvalAssigneeContext, taskEvalPeopleToolContext,
  })

  function discardWorkspacePanelDrafts(panels: WorkspacePanel[], options?: Parameters<typeof discardWorkspacePanelDraftsHelper>[2]) {
    discardWorkspacePanelDraftsHelper(panels, {
      setPanelFindState, clearDraft, clearDraftField,
      pendingPeopleArrayPersonTargets,
      pendingSingleReferenceTargets,
      discardObjectEditState, setExpandedTextareas,
      relatedFilters, isWorkspaceObjectPersisted, discardUnsavedWorkspaceObject,
    }, options)
  }
  const taskListToday = useLocalDateKey()
  const refHelpers = useReferenceHelpers({
    personRecords: records.person, projectRecords: records.project,
    currentUserId: vaultSettings.currentUserId || '',
    personSummaryForId: (id) => personSummaryForIdFromReadModel(readModelView, id, taskListToday),
    listPersonSummaries: (query) => listPersonSummariesFromReadModel(readModelView, query, taskListToday),
    readModelView,
  })
  const { projectNameFor, personCurrentId, personReferenceLabel, personLookupUnavailableMessage } = refHelpers
  const { currentUserDraftId, currentUserDraftInvalid } = currentUserDraftState(currentUserDraft)
  const settingsDirty = vaultSettingsDirty({ systemPromptDraft, currentUserDraftId, officialTaskExtractorTomlDraft, vaultSettings, officialTaskExtractorConfig })
  const settingsAutosaveKey = JSON.stringify({
    systemPromptDraft,
    currentUserDraftId,
    officialTaskExtractorTomlDraft,
  })
  const transcription = useTranscription({
    workspaceReady, vaultPath, fieldDictationButtonsEnabled: !isMobileDeviceClass(deviceClass),
    transcriptBackend, transcriptLanguage, transcriptOnDeviceOnly, transcriptById: byId.transcript,
    workspacePanelsRef, focusedWorkspacePanelId, activeRightWorkspaceTabIds, activeWorkspaceTabId,
    showAppError, publishJobs: setBackgroundJobs, draftFieldRef, patchDraft,
    saveTranscriptDraft: (record, overrides, callbacks) => kindActions.transcript.saveWith(record, overrides, callbacks),
    saveTranscriptDraftById: (id, overrides, callbacks) => kindActions.transcript.saveById(id, overrides, callbacks),
    transcriptEditorState: editorStates.transcript, callOfficialTaskExtractor, showServerConnectionError, loadTranscript: (id) => objectRepository.getObject('transcript', id),
  })
  const { referenceSearches, objectReferences, objectIdTaken } = useReadModelReferenceServices(readModelView, isWorkspaceObjectPersisted)
  const referencedObjectDeps = useRef({ objectRepository, publishLoadedWorkspaceObject })
  referencedObjectDeps.current = { objectRepository, publishLoadedWorkspaceObject }
  const loadReferencedObject = useMemo(() => makeReferencedObjectLoader({
    getObject: (kind, id) => referencedObjectDeps.current.objectRepository.getObject(kind, id),
    publish: (kind, object) => referencedObjectDeps.current.publishLoadedWorkspaceObject(kind, object),
  }), [])
  const { renderSchemaInput, renderPeopleObjectReferenceInput } = useObjectFieldRenderers({
    workspaceReady, referenceSearches,
    loadReferencedObject,
    expandedTextareas, setExpandedTextareas, dictationButton: transcription.dictationButton,
    openPersonPanel, chooseReferenceDraftValue,
  })
  const selectedModelKey = modelSelectKey(effectiveSelectedModel)
  const chatBag = useChatContext({
    byId,
    readModelView, selectedModel: effectiveSelectedModel, availableModels, selectedModelKey,
  })
  const { chatContextPersonId, setChatContextPersonId, chatContextProjectId, setChatContextProjectId, chatContextTaskId, setChatContextTaskId, setChatContextNoteId, chatContextNoteExcerpt, setChatContextNoteExcerpt, chatContextTranscriptId, setChatContextTranscriptId, setChatContextPageId, setChatContextSourceId, chatContextChatId, setChatContextChatId, chatContextDate, setChatContextDate, setChatModelKey, chatExtractionMode, setChatExtractionMode, chatModel, chatContextPerson, chatContextProject, chatContextTask, chatContextNote, chatContextTranscript, chatContextPage, chatContextSource, chatContextChatRow, chatContextForChat, restoreChatContextForChat } = chatBag
  useNoteActiveChatOllamaModel(
    focusedWorkspacePanelId,
    activeWorkspaceTabId,
    (chatId) => chatContextForChat(chatId).chatSavedModel,
    chatOllamaModel,
    rememberSavedOllamaModel,
  )
  const chatModelOptions = availableModels.map((model) => ({ key: modelSelectKey(model), label: modelOptionLabel(model) }))
  const workspaceSectionMeta = sidebarWorkspaceSectionMeta()
  const derived = useDerivedFilteredLists({
    taskListToday, readModelView, workspaceSearch,
    objectListFiltersByKind,
    globalSearchQuery, globalSearchFilters,
    currentUserId: currentUserDraftId,
    tasks: records.task, draftField, objectFieldDrafts,
  })
  const mergedMainLists = useMergedMainLists({
    sessionView, primaryView: readModelView, workspaceSearch, objectListFiltersByKind,
    taskListToday, globalSearchQuery, globalSearchFilters, currentUserId: currentUserDraftId, listVaults, paging: mergedListPaging,
  })
  const dragDrop = useObjectDragAndDrop({
    workspaceReady, references: objectReferences, readModel, objectFieldDrafts, vaultPath,
    clearOpenPanelMenuTimer, taskMatchesOrderContext, sameTaskOrderContext, tasksForOrderContext,
    notesForTaskInSequence: (taskId) => notesForTaskInSequence(taskId),
    resolveWorkspaceObject: (kind, id) => objectRepository.getObject(kind, id),
    saveManyObjectMutations, patchDraft,
  })
  // The composite that owns objectDeleteAction is built below this hook.
  /** Late-bound: the autosave hook mounts after the composites that need its save-all. */
  const saveAllDirtyRef = useRef<() => Promise<void>>(async () => {})
  // Dictation is a choosing moment: a dictated name resolves once, closest match, to an id (KIND-3).
  const quickAddDictation: QuickAddDictation = {
    button: (id, label, apply) => transcription.dictationButton(id, label, (text) => apply(text)),
    choose: async (trigger, name) => referenceDraftValueId(await chooseReferenceDraftValue(quickAddTriggerKind(trigger), name), quickAddTriggerKind(trigger)),
  }
  const dock = useDockList({
    records,
    workspaceReady, dragDrop,
    isObjectContextMenuTarget: isObjectContextMenuTargetLocal,
    isWorkspaceObjectPersisted, resolveWorkspaceObject: (kind, id) => objectRepository.getObject(kind, id),
    saveObjectMutation, publishLoadedWorkspaceObject,
    quickAddSearches: { '@': referenceSearches.forKind('person'), '^': referenceSearches.forKind('project') },
    quickAddTagSearch: quickAddTagSearch(readModelView),
    // Dictation is a choosing moment: a dictated name resolves once, closest match, to an id (KIND-3).
    quickAddDictation,
    actionsRef: navActionsRef, vaultId,
    currentUserId: currentUserDraftId,
    objectListFiltersByKind, workspaceSearch,
  })
  const { renderObjectHeaderActions, renderReferenceOpenButton } = useObjectEditorChrome({
    workspaceReady, dirtyDraftBaseChanged: (objectId) => Boolean(dirtyDraftBaseChangedByObjectId[objectId]),
    beginObjectReferenceDrag: dragDrop.beginObjectReferenceDrag,
    copyText,
    openObjectHistoryPanel: objectHistory.openObjectHistoryPanel,
    openObjectChatMenu: openObjectChatMenuForwarded,
    canUndoObjectFieldChange: canUndoFieldChange,
    undoObjectFieldChange: (objectKey) => { undoLastFieldChange(objectKey) },
    clearObjectDraft: clearDraft,
    preferInAppVersionOnNextSave: (kind, objectId) => preferInAppVersionOnNextSave(vaultPath, kind, objectId),
    reloadObjectFromDisk: async (kind, objectId) => {
      const object = await reloadObjectFromDisk(vaultPath, kind, objectId)
      if (object) cacheWorkspaceObjects([object]); return object
    },
    clearDirtyDraftBaseChanged: (objectId) => {
      setDirtyDraftBaseChangedByObjectId((current) => {
        if (!current[objectId]) return current
        const next = { ...current }
        delete next[objectId]
        return next
      })
    },
  })
  const { sqlTableNames } = derived
  const calendarMemos = useCalendarMemos({
    sessionVaultId: vaultId,
    readModelView, workspaceSearchCalendar: workspaceSearch.calendar, calendarFilters,
    taskListToday, calendarAnchor: cv.calendarAnchor,
    openObjectPanel: late.openObjectPanel, setSelectedObjectId,
  })
  const { calendarEntriesForDate } = calendarMemos
  const activeModelUsageLabel = modelUsageLabel(effectiveSelectedModel)

  function isObjectContextMenuTargetLocal(item: DockListItem) {
    return isObjectContextMenuTargetFn(item, objectContextMenu)
  }

  const updateWorkspaceSearch = useCallback((section: WorkspaceSection, value: string) => {
    setWorkspaceSearch((current) => current[section] === value ? current : { ...current, [section]: value })
  }, [setWorkspaceSearch])

  // ===== Build the composite =====
  const compositeInput = {
    // Records / refs / drafts / workspace
    ...vaultRecords, ...refs, ...drafts, ...ws, ...vs, ...mc,
    // Local state names
    ...local,
    // Reference helpers
    ...refHelpers,
    // Forward refs (refs themselves)
    ...fr,
    // Context menus
    ...cm,
    // Chat context
    ...chatBag,
    // Filters / calendar
    ...lf, ...cv,
    listFilterPopover: cm.listFilterPopover,
    setListFilterPopover: cm.setListFilterPopover,
    // Hook bags
    ...mlx, ...ollamaBag, ...sqlBag, ...miBag, ...noteBag,
    // Derived / activity (main lists merged across mounted vaults, M2)
    ...derived, ...mergedMainLists, rows: mergedListRows(derived.rows, mergedMainLists.rows), listVaults, listPaging: mergedListPaging, vaultRowScope: mountedVaults.rowScope, ...calendarMemos,
    // Record orchestrator shims
    records,
    objectReferences,
    tasks: records.task,
    draftField: draftFieldRef,
    projectTreeCollapsed,
    // Local hoisted helpers consumed inside the composite
    sessionVaultId: vaultId,
    transcription, dock,
    workspacePanelTitleForwarded,
    // Per-name forwarded refs / context menu setters / panel refs
    setSelectedObjectIds, isWorkspaceObjectPersisted,
    readModelView, sessionView, readModel, workspacePanels, workspacePanelsRef,
    workspaceSectionMeta, taskListToday,
    chatModel, chatContextForChat, restoreChatContextForChat,
    saveObjectMutation, saveManyObjectMutations, publishLoadedWorkspaceObject,
    invalidateWorkspaceObject, discardUnsavedWorkspaceObject,
    confirmDelete, modelOptionLabel, modelReadinessReason,
    workspaceSearch, updateWorkspaceSearch,
    setActiveWorkspaceSection, setWorkspacePanels, setChatMessageScrollTargets,
    setFocusedWorkspacePanelId, setExpandedWorkspacePanelId,
    setObjectContextMenu, setObjectChatMenu, setWorkspaceTabContextMenu,
    setOpenPanelMenu,
    setObjectSaveErrors, setObjectSaveAttempts, setObjectTouchedFields,
    setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds, setRightWorkspaceTabGroups,
    setObjectFieldDrafts,
    setSettingsSavedMessage, showAppError, setVaultSettings, setCurrentUserDraft,
    setOfficialTaskExtractorConfig, setOfficialTaskExtractorTomlDraft,
    panelFindState, setPanelFindState, panelFindInputRefs,
    expandedWorkspacePanelId,
    openPanelMenuTimerRef, openPanelMenuPointerRef,
    vaultPath, vaultSettings, workspaceReady, currentUserDraftInvalid, currentUserDraftId,
    systemPromptDraft, officialTaskExtractorTomlDraft, officialTaskExtractorConfig, taskEval,
    arrangeWorkspacePanelTab,
    vaultOpsRef, setWorkspaceReady,
    chatExtractionMode, setChatExtractionMode, selectedModel: effectiveSelectedModel, availableModels,
    nextTaskSequenceForContext, nextNoteSequenceForTask,
    kindActions, transcriptDraftSave,
    projectRemove, flushVaultWrites: () => vaultWriteCoordinator.flush(),
    scopedReindexDeps, recordDeleteEntry: (entry: DeleteOperationEntry) => void recordDeleteOperation(deleteUndoDeps(), entry),
    beginObjectDelete: (id: string) => objectMutations.beginObjectDelete(id), endObjectDelete: (id: string, landed: boolean) => objectMutations.endObjectDelete(id, landed),
  }
  comp = makeAppShellComposites(compositeInput)
  bindAppShellComposeRefs(fr, comp)
  const { taskEditorDraft, updateTaskDraft, personProjectDraftHelpers, chatCreationContext, transcriptPanelHelpers, panelIconHelpers, peopleArrayActions, resolveSlashReference, resolveSlashReferenceList, openTaskDraft, openTranscriptDraft, createWorkspaceTask, taskSuggestionDraftText, updateTranscriptTaskSuggestion, removeTranscriptTaskSuggestion, openNamedObjectDraft, saveSystemPromptSetting, reloadOfficialTaskExtractorSetting, objectPinDeleteActions, taskSnoozeActions, openVaultSearchForText, objectChatActions, saveProjectRecord, projectPanelRoute, personPanelRoute, clearObjectEditorState, renamePerson, openRawChatPanel, openRawJsonPanel, openRawFilePanel, openEditableRawFilePanel, objectReferenceLabel, objectReferenceExists, openObjectHandler, runAppAction, navActions, reloadVaultFromDiskImpl, rawPathForObject, openRawObjectText, renderPanelFindBar, renderPanelShell, workspacePanelChrome, chatContextControlsPropsForChat, listFilterControlsProps, buildListPanelBody } = comp
  const { panelPersonName, panelProjectName, personDraftNameFields, personPanelId } = personProjectDraftHelpers
  const { transcriptProjectDraftValue, transcriptTaskDraftValue, transcriptProjectIdFor, transcriptTaskIdFor, projectParticipantIdsFor } = transcriptPanelHelpers
  const { renderObjectHeaderMeta, renderPanelExpandAction, renderPanelSaveAction, rawButton } = panelIconHelpers
  const { addPeopleToField, removePersonFromField, dictatePersonIntoField } = peopleArrayActions
  const { objectBulkDeleteAction, objectDeleteAction, deleteObjectWithoutConfirm, removeJustCreated, undoTaskCreate, setObjectPinned, toggleObjectPinned, objectPinAction, setObjectArchived, toggleObjectArchived, objectArchiveAction } = objectPinDeleteActions
  navActionsRef.current = navActions
  // UI-2: the object owner registers open, delete, delete-now, undo and status; every caller runs them through the registry.
  registerObjectActions(navActions, {
    open: (reference) => openObjectHandler(reference),
    deleteBinding: (kind, id) => {
      const { onDelete } = objectDeleteAction(kind, id, { saved: isWorkspaceObjectPersisted(id) })
      return onDelete ? { run: onDelete } : null
    },
    deleteNow: deleteObjectWithoutConfirm,
    undoDelete: () => undoLastDeleteOperation(deleteUndoDeps()),
    markTaskDone: (id) => taskMenuActions.markTaskDone(id),
  })
  // UI-2: the chat owner registers the chat opens; callers run them through the registry.
  registerChatActions(navActions, {
    open: (chatId, mode) => comp.panelOpeners.openChatPanelInNewGroup(chatId, mode),
    openAtMessage: (chatId, messageId) => comp.panelOpeners.openChatPanelAtMessage(chatId, messageId),
    noteSelectionMenu: (note, text, rect) => objectChatActions.openNoteSelectionChatMenu(note, text, rect),
    openWithContext: (kind, id, chatId, contextText) => objectChatActions.openChatWithObjectContext(kind, id, chatId, contextText),
  })
  registerChatCreateActions(navActions, {
    createTasksFromSuggestions: (suggestions) => kindActions.task.tasksCreateFromChatSuggestions(suggestions),
    createNoteFromMessage: (clip) => kindActions.note.noteCreateFromChatMessage(clip),
    createTaskFromMessage: (clip) => kindActions.task.taskCreateFromChatMessage(clip),
    createTaskWithNoteFromMessage: (clip) => kindActions.task.taskWithNoteCreateFromChatMessage(clip),
  })
  // UI-2: the object owner registers the New task, New note and New transcript creates.
  registerObjectCreateAction(navActions, (kind, options) => createKindObject(kindActions, kind, options))
  // UI-2: the vault and settings owners register their handlers; callers run them through the registry.
  registerVaultActions(navActions, {
    choose: () => vaultOpsRef.current?.chooseVault(),
    openPath: (path, options) => vaultOpsRef.current?.openVaultPath(path, options),
    reload: () => reloadVaultFromDisk(),
    reindex: () => vaultOpsRef.current?.runManualReindex(),
    givePrimaryOwnIdentity: () => vaultOpsRef.current?.givePrimaryOwnIdentity(),
  })
  registerSettingsActions(navActions, {
    refreshOllama: () => refreshOllamaInventory(),
    reloadOfficialExtractor: () => reloadOfficialTaskExtractorSetting(),
  })
  const { snoozeTaskToTomorrow, snoozeTasksToTomorrow } = taskSnoozeActions
  const { openObjectChatMenuAt, openObjectChatMenu } = objectChatActions

  async function reloadVaultFromDisk() {
    await flushUnsavedData('reload-vault-from-disk')
    return reloadVaultFromDiskImpl()
  }

  // Reindex after a sync is owned by exactly ONE path on both platforms (see
  // useVaultBoot): the sync's own report of what it changed (syncReportedVaultChanges;
  // nothing watches the vault, STORE-11). This shell does not also reindex on
  // sync_complete (that was a redundant second pass).

  // Automatic LAN sync is native and once per process on every host that has it: the
  // Mac's helper process, the iOS app's LanSyncRuntime (named capability from the platform
  // policy, APP-3; one owner however many windows, APP-5). They push local commits and
  // pull on connect/headsChanged whichever panel is open; this shell only boots them
  // (switch, transport start), and the Sync panel initiates no automatic sync.
  const lanSyncDriver = lanSyncBackgroundDriver()
  const desktopHelperOwnsLanSync = lanSyncDriver === 'desktop-helper'
  useLanNativeSyncBoot({ enabled: workspaceReady, driver: lanSyncDriver, vaultPath: vaultPath ?? '' })
  // LINKS: App Shortcuts that open the app to a place (Today's Tasks, Urgent
  // Tasks) send a poutine:// deep link; this is the one place that turns it
  // into the same open-list/open-object actions any other navigation uses.
  // On the Mac, main hands the same links over as an open.link app command (runAppCommand below).
  const navigationLinks: UseIosNavigationLinksDeps = {
    openTasksList: () => { void runAppAction(AppAction.openList('tasks')) },
    setTaskListFilters: (filters) => { lf.setObjectListFiltersForKind('task', filters) },
    openObject: (id) => { openObjectAction(navActions, id) },
    showMessage: setRecoveryMessage, vaultId: vaultSettings.vaultId ?? '', vaultName: (id) => vaultRegistry[id]?.name,
  }
  useIosNavigationLinks(navigationLinks)

  // Desktop only: re-apply the device-local Remote Sync config (URL from
  // app settings, token from secure storage) to the helper on each launch —
  // the helper keeps it in memory only. No-op when no remote is configured.
  useRemoteSyncBoot({ enabled: workspaceReady, vaultPath, vaultId: vaultSettings?.vaultId })

  // Desktop only: the helper asks us to flush unsaved drafts to disk before it
  // commits the working tree for a passive/background sync. Always mounted (not
  // gated by the panel being open), so the helper's commit captures current
  // edits. Flush, then ack with the request id; best-effort (the helper times out).
  useEffect(() => {
    if (!desktopHelperOwnsLanSync) return
    return subscribeLanSyncEvents((event) => {
      if (event.kind !== 'flush_drafts_request' || !event.commandId) return
      const requestId = event.commandId
      void flushVaultWritesBeforeSync().finally(() => {
        // best-effort: the helper times out if the flush acknowledgement does not arrive
        void platformCapability('lanSync')?.lanSyncCommand({ id: requestId, command: 'flush_drafts_done' }).catch(() => undefined)
      })
    })
  }, [desktopHelperOwnsLanSync])
  const panelArgContext: PanelArgContext = { byId, draftField, hasDraft: drafts.hasDraft }
  const recordForPanel: RecordForPanel = (kind, id) => recordForPanelOf(kind, id, panelArgContext)
  const panelArgOf: StateForWorkspacePanelDeps['panelArg'] = (kind, id) => panelArg(kind, id, panelArgContext)
  // A write-coordinator job, compare-before-write against the text the editor opened (STORE-9, READ-3).
  async function saveRawFile(filePath: string, text: string, expectedText: string) {
    await vaultWriteCoordinator.writeVaultFile(vaultPath, filePath, text, { expectedText })
  }

  useNativePaperEditorEvents({
    workspaceReady, vaultPath, byId, savePaper: kindActions.paper.save, saveObjectMutation, showAppError,
 saveManyObjectMutations, runtimes: mountedVaultRuntimes,
  })

  // One person per email: convergent auto-merge after every reindex (H1).
  usePersonMergeConvergence({
    workspaceReady, vaultPath, readModel, objectRepository, saveManyObjectMutations,
    currentUserId: vaultSettings.currentUserId || '',
    persistCurrentUserId: async (currentUserId) => {
      await saveCurrentUserForVault(vaultSettingsKeyFor(vaultSettings, vaultPath), currentUserId)
      setVaultSettings({ ...vaultSettings, currentUserId })
    },
    personExists: async (id) => Boolean(await resolveReadModelView(readModel, (view) => personSummaryForIdFromReadModel(view, id, taskListToday))),
  })

  function openSidebarListTabMenu(event: MouseEvent<HTMLElement>, section: WorkspaceSection) {
    openSidebarListTabMenuHelper(event, section, {
      workspaceReady, clearOpenPanelMenuTimer, setObjectContextMenu,
      setWorkspaceTabContextMenu, workspaceSectionMeta, workspacePanels, setOpenPanelMenu,
      setActiveWorkspaceSection,
      navActions,
      importSourceFile: () => { void kindActionsRef.current?.source.sourceImportFile({ open: true, mode: 'new-group' }) },
      captureSourceFromCamera: requestCameraSource,
    })
  }

  function dismissPanelOwnedPopovers(ids: Iterable<string>) {
    const closeIds = new Set(ids)
    if (closeIds.size === 0) return
    setObjectContextMenu((current) => current && closeIds.has(current.ownerPanelId) ? null : current)
    setObjectChatMenu((current) => current && closeIds.has(current.ownerPanelId) ? null : current)
    setIdPopover((current) => current && closeIds.has(current.ownerPanelId) ? null : current)
    cm.setListFilterPopover((current) => current && closeIds.has(current.ownerPanelId) ? null : current)
  }

  const closeWorkspacePanelsByIds = makeCloseWorkspacePanels({
    tabNavigation,
    workspacePanelsRef, rightWorkspaceTabGroupsRef, activeWorkspaceTabIdRef, activeRightWorkspaceTabIdsRef, focusedWorkspacePanelIdRef,
    setWorkspacePanels, setRightWorkspaceTabGroups, setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds, setFocusedWorkspacePanelId,
    setWorkspaceGroupShares, setWorkspaceTabContextMenu,
    ...releaseClosing, dismissPanelOwnedPopovers, panelsThatLoseEditsOnClose: (ids) => panelsThatLoseEditsOnClose(ids), confirmCloseWithLostEdits: (panels) => confirmPanelsCloseWithLostEdits(panels),
  })
  const openNoticeObject = useCallback((id: string) => { openObjectAction(navActions, id) }, [navActions])
  useAppNoticeWorkspaceOwners(closeWorkspacePanelsByIds, openEditableRawFilePanel, openNoticeObject, (taskIds) => { void undoTaskCreate(taskIds) }, () => { void runObjectAction(navActions, 'object.undo-delete', { kind: 'none' }) })

  const openCloseTabsMenu = makeOpenCloseTabsMenu({
    workspacePanelsRef, rightWorkspaceTabGroupsRef, closeWorkspacePanelsByIds: lateClosePanels,
    setObjectContextMenu, setWorkspaceTabContextMenu, setOpenPanelMenu,
  })

  const objectMutations = setupWorkspaceObjectMutationCoordinator({
    vaultPath, vaultId, vaultWriteCoordinator, setWorkspaceObjects, setPersistedObjectIds,
    workspaceObjectsRef, persistedObjectIdsRef,
    showAppError, setObjectFieldDrafts, objectFieldDraftsRef,
    readModel, currentUserId: vaultSettings.currentUserId || '',
    objectRepository,
    localObjectMergeHintsRef,
  }, {
    objectMutationCoordinatorRef: fr.objectMutationCoordinatorRef,
  })

  retargetEvalPanelRef.current = (tab, path, from) => runPanelAction(navActions, 'panel.replace', from, { tab, path })
  // UI-2: the lifecycle owner registers close, replace, focus and expand; every caller runs them through the registry.
  registerPanelLifecycleActions(navActions, {
    close: closeWorkspacePanelsByIds, focus: focusWorkspacePanelTab,
    replace: makeRetargetEvalPanel({
      activeRightWorkspaceTabIds, workspacePanels,
      setRightWorkspaceTabGroups, setActiveRightWorkspaceTabIds, setWorkspacePanels,
      openEvalPanel: (evalTab, filePath) => openEvalPanel(evalTab, filePath),
    }),
    expand: makeToggleExpandedPanel({ setFocusedWorkspacePanelId, setExpandedWorkspacePanelId }),
  })

  function storeDeleteOperationEntries(next: DeleteOperationEntry[]) {
    deleteOperationEntriesRef.current = next
    setDeleteOperationEntries(next)
  }
  function scopedReindexDeps() {
    return scopedVaultReindexDeps({ vaultPath, setWorkspaceObjects, setPersistedObjectIds, localObjectMergeHintsRef, onIncomingWorkspaceObjects: cacheWorkspaceObjects }, vaultPath)
  }
  function deleteUndoDeps(): DeleteUndoDeps {
    return {
      ports: appDeletePorts({ vaultPath, scopedReindexDeps }), vaultPath,
      entries: () => deleteOperationEntriesRef.current, setEntries: storeDeleteOperationEntries, setRecoveryMessage,
    }
  }
  deleteUndoDepsRef.current = deleteUndoDeps
  const settleReferrerWrites = () => settleWritesForReferrers({ saveAllDirty: () => saveAllDirtyRef.current(), flushVaultWrites: () => vaultWriteCoordinator.flush(), vaultPath })
  function stateForWorkspacePanel(panel: WorkspacePanel): ObjectEditorState {
    const state = stateForWorkspacePanelHelper(panel, {
      editorStates, panelArg: panelArgOf,
      draftField: draftFieldRef, isWorkspaceObjectPersisted,
    })
    const objectId = objectPanelObjectId(panel)
    return objectId && dirtyDraftBaseChangedByObjectId[objectId]
      ? { ...state, dirtyDraftBaseChanged: true }
      : state
  }
  /** The loaded object of an open panel (its panel publishes lazily loaded objects). */
  function loadedWorkspaceObject(kind: ObjectKind, id: string): WorkspaceObject | undefined {
    const list: readonly WorkspaceObject[] = records[kind]
    return list.find((object) => object.id === id)
  }
  function saveWorkspacePanelDraft(panel: WorkspacePanel) {
    const autosaveDeps = {
      recordForPanel, save: (kind: ObjectKind, record: WorkspaceObject) => crud.save(kind, record),
      renamePerson: late.renamePerson, personPanelRoute, projectPanelRoute, saveById: (id: string) => kindActions.transcript.saveById(id, undefined, undefined),
      draftField: draftFieldRef, draftFieldsByKeyRef: objectFieldDraftsRef,
      personRecords: records.person,
      loadedRecord: loadedWorkspaceObject,
      // The kind's draftSave (crud: every kind's orchestrator), called after render.
      saveLoadedRecord: (kind: ObjectKind, record: WorkspaceObject) => crud.save(kind, record),
    }
    return saveWorkspacePanelDraftHelper(panel, autosaveDeps)
  }

  const { clearWorkspacePanelAutosaveTimers, saveWorkspacePanelBeforeClose, panelsThatLoseEditsOnClose, confirmPanelsCloseWithLostEdits, flushUnsavedData, saveAllDirty, forceSaveDirtyWorkspacePanelsForTests } = useWorkspacePanelAutosave({
    workspacePanels, workspacePanelsRef, stateForWorkspacePanel, saveWorkspacePanelDraft, saveWorkspacePanelDraftRef,
    objectAutosaveTimersRef, objectFieldDraftsRef, localObjectMergeHintsRef, isWorkspaceObjectPersisted, transcription, vaultWriteCoordinator,
    lookups: {
      recordForPanel, panelPersonName, panelProjectName,
      personReferenceLabel, projectRecords: records.project, personRecords: records.person,
      loadedRecord: loadedWorkspaceObject,
    },
    markObjectSaveAttempted: drafts.markObjectSaveAttempted,
  })
  saveAllDirtyRef.current = saveAllDirty

  const selectLayoutDensity = useCallback((nextDensity: typeof layoutDensity) => {
    setLayoutDensity(nextDensity)
  }, [setLayoutDensity])

  const rawTargetDeps: RawPanelActionDeps = {
    workspacePanelTitle: (panel) => workspacePanelTitle(panel), rawPathForObject, openRawObjectText: late.openRawObjectText, openRawChatPanel: late.openRawChatPanel,
  }
  const { openFocusedRawPanel, copyFocusedObjectId, openFocusedObjectHistory, toggleFocusedObjectPinned } = makeFocusedPanelCommands({
    ...rawTargetDeps, vaultPath, copyText, setRecoveryMessage, objectPinAction,
    focusedPanel: () => workspacePanelsRef.current.find((panel) => panel.id === (focusedWorkspacePanelIdRef.current || activeWorkspaceTabIdRef.current)),
    openFileHistoryPanel: objectHistory.openFileHistoryPanel, openObjectHistoryPanel: objectHistory.openObjectHistoryPanel,
  })

  const runAppCommand = makeRunAppCommand({
    vaultPath, activeWorkspaceTabIdRef, activeRightWorkspaceTabIdsRef, rightWorkspaceTabGroupsRef,
    focusedWorkspacePanelIdRef, workspacePanelsRef,
    navActions, setCommandPaletteOpen, enqueueQuickEntryRequest,
    setRecoveryMessage, publishJobs: setBackgroundJobs, navigateTab, reopenClosedTab,
    navigationLinks,
    copyFocusedObjectId, setSidebarCollapsed, flushUnsavedData,
  })

  const activeBackgroundJobCount = backgroundJobs.filter(isActiveBackgroundJob).length
  const advancedMode = appMode === 'advanced'
  const primaryNavItems = sidebarPrimaryItemsFn()
  const settingsSidebarItem = sidebarSettingsItemFn()
  const dueFlashcardCount = useDueCards().count
  const visibleUtilityNavRows = sidebarUtilityRows({ advancedMode, activeBackgroundJobCount, dueFlashcardCount, remoteSync: platform.sync })
  const { workspacePanelTitle, workspacePanelTooltip, workspacePanelIcon, workspacePanelNativeIcon } = workspacePanelChrome
  fr.workspacePanelTitleRef.current = workspacePanelTitle
  const commandPaletteItemsForQuery = useCallback((query: string) => {
    return buildCommandPaletteItems({
      query,
      commands: poutineCommandDefinitions,
      workspacePanels,
      utilityRows: visibleUtilityNavRows,
      settingsItem: settingsSidebarItem,
      workspacePanelTitle,
      // Multi-vault M2: object results come from every mounted vault, labelled with their vault.
      objectRows: labelCommandPaletteRead(commandPaletteObjectRows(sessionView, query), mountedVaults.mounted),
      recentRows: labelCommandPaletteRead(commandPaletteRecentRows(sessionView), mountedVaults.mounted),
      createActions: commandPaletteCreateActions(),
      dueFlashcardCount,
      hasVault: vaultPath !== noVaultSelectedLabel,
      canCreateVault: canCreateVault(),
    })
  }, [settingsSidebarItem, visibleUtilityNavRows, sessionView, mountedVaults.mounted, workspacePanelTitle, workspacePanels, dueFlashcardCount, vaultPath])
  const semanticIndexNotice = semanticIndexNoticeLabel(embeddingModel, embeddingStatus)
  const commandPaletteSemanticItemsForQuery = useCallback(async (query: string, signal: AbortSignal) => {
    const [semanticItems, historyItems] = await Promise.all([
      commandPaletteSemanticItems({
        readModel,
        embeddingModel,
        ollamaBaseUrl, remoteEmbeddingConsentHost,
      }, query, signal),
      commandPaletteBrowserHistoryItems(platformMethod('browserHistorySearch') ?? undefined, query),
    ])
    return [...semanticItems, ...historyItems]
  }, [embeddingModel, ollamaBaseUrl, readModel, remoteEmbeddingConsentHost])
  const {
    isPhone,
    activePhonePanelId,
    activePhoneSection,
    phoneNativeTitleRefreshKey,
    phoneTabOrderIds,
    phoneSwipePreview,
    suppressPhonePanelMotionForId,
  } = usePhonePanelNavigation({
    deviceClass,
    workspacePanels,
    workspacePanelsRef,
    focusedWorkspacePanelId,
    activeRightWorkspaceTabIds,
    activeWorkspaceTabId,
    workspacePanelTitle,
    workspacePanelNativeIcon,
    navActions,
    setActiveWorkspaceTabId,
    setPhoneMenuOpen,
    setActiveWorkspaceSection,
  })

  const browserHistoryConsentGranted = useConsents().browserHistory

  const {
    assistantCommandMetadata, runNaturalTaskCreationRequest, runChatTaskExtractionRequest, queryTools,
  } = useAiTaskHelpersWithRefs({
    officialTaskExtractorConfig, selectedModel: effectiveSelectedModel, beginModelInvocation, finishModelInvocation, failModelInvocation,
    taskEvalMessagesForModel: taskEval.taskEvalMessagesForModel,
    workspaceReady, modelAvailabilityError, showServerConnectionError, openTaskDraft: late.openTaskDraft,
    chatContextProjectId, chatContextPersonId, chatContextPerson, chatContextProject,
    chatContextTask, chatContextNote, chatContextNoteExcerpt, chatContextTranscript, chatContextPage, chatContextSource,
    chatContextChatId, chatContextChatRow, chatContextDate,
    readModel, personById: byId.person,
    taskListToday,
    projectNameFor, personReferenceLabel, currentUserId: vaultSettings.currentUserId,
    browserHistoryConsentGranted, personRosterWanted: workspacePanels.some((panel) => panel.type === 'eval'),
  }, {
    queryPersonToolForEvalRef: fr.queryPersonToolForEvalRef, taskEvalAssigneeContextRef: fr.taskEvalAssigneeContextRef,
    taskEvalPeopleToolContextRef: fr.taskEvalPeopleToolContextRef, callOfficialTaskExtractorRef: fr.callOfficialTaskExtractorRef,
  })

  // Schedules, recurring tasks and the tracker mirror, for every vault mounted in the window (lazy chunks).
  useVaultBackgroundServices({
    enabled: workspaceReady, runtimes: mountedVaultRuntimes, readModel, primarySettings: vaultSettings,
    selectedModel: effectiveSelectedModel, officialTaskExtractorConfig, setBackgroundJobs, showCompletionNotification,
  })

  // Serves the sandboxed Python agent's bridge tool calls (queries, schema-
  // validated writes, run_model proxying) — see src/app/useSandboxAgentBridge.ts.
  useSandboxAgentBridge({
    enabled: workspaceReady,
    vaultPath,
    queryTools,
    loadedObjects: () => workspaceObjectsRef.current,
    objectRepository, readModel,
    saveObjectMutation,
    saveManyObjectMutations,
    deleteGatePorts: comp.deleteGatePorts,
    runDeleteSet: late.runDeleteSet,
    selectedModel: effectiveSelectedModel,
    availableModels,
  })

  function buildActiveChatPanelDeps(): ActiveChatPanelDeps {
    return {
      workspaceReady, vaultPath, references: objectReferences, readModel: readModelView, workspacePanels, restoredChatPanelIds, transcription, chatModelOptions,
      chatContextForChat, chatMessageScrollTargets, setChatMessageScrollTargets, setFocusedWorkspacePanelId,
      navActions,
      renderPanelFindBar, renderPanelExpandAction, chatContextControlsPropsForChat,
      objectReferenceLabel, copyText,
      restoreChatContextForChat,
      updateLinkedObjectText: (item, text) => updateLinkedObjectText({
        workspaceReady, getObjectResult: (kind, id) => objectRepository.getObjectResult(kind, id), loadedObjectsByKind: records, isPersisted: isWorkspaceObjectPersisted,
        optimisticUpdate: { saveObjectMutation, objectFieldDraftsRef, patchDraft, clearDraftField },
      }, item, text),
      linkedObjectsVisibleByChatId,
      setLinkedObjectsVisibleByChatId,
      linkedObjectsForChat: (targetChatId: string) => linkedObjectsForChat({
        readModel: readModelView, today: taskListToday, noteRecords: records.note, taskRecords: records.task,
        chatContext: (chatId) => chatContextForChat(chatId).chatContextState,
        labelRecords: { records, },
      }, targetChatId),
      withoutRecordKey,
    }
  }
  function currentWorkspaceTabLayout(groupShares = workspaceGroupShares) {
    const baseLayout = { activeWorkspaceTabId, activeRightWorkspaceTabIds, rightWorkspaceTabGroups, workspacePanels }
    const groupCount = tabGroupCountForLayout(baseLayout)
    return persistableTabLayout({ ...baseLayout, workspaceGroupShares: normalizeWorkspaceGroupShares(groupShares, groupCount, workspaceSplitPercent) }, (panel) => isUnsavedDraftObjectPanel(panel, {
      isPersisted: isWorkspaceObjectPersisted, persistenceKnown: persistedObjectIdsKnown, writeInFlight: (id) => localObjectMergeHintsRef.current.writes.has(id), draftFieldsByKey: objectFieldDraftsRef.current,
    }))
  }
  function applySavedTabLayout(layout: PersistedTabLayout, splitPercent = workspaceSplitPercent, onRestored?: (panelIds: readonly string[]) => void) {
    applySavedTabLayoutWith({
      workspaceSplitPercent, workspacePanelsRef, setRestoredChatPanelIds, setWorkspacePanels, setRightWorkspaceTabGroups,
      setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds, setWorkspaceGroupShares, setActiveWorkspaceSection,
      hydrateTaskEvalPanel: taskEval.hydrateTaskEvalPanel,
    }, layout, splitPercent, onRestored)
  }
  applySavedTabLayoutRef.current = applySavedTabLayout

  const {
    appSettingsLoadedRef, appSettingsPatchTracker, tabLayoutPersistenceReady,
  } = useAppSettingsBoot({
    deviceClass,
    setWindowId, setVaultId, setVaultRegistry, setUsageTotals,
    setTheme, setLayoutDensity, setFontScalePercent,
    setSelectedModel, setOllamaBaseUrl, setEmbeddingModel, setTranscriptBackend, setTranscriptLanguage, setTranscriptOnDeviceOnly,
    setNotificationsEnabled, setBrowserExtensionStatus, setMacShareExtensionStatus,
    setSidebarWidth, restoreSidebarCollapsed, setWorkspaceSplitPercent, showAppError,
    themeChangedBeforeSettingsLoadRef, selectedModelChangedBeforeSettingsLoadRef,
    transcriptBackendChangedBeforeSettingsLoadRef, transcriptLanguageChangedBeforeSettingsLoadRef,
    transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef,
    notificationsChangedBeforeSettingsLoadRef,
    applySavedTabLayoutRef,
    onLockSettingsLoaded, setLockEnabled, setLockTimeout,
  })

  const resetViewState = useResetViewState({
    deviceClass, windowId, vaultId, workspacePanelsRef, flushUnsavedData, clearWorkspacePanelAutosaveTimers,
    setRestoredChatPanelIds, setWorkspacePanels, setActiveWorkspaceTabId, setRightWorkspaceTabGroups,
    setActiveRightWorkspaceTabIds, setWorkspaceGroupShares, setWorkspaceSplitPercent, setFocusedWorkspacePanelId,
    setExpandedWorkspacePanelId, setOpenPanelMenu, setPanelFindState, setChatMessageScrollTargets, setSidebarCollapsed,
    setPhoneMenuOpen, setLayoutDensity, setFontScalePercent, setSettingsSavedMessage, discardWorkspacePanelDrafts,
  })

  function modelSettledLabel(model: ModelConfig) { return computeModelOptionLabel(model, mlxModels) }
  function modelAvailabilityError(model: ModelConfig) { return computeModelAvailabilityError(model, mlxModels, ollamaModelAvailability, pairedMacModels) }
  function openBackgroundJobTab(job: BackgroundJob) {
    return openBackgroundJobTabHelper(job, { taskEval, openObject: (kind, id) => { void runAppAction(AppAction.openObject(kind, id)) }, isPanelOpen: (panelId) => workspacePanelsRef.current.some((panel) => panel.id === panelId), arrangeWorkspacePanelTab })
  }

  useBrowserPanelHostLifecycle(workspacePanels)
  const updateBrowserPanel = useCallback((panelId: string, patch: { url?: string; title?: string }) => {
    setWorkspacePanels((current) => current.map((panel) => {
      if (panel.id !== panelId || panel.type !== 'browser') return panel
      const url = patch.url ?? panel.url
      const title = patch.title ?? panel.title
      if (panel.url === url && panel.title === title) return panel
      return { ...panel, url, title }
    }))
  }, [setWorkspacePanels])

  const workspacePanelOutletDeps: WorkspacePanelOutletDeps = buildWorkspacePanelOutletDepsFromFlat({
    activeChatPanelDeps: buildActiveChatPanelDeps(),
    renderListBody: buildListPanelBody, renderPanelShell,
    gitHistoryState: gitHistory.state, gitHistoryCanLoad: gitHistory.canLoad, gitHistoryLoadHistory: gitHistory.loadHistory, gitHistoryLoadOlderHistory: gitHistory.loadOlderHistory,
    gitHistoryOpenFileHistory: (file: VaultGitHistoryEntry['changedFiles'][number], entry: VaultGitHistoryEntry) => objectHistory.openFileHistoryPanel(file.path, entry.revision),
    backgroundJobs, jobsPanelRef, taskEval,
    workspaceReady, workspaceObjects, sqlQuery, setSqlQuery, sqlTableNames, sqlError, setSqlError, sqlResults, sqlPanelProps,
    ollamaInventory,
    docs, activeDoc, setActiveDoc, docSearch, setDocSearch,
    vaultPath,
    selectedModel: effectiveSelectedModel, availableModels, modelOptionLabel, modelReadinessReason, reindexStatusPhase: reindexStatus.phase, reindexStatusLabel: reindexStatus.label,
    ollamaModelAvailability, setSelectedModel: setSelectedModelFromUi, ollamaBaseUrl, setOllamaBaseUrl, tabLayoutPersistenceReady,
    embeddingModel, setEmbeddingModel, embeddingStatus, rebuildEmbeddings, backgroundEmbeddingConsent, setBackgroundEmbeddingConsent,
    selectedModelChangedBeforeSettingsLoadRef, ollamaInventoryStatus, ollamaInventoryError, pairedOllamaDevices,
    modelInvocationTrackerRef, activeBackgroundJobCount, mlxModels,
    downloadMlxModel: (id) => { void downloadMlxModel(id) },
    recoveryMessage, vaultConfigFileErrors,
    theme, setTheme, themeChangedBeforeSettingsLoadRef,
    layoutDensity, setLayoutDensity: selectLayoutDensity, fontScalePercent, setFontScalePercent,
    renderSchemaInput, currentUserSettingsField, currentUserDraft, setCurrentUserDraft,
    setSettingsSavedMessage, currentUserDraftInvalid,
    systemPromptDraft, setSystemPromptDraft, transcription,
    settingsSavedMessage, officialTaskExtractorTomlDraft, setOfficialTaskExtractorTomlDraft,
    transcriptBackend, setTranscriptBackend, transcriptBackendChangedBeforeSettingsLoadRef,
    transcriptLanguage, setTranscriptLanguage, transcriptLanguageChangedBeforeSettingsLoadRef,
    transcriptOnDeviceOnly, setTranscriptOnDeviceOnly,
    transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef,
    lockEnabled, setLockEnabled, lockTimeout, setLockTimeout, biometricType,
    tabsOverviewPanels: workspacePanels,
    activeTabsOverviewPanelId: focusedWorkspacePanelId || activePhonePanelId || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId,
    tabsOverviewOrderIds: phoneTabOrderIds,
    workspacePanelTitle,
    workspacePanelIcon,
    navActions,
    rawButton, renderPanelSaveAction,
    copyText, rawPathForObject,
    objectHistory, resolvedTheme,
    calendarEntriesForDate, calendarFilters, updateCalendarFilter,
    renderDockList: dock.renderDockList, renderAddTaskRow: dock.renderAddTaskRow, renderDockListSelectionToggle: dock.renderDockListSelectionToggle,
    updateBrowserPanel,
  })

  const workspaceTabsDeps = buildWorkspaceTabsDeps({
    focusedWorkspacePanelId, activeRightWorkspaceTabIds, activeWorkspaceTabId, activePhonePanelId, workspacePanels,
    rightWorkspaceTabGroups, workspaceGroupShares, workspaceSplitPercent, draggedWorkspaceTabId,
    tabDropPreviewGroup, expandedWorkspacePanelId, workspaceTabContextMenu,
    phoneSwipePreview, suppressPhonePanelMotionForId,
    setRightWorkspaceTabGroups, setWorkspacePanels, setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds,
    setWorkspaceTabContextMenu, setDraggedWorkspaceTabId, setTabDropPreviewGroup, setExpandedWorkspacePanelId, setFocusedWorkspacePanelId,
    setActiveWorkspaceSection, setObjectContextMenu,
    workspaceTabsRef, workspaceTabGroupsRef, workspaceTabPointerDragRef, suppressNextTabClickRef,
    workspacePanelTitle, workspacePanelTooltip, workspacePanelIcon,
    panelActions: navActions,
    workspacePanelOutletDeps,
    beginWorkspaceSplitResize, beginWorkspaceSplitMouseResize, beginWorkspaceSplitTouchResize,
    taskEval,
  })

  // C14b: the panel menu actions are registered by id, not threaded into the tab and panel menus.
  const menuActionRegistry = usePanelMenuActions({
    workspacePanels, rawTargetDeps, workspaceReady, recordForPanel, vaultId,
    expandedWorkspacePanelId, actions: navActions,
  })

  const preferredNewChatId = (() => {
    const activeId = focusedWorkspacePanelId || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId
    const activePanel = workspacePanels.find((panel) => panel.id === activeId)
    if (activePanel?.type === 'chat') return activePanel.chatId
    return undefined
  })()

  const taskMenuActions = makeTaskMenuActions({
    workspaceReady, currentUserId: vaultSettings.currentUserId ?? '',
    getObjectResult: (kind, id) => objectRepository.getObjectResult(kind, id), isPersisted: isWorkspaceObjectPersisted, unsavedObject: (_kind, id) => recordForPanel('task', id),
    optimisticUpdate: { saveObjectMutation, objectFieldDraftsRef, patchDraft, clearDraftField },
    publishUnsavedTask: (task) => publishLoadedWorkspaceObject('task', task),
    patchDraft,
    reportError: (path, message) => showAppError(appErrorDetailEntry(path, message)),
  })

  const workspaceOverlayMenusDeps = buildWorkspaceOverlayMenusDeps({
    workspaceReady, vaultPath, objectContextMenu, setObjectContextMenu, objectChatMenu, setObjectChatMenu,
    idPopover, setIdPopover,
    objectBulkDeleteAction, objectPinAction, setObjectPinned, objectArchiveAction, setObjectArchived, snoozeTasksToTomorrow,
    navActions, copyText, kindActions,
    cardCreateFromCapture: kindActions.card.cardCreateFromCapture,
    getTaskRecord: (id: string) => byId.task.get(id),
    markTaskUrgent: (id: string) => void taskMenuActions.markTaskUrgent(id),
  })

  const { assistantAdapter } = useAssistantChat({
    workspaceReady, sessionVaultId: vaultId, vaultPath, vaultSettings, chatModel, chatExtractionMode, chatContextForChat, availableModels,
    queryTools, noteById: byId.note, readModel, objectIdTaken,
    chatContextRecord: chatContextRecordLookup(loadedWorkspaceObject, readModelView), chatContextRecordAt: chatContextRecordResolver(loadedWorkspaceObject, readModel, (kind, id) => objectRepository.getObject(kind, id)),
    chatContextPersonId, chatContextProjectId, chatContextChatId, chatContextDate, chatContextNoteExcerpt,
    chatContextPerson, chatContextProject, chatContextTask, chatContextNote, chatContextTranscript,
    chatContextPage, chatContextSource, chatContextChatRow,
    setChatContextPersonId, setChatContextProjectId, setChatContextTaskId, setChatContextNoteId,
    setChatContextNoteExcerpt, setChatContextTranscriptId, setChatContextPageId, setChatContextSourceId, setChatContextChatId,
    setChatContextDate, setChatExtractionMode, setChatModelKey,
    setSelectedObjectId,
    resolveSlashReference, resolveSlashReferenceList, draftField, patchDraft, patchDrafts,
    projectCreateFromButton: (options) => kindActions.project.createObject(options),
    actions: navActions, updateWorkspaceSearch, updateTaskDraft,
    objectReferenceLabel, modelSettledLabel, modelAvailabilityError, personReferenceLabel,
    assistantCommandMetadata, beginModelInvocation, finishModelInvocation, failModelInvocation,
    showChatResponseNotification, showServerConnectionError,
    runChatTaskExtractionRequest, runNaturalTaskCreationRequest,
  })

  const browserExtensionActions = browserExtensionStatus?.browsers.filter((browser) => !browser.installed || browser.needsUpdate) ?? []
  const macShareExtensionAction = macShareSidebarAction(macShareExtensionStatus, platformMethod('macShareExtensionStatus') !== null)
  const { gitBranch, windowFullScreen, sidebarClockNow, windowPinned, toggleWindowPinned } = useWindowChrome()
  useMobileKeyboardInsets()
  const poutineIconSrc = resolvedTheme === 'dark' ? 'poutine-fry-icon-dark.svg' : 'poutine-fry-icon.png'
  const currentVaultName = vaultRecordDisplayName(currentVaultRecord)
  useVaultWindowTitle(currentVaultName, mountedVaults.mounted.length - 1)
  const phoneNavItems = isPhone ? mobileNavigationItems({ advancedMode }) : []
  useIOSNativeChrome({ onMenuTap: () => { setOpenPanelMenu(null); setPhoneMenuOpen((current) => !current) }, menuOpen: phoneMenuOpen, resolvedTheme })
  const markDirtyBaseChangesForIncomingObjects = useCallback((incomingObjects: readonly typeof workspaceObjects[number][]) => {
    const changes = dirtyBaseChangesForIncomingObjects({
      currentObjects: workspaceObjectsRef.current,
      incomingObjects,
      draftFieldsByKey: objectFieldDraftsRef.current, vaultPath,
    })
    if (changes.length === 0) return
    setDirtyDraftBaseChangedByObjectId((current) => {
      let next = current
      for (const change of changes) {
        if (next[change.objectId]) continue
        if (next === current) next = { ...current }
        next[change.objectId] = true
      }
      return next
    })
  }, [objectFieldDraftsRef, vaultPath, workspaceObjectsRef])
  useVaultSaveConflictSurface(vaultPath, (detail) => setDirtyDraftBaseChangedByObjectId((current) => markSaveConflictsAsDirtyBaseChanged(current, detail.objectId)))
  const { applyLoadedVault, openVaultPath, chooseVault, runManualReindex, givePrimaryOwnIdentity, unavailableVaultFolder } = useMountedVaultBoot({ vaultId, path: vaultPath }, {
    reindexStatusPhase: reindexStatus.phase,
    showAppError, resolveAppErrors, setVaultConfigFileErrors: vs.setVaultConfigFileErrors, setVaultSettings, setSystemPromptDraft, systemPromptDraftRef, savedSystemPrompt: vaultSettings.systemPrompt, setCurrentUserDraft,
    setOfficialTaskExtractorConfig, setOfficialTaskExtractorTomlDraft, setSettingsSavedMessage,
    setWorkspaceObjects, setPersistedObjectIds, setPersistedObjectIdsKnown, setSession, setMarkdownDraft,
    setReindexStatus, setWorkspaceReady, setVaultId, setVaultRegistry,
    setWorkspacePanels, setRightWorkspaceTabGroups, setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds,
    setFocusedWorkspacePanelId, setExpandedWorkspacePanelId, setSelectedObjectIds,
    setObjectFieldDrafts, objectFieldDraftsRef,
    clearWorkspacePanelAutosaveTimers,
    resetListPanelState: () => {
      lf.resetListFilters()
      cv.resetCalendarViewFilters()
    },
    localObjectMergeHintsRef,
    flushUnsavedData, readModel, onPrimaryCopy: mountedVaults.notePrimaryCopy,
    onIncomingWorkspaceObjects: (objects) => {
      cacheWorkspaceObjects(objects)
      markDirtyBaseChangesForIncomingObjects(objects)
      adoptDiskBasesForCleanObjects(vaultPath, objects, incomingObjectHasDirtyDraft(workspaceObjectsRef.current, objectFieldDraftsRef.current, vaultPath))
    },
  })
  vaultOpsRef.current = { applyLoadedVault, openVaultPath, chooseVault, runManualReindex, givePrimaryOwnIdentity }


  function runSidebarNewAction(actionId: SidebarNewActionId, mode?: WorkspaceOpenMode) {
    if (actionId === 'new.chat') { openChatAction(navActions, mode ? nextChatId() : undefined, mode); return }
    const appAction = appActionForCommandId(actionId, mode)
    if (appAction) void runAppAction(appAction)
  }

  useAppShellSideEffects({
    expandedWorkspacePanelId, workspacePanels, setExpandedWorkspacePanelId, runAppCommand: late.runAppCommand,
    flushUnsavedData,
    vaultSettingsDirty: settingsDirty, settingsAutosaveKey, workspaceReady, saveSystemPromptSetting,
    appSettingsLoadedRef, appSettingsPatchTracker, tabLayoutPersistenceReady,
    theme, layoutDensity, fontScalePercent,
    selectedModel, ollamaBaseUrl, embeddingModel, transcriptBackend, transcriptLanguage, transcriptOnDeviceOnly, notificationsEnabled, lockEnabled, lockTimeout, vaultPath,
    windowId, vaultId,
    currentWorkspaceTabLayout,
    activeRightWorkspaceTabIds, activeWorkspaceTabId, rightWorkspaceTabGroups,
    workspaceGroupShares, workspaceSplitPercent, sidebarWidth, sidebarCollapsed, sidebarSaved: !ipadCompactWidth,
  })
  usePoutineTestBridge({
    windowId, vaultId, currentVaultRecord, vaultPath, sidebarWidth,
    workspaceGroupShares, activeWorkspaceTabId, activeRightWorkspaceTabIds,
    rightWorkspaceTabGroups, workspacePanels, currentWorkspaceTabLayout,
    flushDirtyObjects: forceSaveDirtyWorkspacePanelsForTests,
  })
  useWorkspaceStartupChrome({
    workspaceReady, tabLayoutPersistenceReady, workspacePanels,
    // Openers set the focused-panel ref synchronously (useWorkspaceTabMutators), before
    // their panel reaches state: a click racing the ready render is seen here.
    hasOpenWorkspacePanel: () => workspacePanelsRef.current.length > 0 || Boolean(focusedWorkspacePanelIdRef.current),
    openWelcomePanel: comp.panelOpeners.openWelcomePanel,
    focusedWorkspacePanelId, activeRightWorkspaceTabIds, activeWorkspaceTabId,
    workspacePanelTitle,
    workspacePanelNativeIcon,
    nativeTitleRefreshKey: phoneNativeTitleRefreshKey,
  })

  const { kindActions: boundKindActions, learnActions } = buildRecordOrchestratorsFromFlat({
    workspaceReady, chatContextPersonId, sessionVaultId: vaultId, vaultPath, records, actions: navActions, deleteSeries: comp.deleteSeries, ...flatByKind(records, 'Records'), readModel, readModelView, objectIdTaken,
    objectFieldDrafts, objectFieldDraftsRef,
    selectedObjectIds, taskById: byId.task, vaultSettings,
    chatContextProjectId, chatContextTaskId, chatContextTranscriptId, chatContextTask,
    patchDrafts, patchDraft, draftField: draftFieldRef, clearDraft, markObjectFieldTouched,
    setObjectFieldDrafts, setObjectSaveErrors, setSelectedObjectId, clearSelectedObjectId: comp.clearSelectedObjectId,
    ...kindPanelOpeners(shellCallbacks(navActions).openObjectKindPanel),
    saveObjectMutation, saveManyObjectMutations,
    isWorkspaceObjectPersisted,
    showAppError, offerMoveProjectChildren, showDeleteBlocked,
    loadObjectReferrers: (ids) => loadSettledReferrerObjects(settleReferrerWrites, readModel, (kind, id) => objectRepository.getObjectResult(kind, id), ids),
    loadObject: (kind, id) => objectRepository.getObject(kind, id),
    loadObjects: (requests) => objectRepository.getObjects(requests),
    loadPersonReferrers: (personIds) => loadSettledReferrerObjects(settleReferrerWrites, readModel, (kind, id) => objectRepository.getObjectResult(kind, id), personIds),
    learnObjectLookups: makeLearnObjectLookups({ readModel, getObjectResult: (kind, id) => objectRepository.getObjectResult(kind, id) }),
    confirmMerge: confirmNoteMerge, confirmMergeTask: confirmTaskMerge, confirmMergePerson: confirmPersonMerge,
    persistMergedVaultSettings: async (updates: { currentUserId: string }) => {
      const newSettings = { ...vaultSettings, ...updates }
      // Current user is device-local (keyed by vault id), never written to the synced settings file.
      await saveCurrentUserForVault(vaultSettingsKeyFor(newSettings, vaultPath), updates.currentUserId)
      setVaultSettings(newSettings)
      setCurrentUserDraft(newSettings.currentUserId)
    },
    chatCreationContext, taskEditorDraft,
    nextTaskSequenceForContext, nextNoteSequenceForTask,
    noteFromChatMessageClip, taskSuggestionDraftText,
    transcriptDraftSave,
    editorStatesFor: comp.objectStateHelpers.editorStatesFor, transcriptHelpersFor: transcriptPanelHelpers.transcriptHelpersFor, routineEditorState: editorStates.routine, reportEditorState: editorStates.report, cardEditorState: editorStates.card, transcription,
    clearObjectEditorState,
    personDraftNameFields,
    pendingSingleReferenceTargets,
  })
  kindActionsRef.current = boundKindActions

  const crud = makeCrud(kindActions, comp.objectDeleteOps)
  const recordActions = buildRecordActions({
    crud, learnActions, kindActions,
    removeJustCreated, saveObjectMutation, publishLoadedWorkspaceObject, invalidateWorkspaceObject,
    updateTaskDraft, snoozeTaskToTomorrow, snoozeTasksToTomorrow, toggleObjectPinned, toggleObjectArchived,
    updateTranscriptTaskSuggestion, removeTranscriptTaskSuggestion,
  })

  // UI-2: the shell chrome's owners register their actions; the chrome runs them through the registry (AR-9).
  registerShellActions(navActions, {
    'shell.toggle-window-pinned': () => toggleWindowPinned(),
    'shell.toggle-app-mode': () => toggleAppMode(),
    'shell.run-command': ({ command }) => runAppCommand(command),
    'shell.open-sidebar-list-tab-menu': ({ event, section }) => openSidebarListTabMenu(event, section),
    'shell.open-sidebar-tab-menu': ({ event, label, onOpen }) => openSidebarTabMenu(event, label, onOpen),
    'shell.open-close-tabs-menu': ({ event }) => openCloseTabsMenu(event),
    'shell.sidebar-new': ({ actionId, mode }) => runSidebarNewAction(actionId, mode),
    'shell.open-browser-extension-installer': ({ browser }) => openBrowserExtensionInstaller(browser),
    'shell.open-mac-share-installer': () => openMacShareExtensionInstaller(),
    'shell.open-browser-extension-target': ({ browser }) => openBrowserExtensionTarget(browser),
    'shell.open-mac-share-target': () => openMacShareExtensionTarget(),
    'object.open-kind-panel': ({ kind, id, mode }) => openObjectKindPanel(kind, id, mode),
    'object.open-link-menu': ({ event, target, open }) => openObjectLinkMenu(event, target, open),
    'object.open-raw-text': ({ title, ownerId, filePath }) => openRawObjectText(title, ownerId, filePath),
    'object.open-report-compare': ({ leftReportId, rightReportId }) => comp.panelOpeners.openReportComparePanel(leftReportId, rightReportId),
    'object.add-person-to-field': ({ target, memberId }) => addPeopleToField(target, memberId),
    'object.remove-person-from-field': ({ target, memberId }) => removePersonFromField(target, memberId),
    'chat.open-menu': ({ event, kind, id, title }) => openObjectChatMenu(event, kind, id, title),
    'chat.open-menu-at': ({ kind, id, title, x, y, contextText, ownerPanelId }) => openObjectChatMenuAt(kind, id, title, x, y, contextText, ownerPanelId),
    'chat.open-raw': ({ remoteId, title }) => openRawChatPanel(remoteId, title),
    'object.open-raw-json': ({ title, path, value }) => openRawJsonPanel(title, path, value),
    'object.open-raw-file': ({ title, path }) => openRawFilePanel(title, path),
    'object.open-editable-raw-file': ({ title, path }) => openEditableRawFilePanel(title, path),
    'object.save-raw-file': ({ filePath, text, expectedText }) => saveRawFile(filePath, text, expectedText),
    'shell.open-background-job': ({ job }) => openBackgroundJobTab(job),
    'shell.reset-view-state': () => resetViewState(),
    'settings.cancel-mlx-download': ({ modelId }) => cancelMlxDownload(modelId),
    'settings.delete-mlx-model': ({ modelId }) => deleteMlxModel(modelId),
    'object.open-context-menu': ({ event, item, options }) => comp.menus.openObjectContextMenu(event, item, options),
    'object.create-inline-task': ({ name, scope, options = {} }) => createInlineQuickAddTask(name, scope, options, {
      readModel, currentUserId: vaultSettings.currentUserId ?? '', createWorkspaceTask: late.createWorkspaceTask, saveManyObjectMutations,
    }),
    'object.create-inline-note': async ({ body, scope, options = {} }) => {
      await createInlineQuickAddNote(body, scope, options, {
        readModel, currentUserId: vaultSettings.currentUserId ?? '', saveObjectMutation, saveManyObjectMutations, openNotePanel,
      })
    },
    'object.open-context-menu-for-targets': ({ event, item, targets, options }) => openObjectContextMenuForTargets(event, item, targets, options),
    'nav.open-list-instance': ({ section, mode }) => openWorkspaceSectionInstance(section, mode),
    'shell.move-focused-tab': ({ direction }) => moveFocusedTabToAdjacentGroup(direction),
    'shell.open-focused-raw': () => openFocusedRawPanel(),
    'shell.open-focused-history': () => openFocusedObjectHistory(),
    'shell.toggle-focused-pinned': () => toggleFocusedObjectPinned(),
    'shell.open-vault-search': ({ text }) => openVaultSearchForText(text),
    'delete.run-set': ({ title, set, options }) => comp.runDeleteSet(title, set, options),
    'delete.open-linker': ({ kind, id }) => comp.openDeleteLinker(kind, id),
    'vault.open-in-vault': ({ vaultId, request }) => mountedVaults.openInVault(vaultId, request),
    'project.toggle-tree-collapsed': ({ id }) => toggleProjectTreeCollapsed(id),
    'shell.save-all-dirty': () => saveAllDirtyRef.current(),
    'object.open-panel': ({ panel, mode, navigation, focusOptions }) => openObjectPanel(panel, mode, navigation, focusOptions),
    'object.remove': ({ targets, label, options }) => comp.removeObjects(targets, label, options),
    'object.open-task-draft': ({ task, options }) => openTaskDraft(task, options),
    'object.open-transcript-draft': ({ record, options }) => openTranscriptDraft(record, options),
    'task.create-workspace': ({ task, options }) => createWorkspaceTask(task, options),
    'person.rename': ({ request }) => renamePerson(request),
    'project.save': ({ record }) => saveProjectRecord(record),
  })
  const chromeInput = {
    openNamedObjectDraft, setFocusedWorkspacePanelId,
    deviceClass, taskEval, taskEvalHost, assistantAdapter, deleteGatePorts: comp.deleteGatePorts, archiveTargets: comp.archiveTargets, deleteOperationPorts: comp.deleteOperationPorts, focusedWorkspacePanelId,
    activeRightWorkspaceTabIds, activeWorkspaceTabId, visibleWorkspacePanelIds, panelFindState, setPanelFindState, panelFindInputRefs,
    personCurrentId, personReferenceLabel, personLookupUnavailableMessage, records,
    recordForPanel, panelPersonName, panelProjectName,
    taskEditorDraft,
    rawPathForObject,
    transcriptProjectDraftValue, transcriptTaskDraftValue,
    transcriptProjectIdFor, transcriptTaskIdFor, projectParticipantIdsFor, personPanelId,
    compareTasksBySequence, compareNotesByTaskSequence,
    editorStates,
    renderObjectHeaderActions, renderObjectHeaderMeta, renderPanelExpandAction, renderPanelFindBar, rawButton,
    renderRelatedNewButton: comp.panelRenderHelpers.renderRelatedNewButton,
    renderRelatedSection: comp.panelRenderHelpers.renderRelatedSection,
    renderRelatedObjectsSection: comp.panelRenderHelpers.renderRelatedObjectsSection,
    renderSchemaInput, renderReferenceOpenButton, objectReferenceLabel, objectReferenceExists,
    renderPeopleObjectReferenceInput, dictatePersonIntoField, transcription,
    vaultPath, preferredNewChatId, recordActions, sidebarCollapsed, isPhone, resolvedTheme, layoutDensity,
    fontScale: effectiveFontScale(deviceClass, fontScalePercent, systemTextScale), fontScalePercent, sidebarWidth, ipadCompactWidth,
    workspaceReady, tabLayoutPersistenceReady,
    windowFullScreen, sidebarClockNow, gitBranch, poutineIconSrc,
    setSidebarCollapsed, setSidebarWidth, phoneMenuOpen, setPhoneMenuOpen,
    phoneTabOverviewPanels: workspacePanels,
    activePhonePanelId, phoneTabOrderIds, workspacePanelTitle, workspacePanelIcon,
    activeWorkspaceSection, primaryNavItems, visibleUtilityNavRows, workspaceSectionMeta, settingsSidebarItem,
    
    windowPinned, advancedMode, 
    showAppError, currentVaultName, unavailableVaultFolder,
    browserExtensionActions, browserExtensionStatus, 
    macShareExtensionAction, 
    activeModelUsageLabel,
    workspaceTabsDeps, workspaceOverlayMenusDeps, listFilterControlsProps,
    commandPaletteOpen, setCommandPaletteOpen, commandPaletteItemsForQuery, commandPaletteSemanticItemsForQuery, semanticIndexNotice, objectHistory, copyText,
    quickEntryRequest, quickEntryWaiting, quickEntryDictation: quickAddDictation, finishQuickEntryRequest, saveManyObjectMutations,
    browserExtensionNotice, setBrowserExtensionNotice, 
    openPanelMenu, setOpenPanelMenu, phoneNavItems, activePhoneSection, navActions,
  }
  const chromeProps = buildAppShellChromeProps(chromeInput)
  return (
    <MountedVaultRuntimesInnerProvider value={mountedVaultRuntimes}>
      <MountedVaultsProvider value={mountedVaults}>
        <MenuActionRegistryProvider registry={menuActionRegistry}>
          <AppShellChrome c={chromeProps} />
          {!isLocked && <QuickCaptureLauncher vaults={mountedVaults.mounted} currentUserId={vaultSettings.currentUserId} />}
          {isLocked && <AppLockScreen onUnlock={unlockApp} biometricType={biometricType} />}
        </MenuActionRegistryProvider>
      </MountedVaultsProvider>
    </MountedVaultRuntimesInnerProvider>
  )
}
