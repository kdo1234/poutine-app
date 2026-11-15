import { type ReactNode } from 'react'
import { GitHistoryPanel } from '../GitHistoryPanel'
import { platformCapability } from '../../platform/platformApi'
import { gitHistorySummaryLabel, type OpenGitHistoryFile } from '../gitHistoryPanelModel'
import { TextButton } from '../TextButton'
import { AssistantChatTabTitle } from '../lazyChatChrome'
import { TabOverviewGrid } from '../PhoneTabOverview'
import { utilityPanelIcon, utilityPanelTitles, utilityPanelVaultLabel } from '../../domain/workspacePanelChrome'
import { vaultNameFromPath } from '../../domain/vaultPathIdentity'
import { noVaultSelectedLabel } from '../../domain/vaultSelection'
import { SchemaPanel } from '../SchemaPanel'
import { JobsPanel } from '../JobsPanel'
import { isTaskEvalJobType, type TaskEvalJobType } from '../../app/backgroundJobKinds'
import { SqlPanel, type SqlPanelProps } from '../SqlPanel'
import { ModelInfoPanel, type ModelInfoPanelProps } from '../ModelInfoPanel'
import { DocsPanel, type DocsPanelProps } from '../DocsPanel'
import type { SyncPanelProps } from '../SyncPanel'
import { LanSyncPanel } from '../LanSyncPanel'
import { LocalIntegrityPanel } from '../LocalIntegrityPanel'
import { FlashcardReviewPanel } from '../FlashcardReviewPanel'
import { LearnCodeGraderBridge } from '../../learn/context/LearnCodeGraderBridge'
import { LearnPanel } from '../../learn/components/LearnPanel'
import { AppAction } from '../../app/appActions'
import { SettingsPanel, type SettingsPanelProps } from '../SettingsPanel'
import type { SchemaInputRenderer } from '../useObjectFieldRenderers'
import { VaultFileBrowserPanel } from './VaultFileBrowserPanel'
import { evalFileName } from '../../eval/taskEvalFiles'
import type { VaultFileEntry } from '../../services/vaultFileBrowser'
import { insertTranscriptValue } from '../../domain/transcriptText'
import { settingsPanelMeta } from '../../app/panelMeta'
import type { PoutineAppCommandId } from '../../platform/appCommandTypes'
import { makeSettingsGitArchiveActions } from '../../app/settingsGitArchiveActions'
import { makeSettingsSecurityActions } from '../../app/settingsSecurityActions'
import type { RenderPanelShell } from '../../app/renderPanelShell'
import type { BackgroundJob, WorkspacePanel, UtilityPanelType } from '../../app/types'
import type { WorkspaceObject } from '../../domain/types'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { AppAction as AppActionModel } from '../../app/appActions'
import { vaultConfigFileProblem } from '../../app/vaultConfigFileErrors'
import { clearVaultSettingsSectionSaved, useVaultSettingsSectionStatuses, type VaultSettingsSection, type VaultSettingsSectionStatuses } from '../../app/vaultSettingsSaveStatus'
import { RefreshActionIcon } from '../ActionIcons'
import type { ActionRegistry } from '../../app/actions/actionRegistry'
import { refreshOllamaAction, reloadOfficialExtractorAction } from '../../app/actions/settingsActions'
import { runPanelAction } from '../../app/panelLifecycle'

export interface UtilityPanelDeps {
  renderPanelShell: RenderPanelShell
  gitHistory: {
    state: Parameters<typeof GitHistoryPanel>[0]['state']
    canLoad: boolean
    loadHistory: () => void | Promise<void>
    loadOlderHistory?: () => void | Promise<void>
    openFileHistory: OpenGitHistoryFile
  }
  /** All state required to build any utility kind's body inline. */
  body: UtilityBodyDeps
}

export interface UtilityJobsDeps {
  backgroundJobs: BackgroundJob[]
  jobsPanelRef: React.MutableRefObject<HTMLElement | null>
  openBackgroundJobTab: (job: BackgroundJob) => Promise<void> | void
  openRawJsonPanel: (title: string, path: string, value: unknown) => Promise<void> | void
  openRawFilePanel: (title: string, path: string) => Promise<void> | void
  openEditableRawFilePanel: (title: string, path: string) => Promise<void> | void
  taskEval: {
    resumeTaskEvalRun: (type: TaskEvalJobType) => void
    stopTaskEvalRun: (type: TaskEvalJobType) => void
  }
}

export interface UtilitySqlDeps {
  workspaceReady: SqlPanelProps['workspaceReady']
  workspaceObjects: readonly WorkspaceObject[]
  sqlQuery: SqlPanelProps['sqlQuery']
  setSqlQuery: SqlPanelProps['setSqlQuery']
  sqlTableNames: SqlPanelProps['sqlTableNames']
  sqlError: SqlPanelProps['sqlError']
  setSqlError: SqlPanelProps['setSqlError']
  sqlResults: SqlPanelProps['sqlResults']
  sqlPanelProps: (panelId: string) => Pick<SqlPanelProps, 'sqlQuery' | 'setSqlQuery' | 'sqlError' | 'setSqlError' | 'sqlResults' | 'runSqlQuery' | 'selectSqlTable'>
}

export interface UtilityModelInfoDeps {
  ollamaInventory: ModelInfoPanelProps['ollamaInventory']
}

export interface UtilityDocsDeps {
  docs: DocsPanelProps['docs']
  activeDoc: DocsPanelProps['activeDoc']
  setActiveDoc: DocsPanelProps['setActiveDoc']
  docSearch: DocsPanelProps['docSearch']
  setDocSearch: DocsPanelProps['setDocSearch']
  transcription: { dictationButton: DocsPanelProps['dictationButton'] }
}

export interface UtilitySyncDeps {
  runAppAction: (action: AppActionModel) => Promise<void> | void
  vaultPath: SyncPanelProps['vaultPath']
  openRawFilePanel: NonNullable<SyncPanelProps['openRawFilePanel']>
  openEditableRawFilePanel: NonNullable<SyncPanelProps['openEditableRawFilePanel']>
}

export interface UtilitySettingsDeps {
  workspaceReady: SettingsPanelProps['workspaceReady']
  vaultPath: SettingsPanelProps['vaultPath']
  selectedModel: SettingsPanelProps['selectedModel']
  ollamaBaseUrl: SettingsPanelProps['ollamaBaseUrl']
  availableModels: SettingsPanelProps['availableModels']
  modelOptionLabel: SettingsPanelProps['modelOptionLabel']
  modelReadinessReason: SettingsPanelProps['modelReadinessReason']
  ollamaModelAvailability: SettingsPanelProps['modelAvailability']
  setSelectedModel: SettingsPanelProps['onSelectModel']
  setOllamaBaseUrl: SettingsPanelProps['onOllamaBaseUrlChange']
  embeddingModel: SettingsPanelProps['embeddingModel']
  setEmbeddingModel: SettingsPanelProps['onEmbeddingModelChange']
  embeddingStatus: SettingsPanelProps['embeddingStatus']
  rebuildEmbeddings: () => unknown
  backgroundEmbeddingConsent?: SettingsPanelProps['backgroundEmbeddingConsent']
  setBackgroundEmbeddingConsent?: SettingsPanelProps['onBackgroundEmbeddingConsentChange']
  tabLayoutPersistenceReady: boolean
  selectedModelChangedBeforeSettingsLoadRef: React.MutableRefObject<boolean>
  ollamaInventoryStatus: SettingsPanelProps['ollamaInventoryStatus']
  pairedOllamaDevices: SettingsPanelProps['pairedOllamaDevices']
  ollamaInventory: SettingsPanelProps['ollamaInventory']
  ollamaInventoryError: SettingsPanelProps['ollamaInventoryError']
  modelInvocationTrackerRef: React.MutableRefObject<{ openParallelRequests: SettingsPanelProps['openParallelRequests'] }>
  activeBackgroundJobCount: SettingsPanelProps['activeBackgroundJobCount']
  mlxModels: SettingsPanelProps['mlxModels']
  downloadMlxModel: SettingsPanelProps['onDownloadMlx']
  cancelMlxDownload: SettingsPanelProps['onCancelMlx']
  deleteMlxModel: SettingsPanelProps['onDeleteMlx']
  recoveryMessage: SettingsPanelProps['recoveryMessage']
  vaultConfigFileErrors: SettingsPanelProps['vaultConfigFileErrors']
  runAppCommand: (id: PoutineAppCommandId) => Promise<void> | void
  theme: SettingsPanelProps['theme']
  setTheme: SettingsPanelProps['onSelectTheme']
  themeChangedBeforeSettingsLoadRef: React.MutableRefObject<boolean>
  layoutDensity: SettingsPanelProps['layoutDensity']
  setLayoutDensity: SettingsPanelProps['onSelectLayoutDensity']
  fontScalePercent: SettingsPanelProps['fontScalePercent']
  setFontScalePercent: SettingsPanelProps['onSelectFontScalePercent']
  resetViewState: SettingsPanelProps['onResetViewState']
  renderSchemaInput: SchemaInputRenderer
  currentUserSettingsField: ObjectFieldSchema
  currentUserDraft: string
  setCurrentUserDraft: (value: string | ((current: string) => string)) => void
  setSettingsSavedMessage: (value: string) => void
  currentUserDraftInvalid: boolean
  systemPromptDraft: string
  setSystemPromptDraft: (value: string | ((current: string) => string)) => void
  transcription: { dictationButton: SettingsPanelProps['systemPromptDictation'] extends ReactNode ? DocsPanelProps['dictationButton'] : never }
  settingsSavedMessage: SettingsPanelProps['settingsSavedMessage']
  officialTaskExtractorTomlDraft: SettingsPanelProps['officialExtractorDraft']
  setOfficialTaskExtractorTomlDraft: SettingsPanelProps['onOfficialExtractorChange']
  transcriptBackend: SettingsPanelProps['transcriptBackend']
  setTranscriptBackend: SettingsPanelProps['onSelectTranscriptBackend']
  transcriptBackendChangedBeforeSettingsLoadRef: React.MutableRefObject<boolean>
  transcriptLanguage: SettingsPanelProps['transcriptLanguage']
  setTranscriptLanguage: SettingsPanelProps['onSelectTranscriptLanguage']
  transcriptLanguageChangedBeforeSettingsLoadRef: React.MutableRefObject<boolean>
  transcriptOnDeviceOnly: SettingsPanelProps['transcriptOnDeviceOnly']
  setTranscriptOnDeviceOnly: SettingsPanelProps['onTranscriptOnDeviceOnlyChange']
  transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef: React.MutableRefObject<boolean>
  lockEnabled: NonNullable<SettingsPanelProps['lockEnabled']>
  setLockEnabled: NonNullable<SettingsPanelProps['onLockEnabledChange']>
  lockTimeout: NonNullable<SettingsPanelProps['lockTimeout']>
  setLockTimeout: NonNullable<SettingsPanelProps['onLockTimeoutChange']>
  biometricType: NonNullable<SettingsPanelProps['biometricType']>
}

export type UtilityBodyDeps =
  UtilityJobsDeps
  & UtilitySqlDeps
  & UtilityModelInfoDeps
  & UtilityDocsDeps
  & UtilitySyncDeps
  & UtilitySettingsDeps
  & UtilityTabsDeps

export interface UtilityTabsDeps {
  tabsOverviewPanels: WorkspacePanel[]
  activeTabsOverviewPanelId: string
  tabsOverviewOrderIds: string[]
  workspacePanelTitle: (panel: WorkspacePanel) => string | undefined
  workspacePanelIcon: (panel: WorkspacePanel) => ReactNode
  navActions: ActionRegistry
}

function renderUtilityBody(utility: Exclude<UtilityPanelType, 'history'>, b: UtilityBodyDeps, panelId: string, settingsSectionStatuses: VaultSettingsSectionStatuses): ReactNode {
  if (utility === 'tabs') return (
    <TabOverviewGrid
      panels={b.tabsOverviewPanels}
      activePanelId={b.activeTabsOverviewPanelId}
      orderPanelIds={b.tabsOverviewOrderIds}
      panelTitle={b.workspacePanelTitle}
      panelTitleContent={(panel, fallbackTitle) => (
        panel.type === 'chat' ? <AssistantChatTabTitle chatId={panel.chatId} /> : fallbackTitle
      )}
      panelIcon={b.workspacePanelIcon}
      onSelectPanel={(panelId) => runPanelAction(b.navActions, 'panel.focus', panelId)}
      onClosePanel={(panelId) => runPanelAction(b.navActions, 'panel.close', panelId)}
      autoScrollToBottom
    />
  )
  if (utility === 'schema') return <SchemaPanel />
  // Code cards grade by running the learner's code in the Learn kernel (design §6).
  if (utility === 'flashcards') return <LearnCodeGraderBridge><FlashcardReviewPanel /></LearnCodeGraderBridge>
  if (utility === 'learn') return <LearnPanel onOpenReview={() => void b.runAppAction(AppAction.openUtility('flashcards'))} />
  if (utility === 'files') return (
    <VaultFileBrowserPanel
      vaultPath={b.vaultPath}
      onOpenFile={(file: VaultFileEntry) => void b.openRawFilePanel(`Raw ${file.relativePath}`, file.path)}
    />
  )
  if (utility === 'integrity') return (
    <LocalIntegrityPanel
      vaultPath={b.vaultPath}
      workspaceObjects={b.workspaceObjects}
    />
  )
  if (utility === 'jobs') return (
    <JobsPanel
      backgroundJobs={b.backgroundJobs}
      jobsPanelRef={b.jobsPanelRef}
      onOpenJob={(job) => void b.openBackgroundJobTab(job)}
      onOpenJobJson={(job) => void b.openRawJsonPanel(evalFileName(job.filePath ?? 'job.json'), job.filePath ?? '', null)}
      onResume={(type) => { if (isTaskEvalJobType(type)) b.taskEval.resumeTaskEvalRun(type) }}
      onStop={(type) => {
        if (type === 'backup') void window.poutine?.cancelBackupVault?.()
        else if (isTaskEvalJobType(type)) b.taskEval.stopTaskEvalRun(type)
      }}
    />
  )
  if (utility === 'sql') return (
    <SqlPanel
      workspaceReady={b.workspaceReady}
      {...b.sqlPanelProps(panelId)}
      sqlTableNames={b.sqlTableNames}
    />
  )
  if (utility === 'model-info') return <ModelInfoPanel ollamaInventory={b.ollamaInventory} />
  if (utility === 'docs') return (
    <DocsPanel
      docs={b.docs} activeDoc={b.activeDoc} setActiveDoc={b.setActiveDoc}
      docSearch={b.docSearch} setDocSearch={b.setDocSearch}
      dictationButton={b.transcription.dictationButton}
    />
  )
  if (utility === 'lan-sync') return (
    <LanSyncPanel
      vaultPath={b.vaultPath}
      openRawFilePanel={b.openRawFilePanel}
      openEditableRawFilePanel={b.openEditableRawFilePanel}
    />
  )
  // settings
  const gitArchiveActions = makeSettingsGitArchiveActions(b.vaultPath)
  const securityActions = makeSettingsSecurityActions()
  // An edit clears the panel's saved line and that section's own "… saved." line (an error stays until fixed).
  const sectionEdited = (section: VaultSettingsSection) => { b.setSettingsSavedMessage(''); clearVaultSettingsSectionSaved(b.vaultPath, section) }
  return <SettingsPanel {...{
    workspaceReady: b.workspaceReady, vaultPath: b.vaultPath, onChooseVault: () => { void b.runAppCommand('file.chooseVault') },
    ...gitArchiveActions,
    ...securityActions,
    selectedModel: b.selectedModel, ollamaBaseUrl: b.ollamaBaseUrl, availableModels: b.availableModels, modelOptionLabel: b.modelOptionLabel, modelReadinessReason: b.modelReadinessReason,
    modelAvailability: b.ollamaModelAvailability,
    onSelectModel: (model: typeof b.selectedModel) => {
      if (!b.tabLayoutPersistenceReady) b.selectedModelChangedBeforeSettingsLoadRef.current = true
      b.setSelectedModel(model)
    },
    onOllamaBaseUrlChange: b.setOllamaBaseUrl,
    embeddingModel: b.embeddingModel,
    onEmbeddingModelChange: b.setEmbeddingModel,
    embeddingStatus: b.embeddingStatus,
    onRebuildEmbeddings: () => void b.rebuildEmbeddings(),
    backgroundEmbeddingConsent: b.backgroundEmbeddingConsent,
    onBackgroundEmbeddingConsentChange: b.setBackgroundEmbeddingConsent,
    ollamaInventoryStatus: b.ollamaInventoryStatus, ollamaInventory: b.ollamaInventory, ollamaInventoryError: b.ollamaInventoryError, pairedOllamaDevices: b.pairedOllamaDevices,
    onRefreshOllama: () => void refreshOllamaAction(b.navActions),
    openParallelRequests: b.modelInvocationTrackerRef.current.openParallelRequests,
    activeBackgroundJobCount: b.activeBackgroundJobCount, mlxModels: b.mlxModels,
    onDownloadMlx: (id: string) => void b.downloadMlxModel(id),
    onCancelMlx: (id: string) => void b.cancelMlxDownload(id),
    onDeleteMlx: (id: string) => void b.deleteMlxModel(id),
    recoveryMessage: b.recoveryMessage, vaultConfigFileErrors: b.vaultConfigFileErrors,
    onRunCommand: (id: PoutineAppCommandId) => void b.runAppCommand(id),
    theme: b.theme,
    onSelectTheme: (id: typeof b.theme) => {
      if (!b.tabLayoutPersistenceReady) b.themeChangedBeforeSettingsLoadRef.current = true
      b.setTheme(id)
    },
    layoutDensity: b.layoutDensity,
    onSelectLayoutDensity: b.setLayoutDensity,
    fontScalePercent: b.fontScalePercent,
    onSelectFontScalePercent: b.setFontScalePercent,
    onResetViewState: () => void b.resetViewState(),
    currentUserField: b.renderSchemaInput({
      field: b.currentUserSettingsField,
      value: b.currentUserDraft,
      dictationId: 'settings:current-user',
      dictationLabel: 'current user',
      // The draft holds the picked person's id (KIND-3); unpicked text stays invalid, never matched by name.
      onChange: (next: unknown) => { b.setCurrentUserDraft(String(next)); sectionEdited('currentUser') },
      invalid: b.currentUserDraftInvalid || settingsSectionStatuses.currentUser?.kind === 'error',
      // CW9: the field's own problem, else its save failure, under the field (never File Errors).
      error: b.currentUserDraftInvalid ? settingsPanelMeta.sections.currentUser.invalidError : settingsSectionStatuses.currentUser?.kind === 'error' ? settingsSectionStatuses.currentUser.message : '',
      inline: true, errorPlacement: 'control', preview: false,
      // FR60: the current user is keyed by settings.yaml's vaultId; while that file can't be read it is not editable.
      disabled: Boolean(vaultConfigFileProblem(b.vaultConfigFileErrors, 'settings')),
    }),
    systemPromptDraft: b.systemPromptDraft,
    onSystemPromptChange: (value: string) => { b.setSystemPromptDraft(value); sectionEdited('systemPrompt') },
    systemPromptDictation: b.transcription.dictationButton('settings:system-prompt', 'system prompt', (text, selection) => {
      b.setSystemPromptDraft((current: string) => insertTranscriptValue(current, text, '\n', selection))
      sectionEdited('systemPrompt')
    }),
    settingsSavedMessage: b.settingsSavedMessage,
    settingsSectionStatuses,
    officialExtractorDraft: b.officialTaskExtractorTomlDraft,
    onOfficialExtractorChange: (value: string) => { b.setOfficialTaskExtractorTomlDraft(value); sectionEdited('extractor') },
    onReloadOfficialExtractor: () => void reloadOfficialExtractorAction(b.navActions),
    onOpenVaultFile: (title: string, path: string) => void b.openEditableRawFilePanel(title, path),
    transcriptBackend: b.transcriptBackend,
    onSelectTranscriptBackend: (id: typeof b.transcriptBackend) => {
      if (!b.tabLayoutPersistenceReady) b.transcriptBackendChangedBeforeSettingsLoadRef.current = true
      b.setTranscriptBackend(id)
    },
    transcriptLanguage: b.transcriptLanguage,
    onSelectTranscriptLanguage: (id: typeof b.transcriptLanguage) => {
      if (!b.tabLayoutPersistenceReady) b.transcriptLanguageChangedBeforeSettingsLoadRef.current = true
      b.setTranscriptLanguage(id)
    },
    transcriptOnDeviceOnly: b.transcriptOnDeviceOnly,
    onTranscriptOnDeviceOnlyChange: (enabled) => {
      if (!b.tabLayoutPersistenceReady) b.transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef.current = true
      b.setTranscriptOnDeviceOnly(enabled)
    },
    lockEnabled: b.lockEnabled,
    onLockEnabledChange: b.setLockEnabled,
    lockTimeout: b.lockTimeout,
    onLockTimeoutChange: b.setLockTimeout,
    biometricType: b.biometricType,
  }} />
}

export function UtilityPanel({ panel, deps }: { panel: Extract<WorkspacePanel, { type: 'utility' }>; deps: UtilityPanelDeps }): ReactNode {
  const utility = panel.utility
  const settingsSectionStatuses = useVaultSettingsSectionStatuses(deps.body.vaultPath)
  const vaultName = deps.body.vaultPath && deps.body.vaultPath !== noVaultSelectedLabel ? vaultNameFromPath(deps.body.vaultPath) : ''
  if (utility === 'history') {
    // A2: an agent-run commit can be reverted on desktop, then History refreshes.
    const agentRunVaultPath = platformCapability('codingAgentSandbox')?.agentRevertRun && vaultName ? deps.body.vaultPath : undefined
    const historyActions = (
      <>
        <span className="git-history-summary">{gitHistorySummaryLabel(deps.gitHistory.state)}</span>
        <TextButton
          disabled={!deps.gitHistory.canLoad || deps.gitHistory.state.status === 'loading' || deps.gitHistory.state.status === 'loading-more'}
          icon={<RefreshActionIcon size={14} />}
          onClick={() => void deps.gitHistory.loadHistory()}
        >
          Refresh
        </TextButton>
      </>
    )
    return deps.renderPanelShell(panel, 'History', utilityPanelIcon('history', 16), <GitHistoryPanel state={deps.gitHistory.state} actions={historyActions} onOpenFileHistory={deps.gitHistory.openFileHistory} onLoadOlder={deps.gitHistory.loadOlderHistory} agentRunVaultPath={agentRunVaultPath} onAgentRunReverted={() => { void deps.gitHistory.loadHistory() }} />, utilityPanelVaultLabel('history', vaultName), undefined, undefined, undefined, true, { bodyRole: 'tool' })
  }
  const bodyClassName = utility === 'tabs' ? 'panel-body-tabs-overview' : undefined
  return deps.renderPanelShell(panel, utilityPanelTitles[utility], utilityPanelIcon(utility, 16), renderUtilityBody(utility, deps.body, panel.id, settingsSectionStatuses), utilityPanelVaultLabel(utility, vaultName), undefined, undefined, undefined, true, { bodyRole: 'tool', bodyClassName })
}
