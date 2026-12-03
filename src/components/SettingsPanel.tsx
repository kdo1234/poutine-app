import { Fragment, Suspense } from 'react'
import { useOptionalMountedVaults } from '../app/contexts/MountedVaultsContext'
import { MountedVaultsSection } from './MountedVaultsSection'
import { preloadableLazy } from './preloadableLazy'
import { settingsPanelMeta } from '../app/panelMeta'
import { urlHost } from '../domain/loopbackUrl'
import { OnDeviceModelsSettings } from './OnDeviceModelsSettings'
import { platformRuntimePolicy, usePlatformUiPolicy } from '../app/platformPolicy'
import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { normalizedOllamaBaseUrl } from '../services/ai'
import { AcknowledgementsSettings } from './AcknowledgementsSettings'
import { ApiKeysSettings } from './ApiKeysSettings'
import { LanOllamaSettings } from './LanOllamaSettings'
import { BrowserHistoryToolSettings } from './BrowserHistoryToolSettings'
import { RunMcpServersSettings } from './RunMcpServersSettings'
import { BrowserClipperPairingSettings } from './BrowserClipperPairingSettings'
import { NoticeCard } from './NoticeCard'
import { NotificationSettings } from './NotificationSettings'
import { PermissionStatesSettings } from './PermissionStatesSettings'
import { resolveAppNotice, useAppNotices } from '../app/appNoticeStore'
import { appNoticeDetailsText } from '../domain/appNotices'
import { appSettingsRecoveryNoticeKey } from '../domain/appSettingsRecovery'
import { useLatestAsync } from '../app/useLatestAsync'
import { PeopleDirectorySettings } from './PeopleDirectorySettings'
import { AgentRuntimeSettings } from './AgentRuntimeSettings'
import { CodingAgentsSettings } from './CodingAgentsSettings'
import { BackgroundSyncSettings } from './BackgroundSyncSettings'
import { HomeArrivalSyncSettings } from './HomeArrivalSyncSettings'
import { AgentRunLogSettings } from './AgentRunLogSettings'
import { ComponentsSettings } from './ComponentsSettings'
import type { ShellSettingBindings } from './TableSettingsSection'
import { LearnFeedbackSettings } from '../learn/feedback/LearnFeedbackSettings'
import { SettingsGroup } from './SettingsGroup'
import { SettingsSectionFilter } from './SettingsSectionFilter'
import { BackupsSettings } from './settings/BackupsSettings'
import { CurrentUserSettings } from './settings/CurrentUserSettings'
import { SystemPromptSettings } from './settings/SystemPromptSettings'
import { RecoveryCenterSettings } from './settings/RecoveryCenterSettings'
import { MobileComponentsSettings } from './settings/MobileComponentsSettings'
import { ModelManagerSettings } from './settings/ModelManagerSettings'
import { ModelSettings } from './settings/ModelSettings'
import { SemanticSearchSettings } from './settings/SemanticSearchSettings'
import { TextRecognitionSettings } from './settings/TextRecognitionSettings'
import { SecuritySettings } from './settings/SecuritySettings'
import { TranscriptSettings } from './settings/TranscriptSettings'
import { OfficialExtractorSettings } from './settings/OfficialExtractorSettings'
import { VaultChooserSettings } from './settings/VaultChooserSettings'
import { ViewStateSettings } from './settings/ViewStateSettings'
import type { SettingsPanelProps } from './settingsPanelProps'
import { sectionsOfGroup, settingsGroupIds, type SettingsSectionContext } from './settingsSections'

// Tracker mirror settings load as their own chunk (startup bundle budget).
const TrackerMirrorSettings = preloadableLazy('TrackerMirrorSettings', async () => (await import('./TrackerMirrorSettings')).default)


export type { SettingsPanelProps }

export function SettingsPanel(props: SettingsPanelProps) {
  const {
    workspaceReady, vaultPath, onChooseVault, onCreateGitArchive, onListGitArchives, onExtractGitArchive, onRestoreGitArchiveExtract, onRestoreGitArchiveExtractFresh, onDeleteGitArchiveItem, onOpenGitArchiveItem, onShowRestoreLeftovers,
    onPickBackupFolder, onGetBackupFolderInfo, onClearCustomBackupFolder,
    onBackupProgress, onExtractProgress, onRestoreProgress, onArchiveOperation, onCancelBackupOperation,
    selectedModel, ollamaBaseUrl, availableModels, modelOptionLabel, modelReadinessReason, onSelectModel, onOllamaBaseUrlChange,
    ollamaInventoryStatus, ollamaInventory, ollamaInventoryError, pairedOllamaDevices, onRefreshOllama,
    embeddingModel, onEmbeddingModelChange, embeddingStatus, onRebuildEmbeddings,
    backgroundEmbeddingConsent, onBackgroundEmbeddingConsentChange,
    openParallelRequests, activeBackgroundJobCount,
    mlxModels, onDownloadMlx, onCancelMlx, onDeleteMlx,
    recoveryMessage, vaultConfigFileErrors, onRunCommand,
    theme, onSelectTheme, layoutDensity, onSelectLayoutDensity, fontScalePercent, onSelectFontScalePercent, onResetViewState,
    currentUserField,
    systemPromptDraft, onSystemPromptChange, systemPromptDictation, settingsSavedMessage, settingsSectionStatuses = {},
    officialExtractorDraft, onOfficialExtractorChange, onReloadOfficialExtractor, onOpenVaultFile,
    transcriptBackend, onSelectTranscriptBackend,
    transcriptLanguage, onSelectTranscriptLanguage,
    transcriptOnDeviceOnly, onTranscriptOnDeviceOnlyChange,
    lockEnabled, onLockEnabledChange, lockTimeout, onLockTimeoutChange, biometricType,
    onGetSecurityPosture, onOpenFileVaultSettings,
  } = props
  const platform = usePlatformUiPolicy()
  const appNotices = useAppNotices()
  const settingsRecoveryNotice = appNotices.find((notice) => notice.key === appSettingsRecoveryNoticeKey)
  const mobileBuild = platformRuntimePolicy().isMobileBuild
  const mountedVaults = useOptionalMountedVaults()
  const shellBindings: ShellSettingBindings = {
    theme: { value: theme, onSelect: onSelectTheme },
    layoutDensity: { value: layoutDensity, onSelect: onSelectLayoutDensity },
    fontScalePercent: { value: fontScalePercent, onSelect: onSelectFontScalePercent },
  }
  // ST6: always shown; a Mac without Touch ID unlocks with its password (promptTouchID asks for user presence).
  const showLockControls = Boolean(onLockEnabledChange)
  const normalizedOllamaBaseUrlValue = normalizedOllamaBaseUrl(ollamaBaseUrl)
  const embeddingHost = urlHost(normalizedOllamaBaseUrlValue)
  // SE7: the security posture is an owned load; a failure keeps the Security section with Retry.
  const securityPostureLoad = useLatestAsync(onGetSecurityPosture, [vaultPath])
  const securityShown = Boolean(showLockControls || (onGetSecurityPosture && !(securityPostureLoad.state.phase === 'ready' && securityPostureLoad.state.value === null)))
  const components = {
    vault: () => <VaultChooserSettings vaultPath={vaultPath} onChooseVault={onChooseVault} platform={platform} />,
    backups: () => (
      <BackupsSettings
        workspaceReady={workspaceReady}
        vaultPath={vaultPath}
        onCreateGitArchive={onCreateGitArchive}
        onListGitArchives={onListGitArchives}
        onExtractGitArchive={onExtractGitArchive}
        onRestoreGitArchiveExtract={onRestoreGitArchiveExtract}
        onRestoreGitArchiveExtractFresh={onRestoreGitArchiveExtractFresh}
        onDeleteGitArchiveItem={onDeleteGitArchiveItem}
        onOpenGitArchiveItem={onOpenGitArchiveItem}
        onShowRestoreLeftovers={onShowRestoreLeftovers}
        onPickBackupFolder={onPickBackupFolder}
        onGetBackupFolderInfo={onGetBackupFolderInfo}
        onClearCustomBackupFolder={onClearCustomBackupFolder}
        onBackupProgress={onBackupProgress}
        onExtractProgress={onExtractProgress}
        onRestoreProgress={onRestoreProgress}
        onArchiveOperation={onArchiveOperation}
        onCancelBackupOperation={onCancelBackupOperation}
        platform={platform}
      />
    ),
    model: () => (
      <ModelSettings
        selectedModel={selectedModel}
        availableModels={availableModels}
        modelReadinessReason={modelReadinessReason}
        modelOptionLabel={modelOptionLabel}
        onSelectModel={onSelectModel}
      />
    ),
    modelManager: () => (
      <ModelManagerSettings
        selectedModel={selectedModel}
        ollamaBaseUrl={ollamaBaseUrl}
        onOllamaBaseUrlChange={onOllamaBaseUrlChange}
        ollamaInventoryStatus={ollamaInventoryStatus}
        ollamaInventory={ollamaInventory}
        ollamaInventoryError={ollamaInventoryError}
        onRefreshOllama={onRefreshOllama}
        onRunCommand={onRunCommand}
        openParallelRequests={openParallelRequests}
        activeBackgroundJobCount={activeBackgroundJobCount}
        platform={platform}
        embeddingHost={embeddingHost}
      />
    ),
    semanticSearch: () => (
      <SemanticSearchSettings
        workspaceReady={workspaceReady}
        ollamaInventory={ollamaInventory}
        embeddingModel={embeddingModel}
        onEmbeddingModelChange={onEmbeddingModelChange}
        embeddingStatus={embeddingStatus}
        onRebuildEmbeddings={onRebuildEmbeddings}
        backgroundEmbeddingConsent={backgroundEmbeddingConsent}
        onBackgroundEmbeddingConsentChange={onBackgroundEmbeddingConsentChange}
        embeddingHost={embeddingHost}
      />
    ),
    textRecognition: () => (
      <TextRecognitionSettings ollamaBaseUrl={ollamaBaseUrl} ollamaInventory={ollamaInventory} ollamaInventoryError={ollamaInventoryError} onRefreshOllama={onRefreshOllama} />
    ),
    componentsPane: () => (
      <MobileComponentsSettings
        mlxModels={mlxModels}
        selectedModel={selectedModel}
        onDownloadMlx={onDownloadMlx}
        onCancelMlx={onCancelMlx}
        onDeleteMlx={onDeleteMlx}
        onSelectModel={onSelectModel}
      />
    ),
    recoveryCenter: () => (
      <RecoveryCenterSettings
        recoveryMessage={recoveryMessage}
        onRunCommand={onRunCommand}
        appNotices={appNotices}
      />
    ),
    viewState: () => <ViewStateSettings onResetViewState={onResetViewState} />,
    currentUser: () => <CurrentUserSettings currentUserField={currentUserField} settingsSectionStatuses={settingsSectionStatuses} />,
    systemPrompt: () => (
      <SystemPromptSettings
        workspaceReady={workspaceReady}
        vaultPath={vaultPath}
        systemPromptDraft={systemPromptDraft}
        onSystemPromptChange={onSystemPromptChange}
        systemPromptDictation={systemPromptDictation}
        settingsSavedMessage={settingsSavedMessage}
        settingsSectionStatuses={settingsSectionStatuses}
        onOpenVaultFile={onOpenVaultFile}
        vaultConfigFileErrors={vaultConfigFileErrors}
      />
    ),
    officialExtractor: () => (
      <OfficialExtractorSettings
        workspaceReady={workspaceReady}
        officialExtractorDraft={officialExtractorDraft}
        onOfficialExtractorChange={onOfficialExtractorChange}
        onReloadOfficialExtractor={onReloadOfficialExtractor}
        onOpenVaultFile={onOpenVaultFile}
        vaultConfigFileErrors={vaultConfigFileErrors}
        settingsSectionStatuses={settingsSectionStatuses}
      />
    ),
    transcript: () => (
      <TranscriptSettings
        transcriptBackend={transcriptBackend}
        onSelectTranscriptBackend={onSelectTranscriptBackend}
        transcriptLanguage={transcriptLanguage}
        onSelectTranscriptLanguage={onSelectTranscriptLanguage}
        transcriptOnDeviceOnly={transcriptOnDeviceOnly}
        onTranscriptOnDeviceOnlyChange={onTranscriptOnDeviceOnlyChange}
        mobileBuild={mobileBuild}
        platform={platform}
      />
    ),
    security: () => (
      <SecuritySettings
        onGetSecurityPosture={onGetSecurityPosture}
        onOpenFileVaultSettings={onOpenFileVaultSettings}
        lockEnabled={lockEnabled}
        onLockEnabledChange={onLockEnabledChange}
        lockTimeout={lockTimeout}
        onLockTimeoutChange={onLockTimeoutChange}
        biometricType={biometricType}
        mobileBuild={mobileBuild}
        securityPostureLoad={securityPostureLoad}
        showLockControls={showLockControls}
      />
    ),
    mountedVaults: () => (mountedVaults ? <MountedVaultsSection controller={mountedVaults} /> : null),
    onDeviceModels: () => (
          <OnDeviceModelsSettings
            ollamaBaseUrl={ollamaBaseUrl}
            ollamaInventory={ollamaInventory}
            onRefreshOllama={onRefreshOllama}
            selectedModel={selectedModel}
            onSelectModel={onSelectModel}
            embeddingModel={embeddingModel}
          />
    ),
    browserHistoryTool: () => <BrowserHistoryToolSettings />,
    runMcpServers: () => <RunMcpServersSettings />,
    browserClipperPairing: () => <BrowserClipperPairingSettings />,
    peopleDirectory: () => <PeopleDirectorySettings vaultPath={vaultPath} workspaceReady={workspaceReady} />,
    backgroundSync: () => <BackgroundSyncSettings />,
    lanOllama: () => <LanOllamaSettings devices={pairedOllamaDevices} />,
    apiKeys: () => <ApiKeysSettings />,
    agentRuntime: () => <AgentRuntimeSettings />,
    codingAgents: () => <CodingAgentsSettings />,
    components: () => <ComponentsSettings ollamaInventory={ollamaInventory} vaultPath={vaultPath} />,
    agentRunLog: () => <AgentRunLogSettings vaultPath={vaultPath} />,
    trackerMirror: () => <Suspense fallback={null}><TrackerMirrorSettings vaultPath={vaultPath} /></Suspense>,
    homeArrival: () => <HomeArrivalSyncSettings />,
    notifications: () => <NotificationSettings />,
    permissionStates: () => <PermissionStatesSettings />,
    learnFeedback: () => <LearnFeedbackSettings />,
    acknowledgements: () => <AcknowledgementsSettings />,
  }
  const sectionContext: SettingsSectionContext = {
    mobileBuild,
    workspaceReady,
    hasMountedVaults: mountedVaults !== null && mountedVaults !== undefined,
    lanSync: platform.capabilities.lanSync,
    recognizeImageText: generatedPlatformCapabilities(platform.deviceClass).recognizeImageText,
    securityShown,
    components,
    shellBindings,
  }
  return (
    <section className="settings-panel">
      <div className="settings-content">
        {settingsRecoveryNotice ? (
          // ST3: the one-time banner for damaged or unwritable settings files (the same notice as the tray's).
          <NoticeCard
            title={settingsRecoveryNotice.title}
            heading={settingsRecoveryNotice.title}
            message={settingsRecoveryNotice.message}
            reference={settingsRecoveryNotice.ref}
            onCopy={() => void navigator.clipboard?.writeText(appNoticeDetailsText(settingsRecoveryNotice))}
            onDismiss={() => resolveAppNotice(settingsRecoveryNotice.key)}
          />
        ) : null}
        <SettingsSectionFilter>
          {settingsGroupIds.map((group) => (
            <SettingsGroup key={group} title={settingsPanelMeta.groups[group]}>
              {sectionsOfGroup(group, sectionContext).map(({ id, node }) => <Fragment key={id}>{node}</Fragment>)}
            </SettingsGroup>
          ))}
        </SettingsSectionFilter>
      </div>
    </section>
  )
}



