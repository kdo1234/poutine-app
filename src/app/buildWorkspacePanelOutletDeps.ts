import type { WorkspacePanelOutletDeps } from '../components/WorkspacePanelOutlet'
import { reindexVaultAction } from './actions/vaultActions'
import { refreshOllamaAction } from './actions/settingsActions'
import type { ActiveChatPanelDeps } from '../components/ActiveChatPanel'
import type { UtilityBodyDeps } from '../components/panels/UtilityPanel'
import { shellCallbacks } from './actions/shellActions'
import type { ActionRegistry } from './actions/actionRegistry'
import { readVaultFile, subscribeVaultFileChanged } from '../services/vaultFileRead'

/**
 * Builds the WorkspacePanelOutletDeps bag from a flat parameter object. The
 * caller still owns the underlying state; this helper merely composes the
 * nested per-kind sub-bags so AppShell.tsx doesn't carry the 60-line literal.
 *
 * All parameters are typed as the helper-bag fields they end up at.
 */
interface BuildWorkspacePanelOutletDepsArgs {
  activeChatPanelDeps: ActiveChatPanelDeps
  renderListBody: WorkspacePanelOutletDeps['list']['renderListBody']
  renderPanelShell: WorkspacePanelOutletDeps['utility']['renderPanelShell']
  gitHistory: WorkspacePanelOutletDeps['utility']['gitHistory']
  utilityBody: WorkspacePanelOutletDeps['utility']['body']
  evalBody: WorkspacePanelOutletDeps['eval']
  copyText: WorkspacePanelOutletDeps['raw']['copyText']
  rawPathForObject: WorkspacePanelOutletDeps['raw']['rawPathForObject']
  saveRawFile: WorkspacePanelOutletDeps['raw']['saveRawFile']
  dateBody: Omit<WorkspacePanelOutletDeps['date'], 'renderPanelShell'>
  objectHistory: WorkspacePanelOutletDeps['objectHistory']
  welcome: WorkspacePanelOutletDeps['welcome']
  updateBrowserPanel: WorkspacePanelOutletDeps['browser']['updateBrowserPanel']
}

function buildWorkspacePanelOutletDeps(args: BuildWorkspacePanelOutletDepsArgs): WorkspacePanelOutletDeps {
  return {
    chat: { activeChatPanelDeps: args.activeChatPanelDeps },
    list: { renderListBody: args.renderListBody },
    utility: {
      renderPanelShell: args.renderPanelShell,
      gitHistory: args.gitHistory,
      body: args.utilityBody,
    },
    eval: { ...args.evalBody, renderPanelShell: args.renderPanelShell },
    raw: { readRawFile: readVaultFile, subscribeRawFileChanged: subscribeVaultFileChanged, rawPathForObject: args.rawPathForObject, copyText: args.copyText, saveRawFile: args.saveRawFile, renderPanelShell: args.renderPanelShell },
    date: { ...args.dateBody, renderPanelShell: args.renderPanelShell },
    objectHistory: args.objectHistory,
    welcome: args.welcome,
    browser: { renderPanelShell: args.renderPanelShell, updateBrowserPanel: args.updateBrowserPanel },
  }
}

/**
 * Wave 12: flat-arg variant. Accepts every value individually and assembles
 * the per-kind sub-bags here. AppShell.tsx then passes one densely-packed
 * shorthand object instead of the 50-line nested literal.
 */
export interface WorkspacePanelOutletFlatDeps extends Omit<
  UtilityBodyDeps,
  'runAppCommand' | 'runAppAction' | 'openBackgroundJobTab' | 'openRawJsonPanel' | 'openRawFilePanel' | 'openEditableRawFilePanel' | 'cancelMlxDownload' | 'deleteMlxModel' | 'resetViewState'
> {
  activeChatPanelDeps: ActiveChatPanelDeps
  renderListBody: WorkspacePanelOutletDeps['list']['renderListBody']
  renderPanelShell: WorkspacePanelOutletDeps['utility']['renderPanelShell']
  gitHistoryState: WorkspacePanelOutletDeps['utility']['gitHistory']['state']
  gitHistoryCanLoad: WorkspacePanelOutletDeps['utility']['gitHistory']['canLoad']
  gitHistoryLoadHistory: WorkspacePanelOutletDeps['utility']['gitHistory']['loadHistory']
  gitHistoryLoadOlderHistory: WorkspacePanelOutletDeps['utility']['gitHistory']['loadOlderHistory']
  gitHistoryOpenFileHistory: WorkspacePanelOutletDeps['utility']['gitHistory']['openFileHistory']
  taskEval: WorkspacePanelOutletDeps['eval']['taskEval'] & UtilityBodyDeps['taskEval']
  rawButton: WorkspacePanelOutletDeps['eval']['rawButton']
  renderPanelSaveAction: WorkspacePanelOutletDeps['eval']['renderPanelSaveAction']
  copyText: WorkspacePanelOutletDeps['raw']['copyText']
  rawPathForObject: WorkspacePanelOutletDeps['raw']['rawPathForObject']
  objectHistory: Omit<WorkspacePanelOutletDeps['objectHistory'], 'resolvedTheme' | 'navActions'>
  resolvedTheme: WorkspacePanelOutletDeps['objectHistory']['resolvedTheme']
  navActions: ActionRegistry
  availableModels: UtilityBodyDeps['availableModels']
  selectedModel: UtilityBodyDeps['selectedModel']
  ollamaBaseUrl: UtilityBodyDeps['ollamaBaseUrl']
  embeddingModel: UtilityBodyDeps['embeddingModel']
  setEmbeddingModel: UtilityBodyDeps['setEmbeddingModel']
  embeddingStatus: UtilityBodyDeps['embeddingStatus']
  rebuildEmbeddings: UtilityBodyDeps['rebuildEmbeddings']
  backgroundEmbeddingConsent?: UtilityBodyDeps['backgroundEmbeddingConsent']
  setBackgroundEmbeddingConsent?: UtilityBodyDeps['setBackgroundEmbeddingConsent']
  modelOptionLabel: UtilityBodyDeps['modelOptionLabel']
  modelReadinessReason: UtilityBodyDeps['modelReadinessReason']
  tabsOverviewPanels: UtilityBodyDeps['tabsOverviewPanels']
  activeTabsOverviewPanelId: UtilityBodyDeps['activeTabsOverviewPanelId']
  tabsOverviewOrderIds: UtilityBodyDeps['tabsOverviewOrderIds']
  workspacePanelTitle: UtilityBodyDeps['workspacePanelTitle']
  workspacePanelIcon: UtilityBodyDeps['workspacePanelIcon']
  reindexStatusPhase: WorkspacePanelOutletDeps['welcome']['reindexPhase']
  reindexStatusLabel: string
  calendarEntriesForDate: WorkspacePanelOutletDeps['date']['calendarEntriesForDate']
  calendarFilters: WorkspacePanelOutletDeps['date']['calendarFilters']
  updateCalendarFilter: WorkspacePanelOutletDeps['date']['updateCalendarFilter']
  renderDockList: WorkspacePanelOutletDeps['date']['renderDockList']
  renderAddTaskRow?: WorkspacePanelOutletDeps['date']['renderAddTaskRow']
  renderDockListSelectionToggle: WorkspacePanelOutletDeps['date']['renderDockListSelectionToggle']
  updateBrowserPanel: WorkspacePanelOutletDeps['browser']['updateBrowserPanel']
}

export function buildWorkspacePanelOutletDepsFromFlat(f: WorkspacePanelOutletFlatDeps): WorkspacePanelOutletDeps {
  const shell = shellCallbacks(f.navActions)
  return buildWorkspacePanelOutletDeps({
    activeChatPanelDeps: f.activeChatPanelDeps,
    renderListBody: f.renderListBody,
    renderPanelShell: f.renderPanelShell,
    gitHistory: { state: f.gitHistoryState, canLoad: f.gitHistoryCanLoad, loadHistory: f.gitHistoryLoadHistory, loadOlderHistory: f.gitHistoryLoadOlderHistory, openFileHistory: f.gitHistoryOpenFileHistory },
    utilityBody: {
      backgroundJobs: f.backgroundJobs, jobsPanelRef: f.jobsPanelRef,
      openBackgroundJobTab: shell.openBackgroundJobTab,
      openRawJsonPanel: shell.openRawJsonPanel,
      openRawFilePanel: shell.openRawFilePanel,
      openEditableRawFilePanel: shell.openEditableRawFilePanel,
      taskEval: { resumeTaskEvalRun: f.taskEval.resumeTaskEvalRun, stopTaskEvalRun: f.taskEval.stopTaskEvalRun },
      workspaceReady: f.workspaceReady, workspaceObjects: f.workspaceObjects,
      sqlQuery: f.sqlQuery, setSqlQuery: f.setSqlQuery,
      sqlTableNames: f.sqlTableNames, sqlError: f.sqlError, setSqlError: f.setSqlError,
      sqlResults: f.sqlResults,
      sqlPanelProps: f.sqlPanelProps,
      ollamaInventory: f.ollamaInventory,
      docs: f.docs, activeDoc: f.activeDoc, setActiveDoc: f.setActiveDoc,
      docSearch: f.docSearch, setDocSearch: f.setDocSearch,
      runAppAction: shell.runAppAction,
      vaultPath: f.vaultPath,
      selectedModel: f.selectedModel, ollamaBaseUrl: f.ollamaBaseUrl, availableModels: f.availableModels,
      modelOptionLabel: f.modelOptionLabel, modelReadinessReason: f.modelReadinessReason, ollamaModelAvailability: f.ollamaModelAvailability,
      setSelectedModel: f.setSelectedModel, setOllamaBaseUrl: f.setOllamaBaseUrl, tabLayoutPersistenceReady: f.tabLayoutPersistenceReady,
      embeddingModel: f.embeddingModel, setEmbeddingModel: f.setEmbeddingModel,
      embeddingStatus: f.embeddingStatus, rebuildEmbeddings: f.rebuildEmbeddings,
      backgroundEmbeddingConsent: f.backgroundEmbeddingConsent, setBackgroundEmbeddingConsent: f.setBackgroundEmbeddingConsent,
      selectedModelChangedBeforeSettingsLoadRef: f.selectedModelChangedBeforeSettingsLoadRef,
      ollamaInventoryStatus: f.ollamaInventoryStatus, ollamaInventoryError: f.ollamaInventoryError, pairedOllamaDevices: f.pairedOllamaDevices,
      modelInvocationTrackerRef: f.modelInvocationTrackerRef,
      activeBackgroundJobCount: f.activeBackgroundJobCount, mlxModels: f.mlxModels,
      downloadMlxModel: f.downloadMlxModel, cancelMlxDownload: shell.cancelMlxDownload,
      deleteMlxModel: shell.deleteMlxModel,
      recoveryMessage: f.recoveryMessage, vaultConfigFileErrors: f.vaultConfigFileErrors,
      runAppCommand: shell.runAppCommand,
      theme: f.theme, setTheme: f.setTheme,
      themeChangedBeforeSettingsLoadRef: f.themeChangedBeforeSettingsLoadRef,
      layoutDensity: f.layoutDensity, setLayoutDensity: f.setLayoutDensity,
      fontScalePercent: f.fontScalePercent, setFontScalePercent: f.setFontScalePercent,
      resetViewState: shell.resetViewState,
      renderSchemaInput: f.renderSchemaInput, currentUserSettingsField: f.currentUserSettingsField,
      currentUserDraft: f.currentUserDraft, setCurrentUserDraft: f.setCurrentUserDraft,
      setSettingsSavedMessage: f.setSettingsSavedMessage,
      currentUserDraftInvalid: f.currentUserDraftInvalid,
      systemPromptDraft: f.systemPromptDraft, setSystemPromptDraft: f.setSystemPromptDraft,
      transcription: f.transcription, settingsSavedMessage: f.settingsSavedMessage,
      officialTaskExtractorTomlDraft: f.officialTaskExtractorTomlDraft,
      setOfficialTaskExtractorTomlDraft: f.setOfficialTaskExtractorTomlDraft,
      transcriptBackend: f.transcriptBackend, setTranscriptBackend: f.setTranscriptBackend,
      transcriptBackendChangedBeforeSettingsLoadRef: f.transcriptBackendChangedBeforeSettingsLoadRef,
      transcriptLanguage: f.transcriptLanguage, setTranscriptLanguage: f.setTranscriptLanguage,
      transcriptLanguageChangedBeforeSettingsLoadRef: f.transcriptLanguageChangedBeforeSettingsLoadRef,
      transcriptOnDeviceOnly: f.transcriptOnDeviceOnly,
      setTranscriptOnDeviceOnly: f.setTranscriptOnDeviceOnly,
      transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef: f.transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef,
      lockEnabled: f.lockEnabled, setLockEnabled: f.setLockEnabled,
      lockTimeout: f.lockTimeout, setLockTimeout: f.setLockTimeout,
      biometricType: f.biometricType,
      tabsOverviewPanels: f.tabsOverviewPanels,
      activeTabsOverviewPanelId: f.activeTabsOverviewPanelId,
      tabsOverviewOrderIds: f.tabsOverviewOrderIds,
      workspacePanelTitle: f.workspacePanelTitle,
      workspacePanelIcon: f.workspacePanelIcon,
      navActions: f.navActions,
    },
    evalBody: {
      taskEval: f.taskEval, rawButton: f.rawButton, renderPanelSaveAction: f.renderPanelSaveAction,
      openRawJsonPanel: shell.openRawJsonPanel,
      renderPanelShell: f.renderPanelShell,
    },
    copyText: f.copyText, rawPathForObject: f.rawPathForObject, saveRawFile: shell.saveRawFile,
    objectHistory: { ...f.objectHistory, resolvedTheme: f.resolvedTheme, navActions: f.navActions },
    welcome: {
      availableModelCount: f.availableModels.length,
      selectedModelLabel: f.modelOptionLabel(f.selectedModel),
      reindexPhase: f.reindexStatusPhase,
      indexError: f.reindexStatusPhase === 'error' ? f.reindexStatusLabel : undefined,
      onChooseVault: () => shell.runAppCommand('file.chooseVault'),
      onRebuildIndex: () => reindexVaultAction(f.navActions),
      onRefreshModels: () => refreshOllamaAction(f.navActions),
    },
    dateBody: {
      workspaceReady: f.workspaceReady, calendarEntriesForDate: f.calendarEntriesForDate,
      calendarFilters: f.calendarFilters, updateCalendarFilter: f.updateCalendarFilter,
      renderDockList: f.renderDockList, renderAddTaskRow: f.renderAddTaskRow, renderDockListSelectionToggle: f.renderDockListSelectionToggle,
      navActions: f.navActions,
    },
    updateBrowserPanel: f.updateBrowserPanel,
  })
}
