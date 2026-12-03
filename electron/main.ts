import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain as electronIpcMain, Menu, MessageChannelMain, nativeImage, nativeTheme, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, ShareMenu, shell, systemPreferences, Tray, utilityProcess, webContents, WebContentsView, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type MessageBoxOptions, type OpenDialogOptions, type Rectangle, type SaveDialogOptions } from 'electron'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { lstat, mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { tmpdir, totalmem } from 'node:os'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import { mlxModelCatalog } from '../src/config/appConfig'
import { isMissingFileError } from '../src/domain/errorText/errorCore'
import { createVaultInstanceLocks, defaultProcessStartTime } from './vaultInstanceLock'
import { pidAlive } from './processStartTime'
import { armExitWatchdog, commandStarts, killTree, processSupervisor, quitOnTerminationSignal, spawnDetached, spawnSupervised } from './processSupervisor'
import type { TranscriptBackend, TranscriptLanguage, VaultChangeEvent } from '../src/domain/types'
import { isRuntimeInternalVaultPath } from '../src/domain/runtimeInternalPaths'
import { captureSource } from '../src/domain/captureSource'
import { nowDate, nowIso, nowMs } from '../src/domain/dateKeys'
import { readRawSetting, readSetting } from '../src/domain/settings/readSetting'
import { nonRendererKeysIn } from '../src/domain/settings/settingPatch'
import { carryAdoptedVaultSettings, vaultIdAdoptionFrom } from '../src/domain/vaultIdAdoption'
import { cascadedWindowFrame, restoredWindowFrame, windowMinimumSize } from './windowGeometry'
import { applyAppearanceTheme, repaintWindowBackgrounds, windowBackgroundColor } from './appearanceTheme'
import { webSearchUrl, sanitizeBrowserNavigationUrl } from '../src/domain/browserAddress'
import { imageExtensionFor } from '../src/domain/mediaTypes'
import { browserClipProbeWorldId, createBrowserHost, type BrowserHost, type BrowserViewAdapter, type BrowserViewEventHandlers } from './browserHost'
import { browserHistoryFilePath, createBrowserHistoryStore } from './browserHistoryStore'
import { isSyncEvent, type SyncCommand, type SyncCommandName, type SyncEvent } from '../src/app/syncBridge'
import { forRenderer, isRendererVisibleLanSyncEvent, lanSyncEventVaultRoot } from './lanSyncEventTags'
import { wireLanSyncWakeTriggers } from './lanSyncWakeTriggers'
import { createLanBackgroundSyncHost, lanBackgroundSyncStatusChannel, registerLanBackgroundSyncIpc, type LanBackgroundSyncHost } from './lanBackgroundSync'
import { helperRequestRetry, requestWithHelperRetries } from './lanSyncHelperRequest'
import { backoffDelayMs, mayRetry, type BackoffPolicy } from '../src/domain/backoff'
import { errorMessageOr, errorMessage, followAbort, withTimeout } from '../src/domain/errors'
import { splitHelperLine, type HelperPairingInvitation } from './lanSyncPairingInvitation'
import { LanSyncRepoSet, helperRepoChanges, isLastOpenWindow, releaseStoppedVaultRoots } from './lanSyncRepoSet'
import { windowCloseAction, windowToShowOnActivate } from './lastWindowClosePolicy'
import { windowChromeOptions } from './windowChromePolicy'
import { agentLaunchFor, clipServerPortFor, createDesktopSecretStore, desktopRuntime, fileIntakeFor, installResidentTray, loginSwitch, ollamaRestartFor, quitsWhenLastWindowCloses, registerPoutineProtocol, remoteGitFor, speechFeature, spawnsMachOHelpers, userPresenceFor } from './platform/desktopFeatures'
import { runWindowsRemoteSyncRound, type WindowsRemoteSyncCommand } from './platform/win32/remoteSyncRound'
import { runGitRemoteProcess } from './platform/win32/remoteGitSession'
import { gitRemoteConflictEvents } from './gitRemoteConflicts'
import { syncCommandRoute, unsupportedSyncCommandMessage } from './platform/syncCommandRoutes'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'
import { createRemoteSyncConfigState } from './remoteSyncConfigState'
import { commandMenuLabel, poutineCommandDefinitions } from '../src/app/commandDefinitions'
import { chordForPlatform } from '../src/app/keyboardMatch'
import type { PoutineAppCommand, PoutineAppCommandId } from '../src/platform/appCommandTypes'
import { electronClipboardReaders, quickEntryCommandFromClipboardReaders } from './quickEntryClipboardCommand'
import { createSandboxAgentHost, registerSandboxAgentIpc, sandboxAgentAppQuitReason, sandboxAgentRuntimeRemovedReason } from './sandboxAgentHost'
import { createAgentRunServices } from './agentRunServices'
import { agentRunFailedNotice } from './agentRunFailedNotice'
import { browserDownloadFailedNotice } from './browserDownloadFailedNotice'
import { textRecognitionPreparingNotice } from './textRecognitionPreparingNotice'
import { deliverMainFailure, showRestartFailureBox } from './mainFailureNotice'
import { repoWriteLockHeldByLiveWriter, withRecoveredRepoWriteLock, withRepoWriteLock } from './repoWriteLock'
import { recoverInterruptedGitInit } from './gitIndexLockRecovery'
import { applyVaultQueueOp, readVaultFileText, readVaultQueueFileBytes } from './vaultQueueApply'
import { createLearnKernelHost, learnContentDirectory, registerLearnKernelIpc, resolveLearnKernelPaths } from './learnKernelHost'
import { installedPythonRuntime, pythonRuntimeArch } from './components/pythonRuntime'
import { componentsRoot, removeStaleStaging } from './components/componentInstaller'
import { componentSourceAuth, readComponentSources, sourceUrl, type ComponentEcosystem } from './components/componentSources'
import { componentsChangedChannel, createOllamaPullHost, registerComponentsIpc, registerComponentsPaneIpc } from './components/componentsIpc'
import { ownedMlxRuntime, ownedTranscriptLookup, transcriptBackendComponentIds } from './components/componentFeatures'
import { createTranscriptRunRegistry } from './transcriptRunRegistry'
import { createComponentsHost } from './components/componentsHost'
import { weightSet } from './components/huggingFaceWeights'
import { createSourceSettings } from './components/sourceSettings'
import { electronComponentFetch } from './components/componentFetch'
import { replayOllamaShare, sendOllamaShareChange } from './ollamaShare'
import { effectiveOllamaModelSource, ollamaModelSourceFromSettings, ollamaModelsRowSource, ollamaModelsSourcesLine } from '../src/domain/ollamaModelSource'
import { ollamaHuggingFaceImport } from '../src/domain/onDeviceModels'
import { persistBrowserClipImportPlan, tellVaultWindowsOfReclip } from './browserClipPersistence'
import { writeSettingsCallerSummary } from './settingsIpcDiagnostics'
import {
  browserExtensionBrowsers,
  chromeExtensionsOpensThroughMacApp,
  chromeLoadUnpackedStep,
  macShareExtensionSupported,
  ollamaAppRestartSupported,
  safariExtensionInstallSupported,
  macShareConsumptionEnabled as macShareConsumptionEnabledFor,
  dockOpenEventsSupported,
  activationPolicySupported,
  claudeSandboxSupported, sandboxDirectBridge } from './platform/desktopCapabilities'
import { hostPlatform } from './platform/host'
import {
  normalizeAppSettingsWithVaultIdentity,
  vaultPathForWindowSession,
  windowSessionFromSettings,
} from '../src/platform/vaultIdentity'
import { parseRuntimeProfile, runtimeProfilePaths, settingsWithStartupVault } from './runtimeProfile'
import { applyPackagedEnvPolicy, devArgvFrom, devOnlyEnv, devRendererUrl, dropPackagedDebugSwitches } from './devOnlyEnv'
import { applicationMenuSettingsChanged, applicationMenuTemplate, dockMenuTemplate, keepOnTopMenuItemId, recentVaultMenu } from './applicationMenu'
import { editUndoMenuItemLabel, runEditUndoFromMenu } from './editUndoMenu'
import { contextMenuActions, installContextMenu, type ContextMenuHost } from './contextMenu'
import { quarantineDownload } from './downloadQuarantine'
import { keychainAppName, keychainCommandLineSwitches } from './secretStore'
import { createLocalModelRelay, registerLocalModelRelayIpc } from './localModelRelay'
import { configuredProviderBaseUrls, configuredProviderOrigins, createProviderRelay, registerProviderRelayIpc } from './providerRelay'
import { deleteRemoteSyncTokenSecret, providerKeySecretName, registerSecretIpc, withStoredRemoteSyncToken } from './secretIpc'
import { createSecretDestinations, type DestinationConfirmRequest } from './secretDestinations'
import { registerPeopleDirectoryIpc } from './peopleDirectoryIpc'
import { registerRemoteImageIpc } from './remoteImageIpc'
import { peopleDirectoryConfigRelativePath } from '../src/domain/peopleDirectoryConfig'
import { browserHistoryConsented, peopleDirectoryConsentedOrigins } from '../src/domain/consents'
import { createTrackerRelay, registerTrackerRelayIpc } from './trackerRelay'
import { mainNetworkOnline } from './networkReachability'
import { electronTrackerFetch } from './trackerRelayFetch'
import { committedTrackerMirrorSites } from './committedTrackerLinks'
import { automationInitialBounds, installAutomationWindowPlacement, presentWindow } from './windowPlacementHook'
import { windowActivationPolicy } from './windowPlacement'
import { appWindowWebPreferences, installAppSessionPolicy, browserSessionPartition, browserViewWebPreferences, hardenCreatedWebContents, installBrowserSessionPolicy, installBrowserWindowOpenPolicy, clearBrowserSessionData } from './browserSessionPolicy'
import { installNavigationGuard, type AppOrigin } from './navigationGuard'
import { appEntryUrl, appOrigin, appScheme, appSchemePrivilege, createAppProtocolHandler } from './appProtocol'
import { approvedConnectOriginList, approvedConnectOriginsKey, configuredModelHostOrigins, grantedConnectOrigins, rendererContentSecurityPolicy, type RendererCspMode } from './rendererCsp'
import { createExternalOpener } from './externalOpen'
import { answerNextMessageBox, answerNextOpenDialog, holdNextMessageBox, installNativeDialogGuard, releaseHeldMessageBoxes } from './nativeDialogGuard'
import { allowUnloadWhileQuitting } from './quitUnloadPolicy'
import { createAppShutdown, rendererFlushRefused, windowMayCloseAfterFlush, type RendererFlushResult } from './appShutdown'
import { lanSyncHelperEnv, lanSyncHelperSpawn, resolveLanSyncHelperPath } from './lanSyncHelperPath'
import { ensureDeviceIdentity, helperLastingIdPorts, keepLastingDeviceId, type DeviceIdentityPorts } from './deviceIdentity'
import { createLanSyncSetUp } from './lanSyncSetUp'
import { parseVaultSettings } from '../src/services/vaultSettings'
import { settingsTextMarkedShared } from '../src/services/vaultSettingsWrite'
import { vaultChangesSince, vaultCommitChanges } from './vaultGitCatchUp'
import { relativeVaultMutationPath } from './vaultRelativePath'
import { createIndexServiceHost } from './indexServiceHost'
import { createVaultOpenBarrier } from './vaultOpenBarrier'
import { deviceStillKnowsVault, removedRegistryRoots, vaultIndexRootKey } from './vaultIndexRetention'
import { startTestControlServer, testControlSocketPath } from './testControl'
import { syncReportedVaultChanges } from '../src/app/syncReportedVaultChanges'
import { answerDraftFlushWithoutWindows } from './lanDraftFlush'
import { createSyncHelperQueueHolds } from './syncHelperQueueHold'
import { indexServicePortsToEvict } from './indexServicePortLimit'
import {
  isVolatileAppSettingKey,
  mergeAppSettingsWithSessionState,
  sanitizeDurableAppSettings,
  sanitizeSessionState,
  splitAppSettingsByDurability,
  savedSessionWindowOptions,
  startupWindowSessionIdsFromSettings,
} from '../src/platform/appSettingsStorage'
import { applySavedWindowState } from './windowGeometry'
import { createWindowSessionStore, type WindowBounds } from './windowSessionStore'
import { createAppSettingsStore } from './appSettingsFile'
import { type AppSettingsChange } from '../src/platform/appSettingsChange'
import { createNotificationPrivacy } from './appNotification'
import { notificationPreviewsFrom } from '../src/domain/appPreferences'
import { notificationContent, type NotificationKind, type NotificationText } from '../src/domain/notificationContent'
import { evaluateTranscriptResult, stripTranscriptNoise, transcriptResult, transcriptResultFromOutput, type TranscriptResult } from '../src/domain/transcriptQuality'
import {
  browserClipRequestRejection,
  browserClipRejectionMessage,
  browserClipPaired,
  browserClipPairingHeader,
  browserClipUnpairedReason,
  browserClipCorsOrigin,
  maxBrowserClipBodyBytes,
  browserClipTooLargeReason,
  safeBrowserClipUrl,
  validateBrowserClipDataUrl,
} from './security'
import { readRequestBody, RequestBodyTooLargeError } from './requestBody'
import { realpathOfNearestExisting, resolveTrustedFilePathReal, resolveTrustedVaultRootReal } from './vaultPathTrust'
import { assertMountedVaultRoot, vaultFileTargetForWindow } from './vaultFileTarget'
import { vaultEventRecipients } from './vaultEventRecipients'
import { appendRedactedLogEntries, sizeRotatedLogRetention } from './persistedLog'
import { createDailyDayLogPruner } from './vaultLogRetention'
import { transcriptBackendOption, transcriptLanguageOption } from './transcriptOptions'
import { firstAvailableCommand, toolSearchPath } from './commandCandidates'
import { extraTranscriptCommands, isExtraTranscriptBackend, mlxWhisperCommands, whisperCppCommands } from './transcriptSpeechModels'
import { createTrustedIpcMain, currentIpcOp, isTrustedIpcSender } from './trustedIpc'
import { registerVaultIpc } from './vaultIpc'
import { registerAppIpc } from './appIpc'
import { listJsonFiles, walkSessionFiles } from './vaultFileLists'
import { registerAudioIpc } from './audioIpc'
import { registerBiometricIpc } from './biometricIpc'
import { registerCaptureWindowIpc } from './captureWindow'
import { electronImageDecoder, registerPageImageIpc } from './pageImageNormalizer'
import { electronCaptureWindowDeps } from './captureWindowHost'
import { registerBrowserIpc } from './browserIpc'
import { registerCodingAgentIpc } from './codingAgentIpc'
import { registerCodingAgentSignInIpc } from './codingAgentSignIn'
import { createCodingAgentSignInHost } from './codingAgentSignInHost'
import type { CodingAgentId } from '../src/domain/codingAgentHarness'
import { registerEditUndoMenuIpc } from './editUndoMenuIpc'
import { registerIndexServiceIpc } from './indexServiceIpc'
import { registerLanSyncIpc } from './lanSyncIpc'
import { registerMlxIpc } from './mlxIpc'
import { registerSchedulerIpc } from './schedulerIpc'
import { registerWindowSessionIpc } from './windowSessionIpc'
import { registerNoteExport, writeNoteExportFile } from './noteExport'
import { registerObjectDragOut } from './objectDragOut'
import { withTelemetryOff } from './telemetryOffEnv'
import { replaceSymlinkWithFile, writeRegularFileNoFollow } from './gitCommand'
import { appendEncodedText, runCommand, runGit, runGitBytes } from './commandRunner'
import { codingAgentBinaryInstalled } from './codingAgentBinaries'
import { codingAgentEndpoint, codingAgentEnv } from './codingAgentEnv'
import { xcodeDeveloperEnv } from './xcodeDeveloperDir'
import { withCorporateNetwork } from './corporateNetwork'
import { corporateNetwork, mainHttpFetch } from './corporateNetworkHost'
import { claudeModelHosts, claudeUpstreamProxy, startClaudeConnectProxy } from './claudeConnectProxy'
import { createCodingAgentRuns } from './codingAgentRuns'
import { createCodingAgentModelCatalog } from './codingAgentModelCatalog'
import { driveCodingAgent, killEveryRecordedCodexProcess } from './codingAgentDrive'
import { assertRendererLeavesRunMcpServers, runMcpSignInQuestion, runMcpToolQuestion, type NativeQuestion } from './runMcpServerSettings'
import { createRunMcpServerCredentials, registerRunMcpServerCredentialsIpc } from './runMcpServerCredentials'
import { runMcpServersFromSettings } from '../src/domain/runMcpServers'
import { claudeSandboxLaunch } from './claudeSandboxLaunch'
import {
  chatJsonDirtyPathsFromStatusZ,
  committableRelativePath,
  dirtyCommittablePathsFromStatusZ,
  isChatKeptLocal,
  keepChatsLocal,
  gitHistoryRelativePath,
  parseVaultGitHistory,
  readObjectGitVersion,
  commitOsName,
  poutineGitCommitMessage,
  workspaceGitIgnoreContent,
  workspaceGitCommitIdentityFromSettings,
  worktreeDeletedPathsFromStatusZ,
  gitPathspecCall,
  stageAndCommitPaths,
} from './workspaceGit'
import { cloudVaultProvider, cloudVaultWarning, createCloudVaultDeletionGuard, createKeptCloudDeletionsFile, icloudSyncedHomeFolders } from './cloudVaultRoots'
import { pendingCheckoutRelativePath, pendingMergePaths, snapshotCommitPlan } from './pendingMergeHold'
import { serialByKey, serialChain } from '../src/domain/keyedSerial'
import { VaultMountRegistry, vaultMountKey } from './vaultMountRegistry'
import { WindowVaultAccess } from './windowVaultAccess'
import { knownVaultRootForMount, readVaultSettingsYamlSync, vaultIdsOfRoots, vaultRootNamedBy } from './knownVaultTrust'
import { slashPath, vaultIdForPath } from '../src/domain/vaultPathIdentity'
import { trustedVaultRootsFileName, VaultRootTrust } from './vaultRootTrust'
import { untrustedSettingsPatchReason } from './settingsTrust'
import { LEASE_FILE_DEVICE_ID, RoutineLeaseOwner } from './routineLeaseOwner'
import { ReadOnlyImportRoots } from './readOnlyImportRoots'
import { ClipOwnerRefused, checkedClipOwnerId, clipPersonById, searchClipPeople, type ClipPeopleReader } from './browserClipPeople'
import { boundBrowserClipPort, listenBrowserClipServer, openBrowserClipServer } from './browserClipPort'
import { createMainIndexReader, servicePortFromMainPort } from './mainIndexReader'
import { captureMacSelection, createAccessibilityTrustCheck, createJxaPasteboard, jxaAccessibilitySelectedTextScript } from './macSelectionCapture'
import { registerPoutineGlobalShortcuts } from './appGlobalShortcuts'
import { dockDropCommands } from './dockFileDrop'
import { sendToInboxFor } from './platform/sendToInbox'
import { createSourceTextExtractionQueue } from './sourceTextExtractionQueue'
import { macPageOcrEngines } from './ollamaPageOcr'
import { registerPageOcrIpc } from './pageOcrIpc'
import { mainSourcePageStore } from './sourcePageMainPort'
import type { RecognizePage } from '../src/services/sourcePageStore'
import {
  createVaultWriteQueue,
  createVaultWriteQueueRegistry,
  vaultChangeSourceForWindow,
  vaultOpAgentRunId,
  
  type VaultCommitRequest,
  type VaultFileOp,
  type VaultQueueOrigin,
  type VaultTextWriteCondition,
  type VaultWriteQueueEffects,
} from './vaultWriteQueue'
import type { VaultWriteAttribution } from '../src/services/vaultWritePrecondition'
import { leasedMlxBaseUrls, mlxServerState, stopMlxServer, stopMlxServerFor } from './mlxServer'
import { createRunningStateTracker, mlxRunningState, type ComponentStatusReport } from '../src/domain/componentStatus'
import { createElectronGitRepoBackupStore, vaultMayAutoCommit } from './gitRepoBackupStore'
import { cancelVaultBackup, registerVaultBackupIpc, runVaultBackup, VaultBackupCancelledError } from './vaultBackupCopy'
import { requireVaultFlush } from '../src/domain/vaultFlush'
import { createSecurityPostureProbe } from './securityPosture'
import { stableJsonValue } from '../src/domain/stableJson'
import { currentUserFromAppSettings } from '../src/services/vaultIdentityService'
import { stampedVaultId, vaultKeyForRoot } from './vaultIdentityOnDisk'
import type {
  BrowserExtensionBrowser,
  GlobalShortcutStatus,
  BrowserExtensionInstallerResult,
  BrowserExtensionStatus,
  MacShareExtensionInstallerResult,
  MacShareExtensionStatus,
} from '../src/platform/hostIntegrationTypes'
import { acknowledgeMacShare, createMacShareInbox, macShareExtensionBundleId, macShareIncomingDirectory, macShareReadAllowed, readMacShareAppGroup, readMacShareQueue, type MacShareConsumeReason } from './macShareQueue'
import { poutineUrlFromArgv, poutineUrlRoute, windowShowingLinkVault } from './poutineUrlRoute'
import { installMainProcessErrorLogging, logElectronError, poutineElectronLogger, setElectronLogDirectory } from './logger'
import { logPerfEvent } from './perfLog'
import { attachWindowCrashHandlers, childProcessGoneHandler, nextMainErrorRef } from './windowCrashHandlers'
import type { MainProcessError } from '../src/platform/mainProcessErrorTypes'
import { missingHelperMessage } from './missingHelper'
import { createVaultCreator, createVaultFolderSync } from './vaultCreate'
import { removePathIfPresent, removeTree, removeTreeSync, vaultFolderMissingError, vaultFolderMissing, writeFileAtomic, writeFileAtomicSync } from './atomicWrite'
import { SpeechHelperHost } from './speechHelperHost'
import { registerSpeechHelperIpc } from './speechHelperIpc'
import { permissionSettingsUrl, registerPermissionSettingsIpc } from './permissionSettingsIpc'
import { createListeningKeepAwake, registerListeningKeepAwakeIpc } from './listeningKeepAwake'
import { AppleFoundationModelsClient, registerAppleFoundationModelsIpc } from './appleFoundationModelsClient'
import { sweepTranscriptionAudio } from './transcriptionAudioFiles'
import { agentScratchPrefix, claudeScratchPrefix, sweepAgentScratch } from './agentScratchSweep'
import { registerTranscriptionRetryIpc } from './transcriptionRetryIpc'
import { createMainInvariantMonitor, headCommitFiles, headFileBlob, mainInvariantMonitorsRequested } from './devInvariants'
import { isRecord } from '../src/domain/unknownText'
import { escapeRegExp } from '../src/domain/regExpEscape'
import { decodeJsonOrThrow } from '../src/domain/jsonDecode'
import { postIpcEvent, sendIpcEvent } from './ipcEvents'
import type { IpcEventArgs, IpcEventChannel } from '../src/platform/ipcEvents'
import { commitHealthNoticeEvent } from '../src/platform/noticeChannel'
import { ipcChannels } from '../src/platform/ipcComposition'
import { uniqueSorted } from '../src/domain/uniqueSorted'
import { trimTrailingUrlSlash } from '../src/domain/baseUrl'
import { boundedCache } from '../src/domain/boundedCache'

// First: a packaged build drops every dev and test seam from the environment (electron/devOnlyEnv.ts).
const droppedLaunchSeams = applyPackagedEnvPolicy(app.isPackaged)
// And refuses Chromium's remote-debugging switches, which no fuse covers: it drops them and exits before ready.
const refusedDebugSwitches = dropPackagedDebugSwitches(app.isPackaged, app.commandLine)
if (refusedDebugSwitches.length > 0) {
  poutineElectronLogger.error('app.remote_debugging_refused', { count: refusedDebugSwitches.length })
  process.exit(1)
}
// Browser / System Settings / Finder hand-offs; automated runs only record them (electron/externalOpen.ts).
const externalOpener = createExternalOpener(shell)
// Native open/save panels and message boxes; automated runs record and cancel them (electron/nativeDialogGuard.ts).
installNativeDialogGuard(dialog)

// The Vite dev server, only in an unpackaged build and only on this device (electron/devOnlyEnv.ts).
const devServerUrl = devRendererUrl()

/** OB1: a main-process error goes to every live window's diagnostics tail (not `except`, the window that crashed). */
function reportMainProcessError(error: MainProcessError, except?: BrowserWindow) {
  for (const target of BrowserWindow.getAllWindows()) {
    if (target !== except && !target.isDestroyed()) sendIpcEvent(target.webContents, 'diagnostics:mainProcessError', error)
  }
}
installMainProcessErrorLogging(process, { nextRef: nextMainErrorRef, report: (error) => reportMainProcessError(error) })
const isDev = devServerUrl !== null

// SEC-1: every IPC handler checks its sender — only the app window's top-level frame
// showing the app's own page is served (electron/trustedIpc.ts). All registrations
// below and in the register*Ipc modules go through this wrapper, never the raw one.
const ipcMain = createTrustedIpcMain(
  electronIpcMain,
  (event) => isTrustedIpcSender(event, appNavigationOrigin()),
  (channel, reason) => poutineElectronLogger.warn(reason === 'sender' ? 'ipc.sender_rejected' : 'ipc.arguments_rejected', { channel }),
  ipcChannels,
)

// Debug-only invariant monitors (electron/devInvariants.ts); a no-op in packaged apps.
const mainInvariants = createMainInvariantMonitor({
  enabled: mainInvariantMonitorsRequested(process.env, app.isPackaged),
  ipcMain,
  logger: poutineElectronLogger,
  headFileBlob: (root, relativePath) => headFileBlob(runGit, root, relativePath),
  broadcast: (violation) => broadcastToWindows('invariants:violation', violation),
})

// The app window's own renderer surface (electron/navigationGuard.ts): the dev
// server origin in dev, always paired with the built app:// origin
// (electron/appProtocol.ts) so the guard does not depend on which one loaded.
function appNavigationOrigin(): AppOrigin {
  return {
    devServerOrigin: devServerUrl ? new URL(devServerUrl).origin : null,
    appOrigin,
  }
}

/** The built renderer directory app://poutine serves. */
function rendererRoot() {
  return join(appDir, '../../dist')
}

/** Lesson files the sandboxed Learn kernel may read. A real directory, never an asar path. */
function learnContentDir() {
  return learnContentDirectory({
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
    rendererRoot: rendererRoot(),
    resourcesPath: process.resourcesPath,
  })
}

/** The renderer CSP header (electron/rendererCsp.ts). Private-network hosts are only those the user allowed (SEC-1). */
async function rendererCspHeader(mode: RendererCspMode) {
  const settings = await readAppSettings().catch((error: unknown) => {
    logElectronError('settings.read_failed', error)
    return {}
  })
  return rendererContentSecurityPolicy(mode, { connectOrigins: grantedConnectOrigins(settings) })
}

/**
 * Serve the renderer from app://poutine (SEC-1): only the built renderer
 * directory, with the renderer CSP header on every response. In dev the Vite
 * dev server's responses get the same header.
 */
function installRendererProtocol() {
  protocol.handle(appScheme, createAppProtocolHandler({ rendererRoot: rendererRoot(), contentSecurityPolicy: () => rendererCspHeader('production') }))
  if (!devServerUrl) return
  const devOrigin = new URL(devServerUrl).origin
  session.defaultSession.webRequest.onHeadersReceived({ urls: [`${devOrigin}/*`] }, (details, callback) => {
    void (async () => {
      let policy
      try {
        policy = await rendererCspHeader('development')
      } catch {
        return callback({})
      }
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [policy] } })
    })()
  })
}

function unknownErrorMessage(error: unknown, fallback = 'Unknown error.') {
  if (error instanceof Error) return error.message || error.name || fallback
  if (typeof error === 'string') return error
  if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') return String(error)
  return fallback
}

function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown
    return isRecord(parsed) ? parsed : null
  } catch {
    // best-effort: text that is not a JSON object is null
    return null
  }
}


// Vault-open lock (electron/vaultInstanceLock.ts): one app instance manages a vault.
const thisProcessStartedAt = defaultProcessStartTime(process.pid) ?? new Date(nowMs() - process.uptime() * 1000)
const vaultInstanceLocks = createVaultInstanceLocks({
  pid: process.pid,
  now: () => nowDate(),
  processStartedAt: () => thisProcessStartedAt,
  pidAlive,
  processStartTime: defaultProcessStartTime,
})
const claimVaultInstanceLock = vaultInstanceLocks.claim
const releaseVaultInstanceLock = vaultInstanceLocks.release
const releaseAllVaultInstanceLocks = vaultInstanceLocks.releaseAll
app.on('will-quit', releaseAllVaultInstanceLocks)

// The vaults each window mounted. Not a file watcher: only Poutine writes the vault, so a
// window hears of a change from the vault's write queue or from a sync's changedPaths
// (STORE-9, electron/vaultMountRegistry.ts).
const vaultMounts = new VaultMountRegistry()
// SEC-1: the vaults each window asked to open (`vault:watch`), also when another instance owns
// one (its lock refused: no `vaultMounts` entry). A window's file, listing and history IPC
// reaches only these vaults (electron/vaultFileTarget.ts), and its vault events come only from
// them, as its index-service port reads only the vaults it mounted.
const windowVaultAccess = new WindowVaultAccess()

function windowHasVault(webContentsId: number, root: string) {
  return windowVaultAccess.subscriberIds(root).includes(webContentsId)
}
// One scheduler runner per vault among this device's windows; the lease lives in userData, not the vault (electron/routineLeaseOwner.ts).
const routineLeaseOwner = new RoutineLeaseOwner({
  deviceId: () => LEASE_FILE_DEVICE_ID,
  instanceId: `process_${randomUUID()}`,
  leaseDir: () => join(app.getPath('userData'), 'scheduler-leases'),
  isHolderAlive: (webContentsId) => windowForWebContentsId(webContentsId) !== null,
  pid: process.pid,
  isProcessAlive: pidAlive,
})
app.on('will-quit', () => routineLeaseOwner.releaseAll())
// Derived per-vault state that is not vault content (the SQLite index, the usage log, the
// runtime log): serialized per vault on its own chain, apart from the vault write queue.
const derivedStateQueues = serialByKey()
type WorkspaceGitFlushResult = { ok: true; committed?: boolean; deferred?: boolean; keepPending?: string[] } | { ok: false; reason: string }
const lastSnapshotAt = boundedCache<string, number>(200) // STORE-4: a throttle per vault root, the 200 newest are kept
const vaultRestoresInProgress = new Set<string>()
const restoreKey = (root: string) => canonicalVaultRoot(root) || root
// 48735 for a real profile, else a temporary profile's own or none (electron/browserClipPort.ts); read once runtimePaths exists.
let browserClipPortValue: number | null | undefined
function browserClipPort() {
  browserClipPortValue ??= clipServerPortFor(hostPlatform(), { env: process.env, isTemporaryProfile: runtimePaths.isTemporary })
  return browserClipPortValue
}
const safariContainerBundleId = 'com.poutine.clipper'
const safariExtensionBundleId = `${safariContainerBundleId}.Extension`
const appDir = dirname(fileURLToPath(import.meta.url))
let mainWindow: BrowserWindow | null = null
const windowSessionIds = new Map<number, string>()
const liveWindows = new Map<string, BrowserWindow>()
const focusedWindowStack: number[] = []
const windowsFlushingBeforeClose = new Set<number>()
let appIsQuitting = false
let suspendedAt: string | null = null
let browserClipServerStarted = false
let browserClipServer: Server | null = null
// Vault roots the renderer may use (electron/vaultRootTrust.ts). Created on first use,
// after userData is set for the runtime profile.
let vaultRootTrustInstance: VaultRootTrust | null = null
function vaultRootTrust() {
  vaultRootTrustInstance ??= new VaultRootTrust({
    filePath: join(app.getPath('userData'), trustedVaultRootsFileName),
  })
  return vaultRootTrustInstance
}
// Files outside the trusted roots the renderer may write: only save-dialog picks.
// Open-dialog picks are read-only grants in importReadRoots (SEC-1).
const writableStandaloneFilePaths = new Set<string>()

const defaultWindowBounds: Rectangle = {
  width: 1440,
  height: 960,
  x: 0,
  y: 0,
}
/** The dev renderer's Vite server may still be starting: 19 retries 250 ms apart. */
const devRendererLoadRetry: BackoffPolicy = { retries: 19, baseMs: 250, growth: 'constant' }
// LAN (Wi-Fi / hotspot) sync helper — a separate process with its own IPC channel
// (`lan-sync:event`) and command channel (`app:lanSyncCommand`). JSON line protocol
// over a TCP transport.
let lanSyncHelper: ChildProcessWithoutNullStreams | null = null
let lanSyncHelperBuffer = ''
let lanSyncConfigureRelaunchTimer: ReturnType<typeof setTimeout> | null = null
let lanSyncConfigureRelaunchPromise: Promise<void> | null = null
let resolveLanSyncConfigureRelaunch: (() => void) | null = null
// The helper is launched with its identity as args (--device-id/--repo-path), so it must
// NOT spawn until the renderer has configured it — otherwise an early command spawns it
// with stale/empty args and configure then has to relaunch it (the boot thrash). Set on
// the first app:lanSyncConfigure.
let lanSyncConfigured = false
// Commands issued before the first configure (e.g. the boot start_sync_transport) are
// held here and flushed once configured, so the helper still spawns ONCE — with the full
// settled args — and no early command is lost.
const lanSyncPreConfigureQueue: SyncCommand[] = []
const lanSyncPendingCommands = new Map<string, (event: SyncEvent) => void>()
// advertise replies: commandId → the window's resolver for its QR pairing invitation
// (the invitation never rides the broadcast event; see electron/lanSyncPairingInvitation.ts).
const lanSyncPairingInvitationWaiters = new Map<string, (invitation: HelperPairingInvitation) => void>()
// The helper owns its signing/agreement private keys, but the device id (used for
// self-filtering, branch naming, and the Bonjour identity), display name, and the
// vault repo path are app-level values passed in as launch arguments. The renderer
// configures them before sync. repoId is intentionally NOT passed — the helper
// defaults it to the shared "poutine-mobile-vault" constant (matches iOS).
let lanSyncDeviceId = ''
let lanSyncDeviceName = ''
// The vault repos the helper serves: every window's open vault plus the vaults its
// mounted-vault session mounts (electron/lanSyncRepoSet.ts). The first is the launch
// --repo-path; the running helper gets the rest as add_repo / remove_repo.
const lanSyncRepos = new LanSyncRepoSet()
// Repos the RUNNING helper serves (launch repo + add_repo sent), for reconciliation.
let lanSyncHelperRepos: string[] = []
// STORE-9: the helper writes a vault only inside an exclusive `sync` job of its write queue,
// which main holds for it over stdio (queue_hold_request / _granted / _heartbeat / _release).
// A hold ends when its helper process exits or times out, so a dead helper never wedges the
// queue. One set of holds per spawned helper: a relaunch never ends the new helper's holds.
function createLanHelperHolds(helper: ChildProcessWithoutNullStreams | null) {
  return createSyncHelperQueueHolds({
    queueFor: (repoPath) => {
      const wanted = trimTrailingUrlSlash(repoPath)
      const root = lanSyncRepos.roots().find((candidate) => trimTrailingUrlSlash(candidate) === wanted)
      return root ? vaultWriteQueueFor(root) : null
    },
    send: (command) => {
      const target = helper ?? lanSyncHelper
      try { target?.stdin.write(lanHelperCommandLine(command)) } catch {
        // best-effort: the helper exit ends the hold when its stdin write fails
      }
    },
    stopHelper: (reason) => {
      poutineElectronLogger.warn('lan_helper.queue_hold_stopped', { reasonCode: reason })
      try { (helper ?? lanSyncHelper)?.kill('SIGKILL') } catch {
        // best-effort: a helper that is already gone needs no signal
      }
    },
    log: (message, fields) => poutineElectronLogger.warn(message, fields),
  })
}
let lanSyncHelperHolds = createLanHelperHolds(null)

// Remote git relay sync (Phase 4.5). The helper holds this config in MEMORY only,
// so it's re-sent on every helper (re)spawn. The stored token is filled in by main
// (withStoredRemoteSyncToken) and only transits this state + the helper's stdin.
// Bound to the repo path it was applied for (see remoteSyncConfigState.ts).
const remoteSyncConfig = createRemoteSyncConfigState<SyncCommand>({
  onCleared: (repoPath) => {
    const timer = remoteSyncPushTimers.get(repoPath)
    if (timer) clearTimeout(timer)
    remoteSyncPushTimers.delete(repoPath)
  },
})
const REMOTE_SYNC_PUSH_DEBOUNCE_MS = 30_000
const REMOTE_SYNC_FOCUS_MIN_INTERVAL_MS = 60_000
// Per mounted vault repo: its debounced push timer and its last relay round.
const remoteSyncPushTimers = new Map<string, ReturnType<typeof setTimeout>>()
const lastRemoteSyncStartedAt = boundedCache<string, number>(200)

// A `sync` runs the helper's libgit2 SyncCoordinator, which writes the vault (commit/import/
// merge) only inside `sync` jobs of the vault's write queue that main holds for it
// (lanSyncHelperHolds, STORE-9), under the repo write lock, as main's commits do (SYNC-3).
// Helper commands of one repo are serialized: the slot is held until the helper emits
// the terminal event for this command id. A timeout releases the slot if the helper
// never replies.
const LAN_SYNC_QUEUE_TIMEOUT_MS = 120_000
function runHelperSyncSerialized(command: SyncCommand) {
  const repoPath = command.repoPath || lanSyncRepos.launchRepo()
  if (!repoPath) {
    // No repo configured (pairing-only): nothing of ours writes .git, just send it.
    sendLanSyncCommand(command)
    return
  }
  // Per repo: syncs of two mounted vaults never wait on each other. The vault's write queue
  // is drained first, so the sync exchanges every write made before it (STORE-9).
  void serializeLanHelperCommand(repoPath, async () => {
    await flushWorkspaceGitCommit(repoPath)
    await new Promise<void>((resolve) => {
      let settled = false
      let changedCount: number | undefined
      const gitSync = command.command === 'sync' || command.command === 'remote_sync_now' || command.command === 'remote_sync_push'
      const startedAt = performance.now()
      const finish = () => {
        if (settled) return
        settled = true
        lanSyncPendingCommands.delete(command.id)
        // The helper round only, not the queue wait or the flush above it.
        if (gitSync) logPerfEvent('perf.git_sync', { durationMs: performance.now() - startedAt, counts: changedCount === undefined ? undefined : { changedCount } })
        resolve()
      }
      const timer = setTimeout(finish, LAN_SYNC_QUEUE_TIMEOUT_MS)
      lanSyncPendingCommands.set(command.id, (event) => {
        // Terminal events for this command: sync_complete or error — or
        // remote_sync_status for the Remote Sync commands, which share this
        // queue because their fetch+merge writes the same vault .git.
        // (broadcastLanSyncEvent also deletes the entry on non-progress events,
        // but we own cleanup here.)
        if (event.kind === 'sync_complete' || event.kind === 'error' || event.kind === 'remote_sync_status') {
          if (event.kind === 'sync_complete' && Array.isArray(event.changedPaths)) changedCount = event.changedPaths.length
          clearTimeout(timer)
          finish()
        }
      })
      try {
        sendLanSyncCommand(command)
      } catch {
        clearTimeout(timer)
        finish()
      }
    })
  })
}

// Debounced after-commit push: the local auto-commit cadence stays untouched;
// once commits settle for 30s the helper pushes this device's branch to the
// vault's configured remote (push-only — the periodic/focus rounds do fetch+merge).
function remoteSyncScheduledFor(root: string): boolean {
  if (!remoteSyncConfig.enabledFor(root)) return false
  return lanSyncRepos.has(root) || remoteGitFor(hostPlatform()) !== null
}

function scheduleRemoteSyncPush(root: string) {
  if (!remoteSyncScheduledFor(root)) return
  const previous = remoteSyncPushTimers.get(root)
  if (previous) clearTimeout(previous)
  remoteSyncPushTimers.set(root, setTimeout(() => {
    remoteSyncPushTimers.delete(root)
    lastRemoteSyncStartedAt.set(root, nowMs())
    try { runHelperSyncSerialized({ id: randomUUID(), command: 'remote_sync_push', repoPath: root }) } catch {
      // best-effort: a remote sync push while the helper is down is retried on the next commit
    }
  }, REMOTE_SYNC_PUSH_DEBOUNCE_MS))
}

// Fetch+merge on app focus (throttled per vault) — complements the helper's own
// 5-minute background loop so returning to the app picks up remote changes promptly.
function triggerRemoteSyncOnFocus() {
  for (const root of remoteSyncConfig.repos()) {
    if (!remoteSyncScheduledFor(root)) continue
    if (nowMs() - (lastRemoteSyncStartedAt.get(root) ?? 0) < REMOTE_SYNC_FOCUS_MIN_INTERVAL_MS) continue
    lastRemoteSyncStartedAt.set(root, nowMs())
    try { runHelperSyncSerialized({ id: randomUUID(), command: 'remote_sync_now', repoPath: root }) } catch {
      // best-effort: a remote sync on focus while the helper is down is retried on the next focus
    }
  }
}

/** What the window shows for the LAN sync helper's own problems (OB10): typed copy; the raw text is only logged. */
const lanSyncHelperProblemCopy = 'Sync on this network reported a problem. Details are in the diagnostics log.'
const lanSyncHelperStoppedCopy = 'Sync on this network stopped unexpectedly. Poutine starts it again.'
// The LAN helper's part of the component status model (D7): Settings → Components re-reads on a change.
const lanSyncHelperStatus = createRunningStateTracker(() => broadcastComponentsChanged())

/** This device's sync id: set before any window (ensureDeviceIdentity). */
let deviceIdentityId = ''

function lanSyncHelperPath() {
  return resolveLanSyncHelperPath({ env: process.env, isPackaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath, mtimeMs: (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null })
}

// L2: power policy + push + settings for syncing while devices sleep (created at ready).
let lanBackgroundSync: LanBackgroundSyncHost | null = null

function broadcastLanSyncEvent(event: SyncEvent) {
  carryAdoptedVaultSettings(event, updateAppSettings)?.catch((error: unknown) => logElectronError('lan_sync.vault_settings_carry_failed', error))
  // The relay refuses the adopted id, so the old id's remote sync token goes with its dropped settings.
  const adoption = vaultIdAdoptionFrom(event)
  if (adoption) void deleteRemoteSyncTokenSecret(adoption.previousVaultId, secretStore, secretDestinations).catch((error: unknown) => logElectronError('lan_sync.remote_token_delete_failed', error))
  lanBackgroundSync?.noteHelperEvent(event)
  forwardSyncReportToIndexService(event)
  if (isRendererVisibleLanSyncEvent(event)) {
    // One id for every window: each logs the event under it, so the shared log holds it once.
    const visible = forRenderer(event, randomUUID())
    // An event the helper tagged with a vault only to the windows that opened it; a device-level one to all.
    for (const window of vaultEventWindows(lanSyncEventVaultRoot(event))) sendIpcEvent(window.webContents, 'lan-sync:event', visible)
  }
  if (event.commandId) {
    lanSyncPendingCommands.get(event.commandId)?.(event)
    if (event.kind !== 'progress' && event.kind !== 'device_found') {
      lanSyncPendingCommands.delete(event.commandId)
    }
  }
}

// Reject every in-flight request/response command (used when the helper exits) so callers
// fail fast + retry instead of hanging until each command's own timeout.
function rejectAllPendingLanSyncCommands(reason: string) {
  if (lanSyncPendingCommands.size === 0) return
  const handlers = [...lanSyncPendingCommands.values()]
  lanSyncPendingCommands.clear()
  for (const handler of handlers) {
    try { handler({ kind: 'error', message: reason }) } catch {
      // best-effort: a command handler that already settled needs no error
    }
  }
}

// Send an argument-free request/response command and await its reply by commandId,
// retrying once across a helper relaunch (a config change respawns the helper with new
// launch args, dropping any in-flight command). `match` returns `{ value }` for the reply
// event, or undefined to keep waiting; an `error` event rejects.
async function requestLanSyncResponse<T>(
  command: SyncCommandName,
  match: (event: SyncEvent) => { value: T } | undefined,
  options: { timeoutMs: number; timeoutMessage: string; fields?: Partial<SyncCommand> },
): Promise<T> {
  return requestWithHelperRetries({
    retry: helperRequestRetry,
    helperConfigured: () => lanSyncConfigured,
    fallbackError: () => new Error(options.timeoutMessage),
    attempt: async () => {
      if (lanSyncConfigureRelaunchPromise) await lanSyncConfigureRelaunchPromise
      return await new Promise<T>((resolve, reject) => {
        const id = randomUUID()
        let settled = false
        const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); lanSyncPendingCommands.delete(id); fn() }
        const timer = setTimeout(() => finish(() => reject(new Error(options.timeoutMessage))), options.timeoutMs)
        lanSyncPendingCommands.set(id, (event) => {
          const matched = match(event)
          if (matched) finish(() => resolve(matched.value))
          else if (event.kind === 'error') finish(() => reject(new Error(event.message ?? options.timeoutMessage)))
        })
        try {
          sendLanSyncCommand({ ...options.fields, id, command })
        } catch (error) {
          finish(() => reject(error instanceof Error ? error : new Error('Unable to start LAN sync helper.')))
        }
      })
    },
  })
}

function parseLanSyncHelperLine(line: string, holds = lanSyncHelperHolds) {
  // The advertise reply's pairing invitation carries the pairing code: take it off the
  // event before the line is logged or broadcast, and hand it only to the asking window.
  const { event: parsed, invitation: pairingInvitation, loggableLine } = splitHelperLine(line)
  // Mirror the helper's event stream to the main-process log for diagnostics (the
  // renderer's event panel maps/filters these, so the line shows the full pairing/sync
  // flow + error reasons).
  poutineElectronLogger.debug('lan_helper.output', { line: loggableLine })
  if (!parsed) {
    broadcastLanSyncEvent({ kind: 'error', message: 'LAN sync helper emitted invalid JSON.' })
    return
  }
  if (pairingInvitation && typeof parsed.commandId === 'string') {
    lanSyncPairingInvitationWaiters.get(parsed.commandId)?.(pairingInvitation)
  }
  // The advertise reply's local public identity is of no use to a window: strip it.
  delete parsed.pairing
  if (isSyncEvent(parsed)) {
    // Queue holds are main's own plumbing: never broadcast, never a command reply.
    if (holds.handleEvent(parsed)) return
    const openWindows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()).length
    answerDraftFlushWithoutWindows(parsed, openWindows, (command) => {
      try { lanSyncHelper?.stdin.write(lanHelperCommandLine(command)) } catch {
        // best-effort: a helper that is exiting cannot take the draft-flush reply
      }
    })
    broadcastLanSyncEvent(parsed)
  }
}

function ensureLanSyncHelper() {
  if (!spawnsMachOHelpers(hostPlatform())) return null
  if (lanSyncHelper && !lanSyncHelper.killed) return lanSyncHelper
  // Don't spawn until configured — the first spawn must carry the full, settled identity
  // (device id + name + repo path) so we never start with partial args + relaunch.
  // Callers (requestLanSyncResponse) retry, so a command issued just before configure
  // succeeds on the retry once configure has run.
  if (!lanSyncConfigured) {
    throw new Error('LAN sync helper is not configured yet.')
  }
  const helperPath = lanSyncHelperPath()
  if (!existsSync(helperPath)) {
    throw new Error(missingHelperMessage('lan-sync', helperPath))
  }
  const launchRepo = lanSyncRepos.launchRepo()
  const helperSpawn = lanSyncHelperSpawn({
    deviceId: lanSyncDeviceId,
    deviceName: lanSyncDeviceName,
    launchRepo,
    env: process.env,
    isTemporaryProfile: runtimePaths.isTemporary,
    userData: runtimePaths.userData,
    appVersion: app.getVersion(),
  })
  lanSyncHelper = spawnSupervised('lan-sync-helper', helperPath, helperSpawn.args, { ...helperSpawn.options, env: withTelemetryOff(helperSpawn.options.env) })
  lanSyncHelperStatus.set('starting')
  lanSyncHelper.once('spawn', () => lanSyncHelperStatus.set('running'))
  const holds = createLanHelperHolds(lanSyncHelper)
  lanSyncHelperHolds = holds
  lanSyncHelperRepos = launchRepo ? [launchRepo] : []
  lanSyncHelperBuffer = ''
  lanSyncHelper.stdout.setEncoding('utf8')
  lanSyncHelper.stdout.on('data', (part: string) => {
    lanSyncHelperBuffer = appendEncodedText(lanSyncHelperBuffer, part)
    let newline = lanSyncHelperBuffer.indexOf('\n')
    while (newline >= 0) {
      const line = lanSyncHelperBuffer.slice(0, newline).trim()
      lanSyncHelperBuffer = lanSyncHelperBuffer.slice(newline + 1)
      if (line) parseLanSyncHelperLine(line, holds)
      newline = lanSyncHelperBuffer.indexOf('\n')
    }
  })
  lanSyncHelper.stderr.setEncoding('utf8')
  lanSyncHelper.stderr.on('data', (chunk: string) => {
    for (const line of chunk.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
      if (line.startsWith('[lan]')) {
        broadcastLanSyncEvent({ kind: 'progress', message: line.replace(/^\[lan\]\s*/, '') })
      } else {
        // Anything else the helper prints is a diagnostic: it goes to the log (redacted), and the
        // window gets typed copy, never the raw line (OB10, CW4).
        poutineElectronLogger.warn('lan_sync.helper_stderr', { line })
        broadcastLanSyncEvent({ kind: 'error', message: lanSyncHelperProblemCopy })
      }
    }
  })
  lanSyncHelper.on('exit', (code) => {
    lanSyncHelper = null
    holds.helperExited()
    // Fail any in-flight request/response commands NOW instead of letting each hang to its
    // own timeout — the helper is respawned with new launch args on a config change, and a
    // command written to the dying process never gets a reply. Their callers retry against
    // the fresh helper (see requestLanSyncResponse).
    rejectAllPendingLanSyncCommands('LAN sync helper restarted.')
    poutineElectronLogger.warn('lan_sync.helper_exited', { code })
    lanSyncHelperStatus.set('stopped', 'exited unexpectedly')
    broadcastLanSyncEvent({ kind: 'error', message: lanSyncHelperStoppedCopy })
  })
  // The helper keeps the remote sync config in memory only — replay it into every
  // fresh spawn so a relaunch (config change, crash) doesn't silently disable
  // remote sync until the renderer next re-configures.
  // Mount every other served vault in the fresh helper, then replay each vault's
  // Remote Sync config into its own context.
  for (const change of helperRepoChanges(lanSyncHelperRepos, lanSyncRepos.roots())) {
    lanSyncHelper.stdin.write(lanHelperCommandLine({ ...change, id: randomUUID() }))
  }
  lanSyncHelperRepos = lanSyncRepos.roots()
  const freshHelper = lanSyncHelper
  replayOllamaShare(readAppSettingsSync(), (replay) => freshHelper.stdin.write(lanHelperCommandLine(replay)))
  for (const repoPath of lanSyncHelperRepos) {
    const remoteSyncReplay = remoteSyncConfig.commandFor(repoPath)
    if (remoteSyncReplay) lanSyncHelper.stdin.write(lanHelperCommandLine({ ...remoteSyncReplay, repoPath, id: randomUUID() }))
  }
  return lanSyncHelper
}

// Terminate the LAN sync helper child on app quit/restart. Without this it orphans
// (it's a non-detached child, but the OS does not reap it when Electron exits), so a
// restart leaves the old helper advertising the same Bonjour identity + racing the
// vault git against the freshly-spawned one — which breaks discovery/sync. Detach the
// exit listener first so we don't broadcast a spurious "helper exited" error mid-quit.
function killLanSyncHelper() {
  const helper = lanSyncHelper
  if (!helper) return
  lanSyncHelper = null
  lanSyncHelperHolds.helperExited()
  try { helper.removeAllListeners('exit') } catch {
    // best-effort: listeners on a helper that is already gone are already gone
  }
  if (helper.pid != null) void killTree(helper.pid)
  lanSyncHelperStatus.set('stopped')
}

// Bring the running helper's mounted repos in line with the served set (add first,
// then remove). Not running: the next spawn launches with them. An unmounted
// vault's Remote Sync config is forgotten (the renderer re-sends it on remount).
function reconcileLanSyncHelperRepos(removed: readonly string[] = []) {
  for (const root of removed) {
    remoteSyncConfig.forget(root)
    // A vault kept only for background sync, now dropped: no window watches it any more.
    if (!vaultMounts.roots().some((watched) => canonicalVaultRoot(watched) === canonicalVaultRoot(root))) releaseVaultInstanceLock(root)
  }
  if (!lanSyncHelper || lanSyncHelper.killed) return
  for (const change of helperRepoChanges(lanSyncHelperRepos, lanSyncRepos.roots())) {
    try { lanSyncHelper.stdin.write(lanHelperCommandLine({ ...change, id: randomUUID() })) } catch {
      // best-effort: a helper that is exiting cannot take a repo change
    }
  }
  lanSyncHelperRepos = lanSyncRepos.roots()
}

/** The invoke's peeled op rides on a helper line. A line written outside an invoke is unchanged. */
function lanHelperCommandLine(command: object): string {
  const op = currentIpcOp()
  return `${JSON.stringify(op === undefined ? command : { ...command, op })}\n`
}

const gitRemoteFile = (file: string | null | undefined) => (file ? { file } : {})


/** The conflict inbox without a LAN sync helper (gitRemoteConflicts.ts). */
async function finishGitRemoteConflict(command: SyncCommand) {
  try {
    const events = await gitRemoteConflictEvents(command, {
      deviceId: () => lanSyncDeviceId || deviceIdentityId,
      deviceName: () => lanSyncDeviceName,
      // A job of the vault's write queue: taken beside the queue, the lock made the vault-open snapshot
      // defer, and the index then read a vault with no commit.
      withRepoLock: (repoPath, run) => vaultWriteQueueFor(repoPath).run('conflict-inbox', () => withRecoveredRepoWriteLock(repoPath, () => run())),
      run: async (request) => {
        const file = remoteGitFor(hostPlatform())?.executablePath(undefined, [app.getAppPath(), process.cwd()])
        if (!file) return { status: 'error', message: 'PoutineGitRemote is not built, so sync conflicts cannot be read or resolved.' }
        return runGitRemoteProcess({ file, request: { ...request, remoteUrl: '' } })
      },
    })
    for (const event of events) broadcastLanSyncEvent(event)
  } catch (error) {
    logElectronError('git_remote_conflicts.deliver_failed', error)
  }
}

function sendLanSyncCommand(command: SyncCommand) {
  const route = syncCommandRoute(command.command)
  if (route === 'git-conflicts') void finishGitRemoteConflict(command)
  if (route === 'git-remote') void finishWindowsRemoteSync(command)
  if (route === 'unsupported') refuseSyncCommand(command)
  if (route !== 'lan-helper') return
  // Hold commands until configured so the helper's first spawn carries the full args.
  if (!lanSyncConfigured) {
    lanSyncPreConfigureQueue.push(command)
    return
  }
  const helper = ensureLanSyncHelper()
  if (!helper) return
  helper.stdin.write(lanHelperCommandLine(command))
}

/** Answers only whoever waits for this command, so nothing waits out its time limit and no window is told. */
function refuseSyncCommand(command: SyncCommand) {
  logElectronError('sync_command.unsupported', new Error(unsupportedSyncCommandMessage(command.command)))
  queueMicrotask(() => {
    const waiting = lanSyncPendingCommands.get(command.id)
    lanSyncPendingCommands.delete(command.id)
    waiting?.({ kind: 'error', commandId: command.id, message: unsupportedSyncCommandMessage(command.command) })
  })
}

async function finishWindowsRemoteSync(command: SyncCommand) {
  const repoPath = command.repoPath ?? ''
  const stored = repoPath ? remoteSyncConfig.commandFor(repoPath) : null
  const remoteUrl = command.remoteUrl || stored?.remoteUrl || ''
  const remoteToken = command.remoteToken || stored?.remoteToken
  const flushed = await flushAllRendererUnsavedData('remote-sync')
  const failed = !flushed.ok
    ? { status: 'error' as const, errorCode: 'sync_failed', message: 'Unsaved changes were not saved before Remote Sync.', rewrittenCommits: undefined }
    : null
  // A clone's folder does not exist yet: there is no repository to lock.
  const round = failed ?? await (repoPath && command.command !== 'remote_clone' ? withRecoveredRepoWriteLock(repoPath, () => runWindowsRemoteSync()) : runWindowsRemoteSync()).catch((error: unknown) => ({
    status: 'error' as const,
    errorCode: 'sync_failed',
    message: error instanceof Error && error.message ? error.message : 'Remote Sync failed.',
    rewrittenCommits: undefined,
  }))
  broadcastLanSyncEvent({
    kind: 'remote_sync_status',
    commandId: command.id,
    ...(repoPath ? { repoPath } : {}),
    status: round.status,
    message: round.message,
    direction: 'remote',
    ...(round.errorCode ? { errorCode: round.errorCode } : {}),
    ...(round.rewrittenCommits != null ? { rewrittenCommits: round.rewrittenCommits } : {}),
    ...('vaultId' in round && round.vaultId ? { vaultId: round.vaultId } : {}),
  })

  function runWindowsRemoteSync() {
    return runWindowsRemoteSyncRound({
      command: command.command as WindowsRemoteSyncCommand,
      repoPath,
      remoteUrl,
      deviceId: lanSyncDeviceId || deviceIdentityId,
      ...(lanSyncDeviceName ? { deviceName: lanSyncDeviceName } : {}),
      ...(remoteToken ? { remoteToken } : {}),
      ...(command.remoteUsername ? { remoteUsername: command.remoteUsername } : {}),
      ...(command.objectPath ? { objectPath: command.objectPath } : {}),
      ...(command.previewOnly ? { previewOnly: true } : {}),
      roots: [app.getAppPath(), process.cwd()],
      // This system's own program: Linux's has another name and place than Windows'.
      ...gitRemoteFile(remoteGitFor(hostPlatform())?.executablePath(undefined, [app.getAppPath(), process.cwd()])),
    }).catch((error: unknown) => ({
      status: 'error' as const,
      errorCode: 'sync_failed',
      message: error instanceof Error && error.message ? error.message : 'Remote Sync failed.',
      rewrittenCommits: undefined,
    }))
  }
}

// L2: the owner picks the APNs auth key (.p8) — read here, validated and stored in the
// secret store by electron/lanBackgroundSync.ts; the renderer never sees its contents.
async function chooseApnsKeyFile(): Promise<string | null> {
  const window = BrowserWindow.getFocusedWindow()
  const options: OpenDialogOptions = { title: 'Choose your APNs auth key (.p8)', properties: ['openFile'], filters: [{ name: 'APNs auth key', extensions: ['p8'] }] }
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  const [path] = result.filePaths
  if (result.canceled || !path) return null
  const info = await stat(path)
  if (info.size > 16 * 1024) throw new Error('That file is too large to be an APNs auth key (.p8).')
  return readFile(path, 'utf8')
}

// L2 sync on wake (electron/lanSyncWakeTriggers.ts): wake / unlock / tray "Sync Now"
// ⇒ make sure the transport is up, then rediscover and sync every reachable peer.
// Sleep no longer tears the transport down: the Bonjour registration must stay up so
// a Bonjour sleep proxy keeps advertising the Mac while it sleeps. No-op until the
// renderer has configured the helper (never queue commands for an unused helper).
function syncLanPeersNow(reason: string) {
  // A Mac that has not set up sync has no peer: a wake or the tray never starts the transport.
  if (!lanSyncConfigured || !lanSyncSetUp.isSetUp()) return
  try {
    sendLanSyncCommand({ id: randomUUID(), command: 'start_sync_transport', reason })
    sendLanSyncCommand({ id: randomUUID(), command: 'sync_all_peers', reason })
  } catch {
    // best-effort: a peer sync while the helper is not running is skipped
  }
}

// Secured LAN Ollama (decision 8): paired iPhones/iPads reach this Mac's Ollama only
// through the LAN helper's encrypted, pairing-authenticated relay (`set_ollama_share`);
// Ollama itself stays on 127.0.0.1 and nothing exposes it on the network. Sharing is
// off until the owner turns on the Settings switch (`ollamaShareEnabled`, F13, L318): a
// change is sent to a running helper here, and a fresh helper gets the value replayed
// from ensureLanSyncHelper. A helper that is not running needs nothing: its spawn replays.
// macOS background presence: menu-bar tray + start-on-login.
let trayInstalled = false
function setupLanSyncBackground() {
  // "Open at login" is the OS login item itself, set from Settings → Syncing While
  // Devices Sleep (electron/lanBackgroundSync.ts) — no longer re-applied from app
  // settings at every launch.
  if (trayInstalled) return
  trayInstalled = installResidentTray(hostPlatform(), {
    platform: hostPlatform(),
    isDev,
    cwd: process.cwd(),
    resourcesPath: process.resourcesPath,
    exists: existsSync,
    loadImage: (path) => nativeImage.createFromPath(path),
    createTray: (image) => new Tray(image as Electron.NativeImage),
    buildMenu: (items) => Menu.buildFromTemplate(items),
    open: () => { const w = BrowserWindow.getAllWindows()[0]; if (w) { w.show(); w.focus() } else void openSavedWindowSession() },
    newWindow: () => runRendererCommand('file.newWindow'),
    recentVaults: () => recentVaultsFromSettings(readAppSettingsSync()),
    openVault: (path) => runRendererCommand('file.openVaultPath', { path }),
    syncNow: () => syncLanPeersNow('tray'),
    quit: () => app.quit(),
    log: (error) => logElectronError('lan_sync.tray_unavailable', error),
  })
}

function defaultBoundsForNewWindow(): Rectangle {
  const focused = BrowserWindow.getFocusedWindow()
  const display = focused && !focused.isDestroyed() ? screen.getDisplayMatching(focused.getBounds()) : screen.getPrimaryDisplay()
  return cascadedWindowFrame(defaultWindowBounds, display.workArea, BrowserWindow.getAllWindows().length)
}

function appSettingsPath() {
  return join(app.getPath('userData'), 'settings.json')
}

function appSessionStatePath() {
  return join(app.getPath('userData'), 'session-state.json')
}

function evalConfigDirectory(kind: 'test-gen' | 'eval') {
  return join(isDev ? process.cwd() : app.getAppPath(), 'eval-configs', kind === 'test-gen' ? 'test-gen' : 'eval')
}

// settings.json and session-state.json (electron/appSettingsFile.ts, STORE-4): one in-memory
// copy each, durable temp-then-rename writes, an unreadable file kept aside and never silently
// replaced, and the window-close sync write on the same copies as the queued updates.
const appSettingsStore = createAppSettingsStore({
  settingsPath: appSettingsPath,
  sessionStatePath: appSessionStatePath,
  sanitizeSettings: sanitizeDurableAppSettings,
  sanitizeSessionState,
  merge: mergeAppSettingsWithSessionState,
  prepare: prepareAppSettingsWrite,
  // A vault that left the registry (and no window mounts) loses its device index rows.
  onSettingsChanged: (before, after) => {
    const registryRoots = vaultRegistryPathsFromSettings(after)
    forgetVaultsTheDeviceNoLongerKnows(removedRegistryRoots(vaultRegistryPathsFromSettings(before), registryRoots), registryRoots)
  },
  onKeysChanged: (keys, after) => {
    broadcastAppSettingsChange(keys, after)
    refreshApplicationMenuSettings(keys, after)
    const helper = lanSyncHelper
    sendOllamaShareChange(keys, after, helper ? (change) => helper.stdin.write(lanHelperCommandLine(change)) : null)
  },
  log: (level, event, details) => poutineElectronLogger[level](event, details),
})

/** ST1: every window hears which shared settings keys changed, with their new values, and applies them. */
function broadcastAppSettingsChange(keys: string[], after: Record<string, unknown>) {
  const shared = keys.filter((key) => !isVolatileAppSettingKey(key))
  const change: AppSettingsChange = { keys: shared, values: Object.fromEntries(shared.map((key) => [key, after[key]])) }
  if (shared.length > 0) broadcastToWindows('app:settingsChanged', change)
}

function readAppSettings() {
  return appSettingsStore.read()
}

function updateAppSettings(updater: (current: Record<string, unknown>) => Record<string, unknown>): Promise<{ ok: true }> {
  return appSettingsStore.update(updater)
}

/** Origins already asked about this session, so Don't allow is not asked on every later settings save. */
const promptedConnectOrigins = boundedCache<string, true>(200)

/** A newly saved private-network model host is not reachable until the user allows it (SEC-1). */
async function approveNewConnectOrigins(before: unknown, after: unknown) {
  const already = new Set(approvedConnectOriginList(before))
  const wanted = configuredModelHostOrigins(after).filter((origin) => !already.has(origin) && promptedConnectOrigins.get(origin) === undefined)
  if (wanted.length === 0) return
  const accepted = [...already]
  for (const origin of wanted) {
    promptedConnectOrigins.set(origin, true)
    const options = {
      type: 'warning' as const,
      buttons: ['Don\'t allow', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      message: `Allow connections to ${origin}?`,
      detail: 'A model address on your network was saved. Poutine will not connect to it until you allow it. Only continue if you set this address yourself.',
    }
    const result = await showMessageBoxWithParent(options)
    if (result.response === 1) accepted.push(origin)
  }
  const next = uniqueSorted(accepted)
  if (next.length === already.size && next.every((origin) => already.has(origin))) return
  await updateAppSettings(() => ({ [approvedConnectOriginsKey]: next }))
}

async function writeAppSettings(patch: Record<string, unknown>) {
  return updateAppSettings(() => patch)
}

const windowSessionStore = createWindowSessionStore({
  readSettings: readAppSettings,
  updateSettings: updateAppSettings,
  readSettingsSync: readAppSettingsSync,
  writeSettingsSync: writeAppSettingsSync,
})

function windowSessionIdForWindow(win: BrowserWindow) {
  let sessionId = windowSessionIds.get(win.id)
  if (!sessionId) {
    sessionId = `window_${win.id}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
    windowSessionIds.set(win.id, sessionId)
  }
  return sessionId
}

function windowFromEvent(event: IpcMainInvokeEvent) {
  return BrowserWindow.fromWebContents(event.sender)
}

/** The sender window's own session id, '' for a sender that is no app window. */
function senderWindowSessionId(event: IpcMainInvokeEvent) {
  const win = windowFromEvent(event)
  return win ? windowSessionIdForWindow(win) : ''
}

/** The folder the sender window opened (`windowVaultAccess`) that `vaultId` names, if any. */
async function senderOpenedVaultRoot(senderId: number, vaultId: string) {
  return vaultRootNamedBy(vaultId, windowVaultAccess.rootsForSubscriber(senderId), {
    stampedId: stampedVaultId,
    pathId: vaultIdForPath,
    registry: normalizeAppSettingsWithVaultIdentity(await readAppSettings()).vaults,
  })
}

/** Does `vaultId` name a vault the sender window opened? */
async function senderOpenedVaultId(senderId: number, vaultId: string) {
  if (!vaultId) return false
  const ids = await windowVaultAccess.openedVaultIds(senderId, async (roots) => vaultIdsOfRoots(roots, {
    stampedId: stampedVaultId,
    pathId: vaultIdForPath,
    registry: normalizeAppSettingsWithVaultIdentity(await readAppSettings()).vaults,
  }))
  return ids.has(vaultId)
}

function windowIsActivelyFocused(win: BrowserWindow | null) {
  return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused())
}

function primaryWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  const next = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed()) ?? null
  mainWindow = next
  return next
}

function usableWindow(win: BrowserWindow | null | undefined) {
  return win && !win.isDestroyed() ? win : null
}

function rememberFocusedWindow(win: BrowserWindow) {
  const nextStack = [win.id, ...focusedWindowStack.filter((id) => id !== win.id)]
  focusedWindowStack.splice(0, focusedWindowStack.length, ...nextStack)
}

function forgetFocusedWindow(win: BrowserWindow) {
  const index = focusedWindowStack.indexOf(win.id)
  if (index >= 0) focusedWindowStack.splice(index, 1)
}

function mostRecentlyFocusedVisibleWindow() {
  for (const id of focusedWindowStack) {
    const win = BrowserWindow.fromId(id)
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) return win
  }
  return null
}

function targetWindow(preferredWindow?: BrowserWindow | null, strategy: 'default' | 'activation-stack' = 'default') {
  return usableWindow(preferredWindow)
    ?? BrowserWindow.getFocusedWindow()
    ?? (strategy === 'activation-stack' ? mostRecentlyFocusedVisibleWindow() : null)
    ?? primaryWindow()
}

function menuBrowserWindow(win: unknown) {
  return win instanceof BrowserWindow ? win : null
}

function broadcastToWindows<C extends IpcEventChannel>(channel: C, ...args: IpcEventArgs<C>) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) sendIpcEvent(win.webContents, channel, ...args)
  }
}

/** The live windows that opened the vault at `root` (null: every window), SEC-1 (electron/vaultEventRecipients.ts). */
function vaultEventWindows(root: string | null) {
  const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()).map((win) => ({ win, webContentsId: win.webContents.id }))
  return vaultEventRecipients(windows, root, windowVaultAccess).map(({ win }) => win)
}

/** A vault's event, only to the windows that opened that vault. */
function sendToVaultWindows<C extends IpcEventChannel>(root: string, channel: C, ...args: IpcEventArgs<C>) {
  for (const win of vaultEventWindows(root)) sendIpcEvent(win.webContents, channel, ...args)
}

function windowForWebContentsId(webContentsId: number) {
  return BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.webContents.id === webContentsId) ?? null
}

function queueDerivedStateOperation<T>(root: string, operation: () => Promise<T>) {
  return derivedStateQueues.run(root || '__global__', operation)
}

// ---- The vault write queue (electron/vaultWriteQueue.ts, STORE-9) ----------------------
// One queue per vault root, shared by every window and every main-side writer: the IPC
// file writes, the auto commits, the vault-open snapshot, the close and quit drain,
// restore, web clips, history restores and agent-run commits. The
// renderer's write coordinator is its client.

/** Vault roots this process knows (watched or trusted), longest first. */
function knownVaultRoots() {
  return [...new Set([...vaultMounts.roots(), ...vaultRootTrust().roots()])].sort((a, b) => b.length - a.length)
}

function isKnownVaultRoot(root: string) {
  const key = canonicalVaultRoot(root)
  if (!key) return false
  // Either spelling of one folder (`C:\Vault` and `C:/Vault`) is that vault (PORT-1).
  return knownVaultRoots().some((known) => canonicalVaultRoot(known) === key)
}

/**
 * A renderer file path (SEC-1, STORE-9): trusted (`assertTrustedFilePath`), then the vault
 * strictly holding it, which the sending window must have mounted, or a granted standalone file
 * (a save-dialog pick, an eval config) whose queue is its folder. Never a vault root itself and
 * never "the file's folder" for anything else (electron/vaultFileTarget.ts).
 */
async function senderVaultFile(senderId: number, path: unknown) {
  const trustedPath = await assertTrustedFilePath(path)
  const { root } = vaultFileTargetForWindow(trustedPath, {
    vaultRoots: knownVaultRoots(),
    standaloneFolders: [evalConfigDirectory('test-gen'), evalConfigDirectory('eval')],
    standaloneFiles: writableStandaloneFilePaths,
  }, (vaultRoot) => windowHasVault(senderId, vaultRoot))
  return { trustedPath, root }
}

/** A trusted vault root the sending window mounted (SEC-1): listing, history and restore IPC. */
async function assertSenderVaultRoot(senderId: number, root: unknown) {
  return assertMountedVaultRoot(root, assertTrustedVaultRoot, (trustedRoot) => windowHasVault(senderId, trustedRoot))
}

/** A file to read: a file picked in an open dialog (read-only, no mount), else a vault file the sender mounted. */
async function assertSenderReadableFilePath(senderId: number, path: unknown) {
  return (await importReadRoots.grantedReadPath(path)) ?? (await senderVaultFile(senderId, path)).trustedPath
}

function vaultQueuePath(root: string, trustedPath: string) {
  return relativeVaultMutationPath(root, trustedPath)
}

const vaultWriteQueues = createVaultWriteQueueRegistry((root) => createVaultWriteQueue(mainVaultQueueEffects(root), {
  // Only a vault auto-commits; a standalone file's folder is serialized but never committed.
  // A process that could not publish the instance lock does not auto-commit: the
  // owner instance is the one manager (a refused claim still lets the window read).
  autoCommit: () => vaultMayAutoCommit(root, {
    knownVault: isKnownVaultRoot(root),
    restoreRunning: vaultRestoresInProgress.has(restoreKey(root)),
    ownsInstanceLock: vaultInstanceLocks.owns(root),
  }),
}))

function vaultWriteQueueFor(root: string) {
  return vaultWriteQueues.for(root)
}

// ---- The device index service (electron/indexService/, READ-6) ------------------------
// One SQLite index file for every vault (userData/index-v<N>.sqlite), owned by a utility
// process: the desktop's only index (windows index nothing). Main tells it what changed — the
// queue's change events and commits, a sync's changedPaths, a vault-open catch-up — with or
// without a window open; windows read through a MessagePort each.
function envPositiveInteger(name: 'POUTINE_INDEX_READERS' | 'POUTINE_INDEX_WAL_FRAME_LIMIT') {
  const value = Number(devOnlyEnv(name))
  return Number.isInteger(value) && value > 0 ? value : undefined
}

const vaultOpenBarrier = createVaultOpenBarrier()
const indexServiceHost = createIndexServiceHost({
  fork: () => utilityProcess.fork(join(appDir, 'indexService.js'), [], { serviceName: 'Poutine Index', stdio: 'inherit', env: withTelemetryOff(process.env) }),
  start: () => ({
    type: 'start',
    folder: app.getPath('userData'),
    readerCount: envPositiveInteger('POUTINE_INDEX_READERS'),
    walFrameLimit: envPositiveInteger('POUTINE_INDEX_WAL_FRAME_LIMIT'),
  }),
  vaultIdForRoot: vaultKeyForRoot,
  // (c) The vault-open catch-up is a job of the vault's write queue (no window catches up),
  // queued after a window's vault-open snapshot, so a first build records that commit.
  changesSince: async (root, since) => {
    await vaultOpenBarrier.settled(root)
    const queue = vaultWriteQueueFor(root)
    return queue.run('index-service-catch-up', () => vaultChangesSince(runGit, root, since, {
      paths: queue.pendingPaths(),
    }))
  },
  // (a) What a queue commit changed (a snapshot takes outside edits too, STORE-11): a job of the
  // vault's write queue, so the pending paths read with the diff are those written after it.
  commitChanges: (root, from, head) => {
    const queue = vaultWriteQueueFor(root)
    return queue.run('index-service-commit-diff', async () => ({ changes: await vaultCommitChanges(runGit, root, from, head), pending: queue.pendingPaths() }))
  },
  isVaultRoot: (root) => isKnownVaultRoot(root),
  log: (level, event, details) => poutineElectronLogger[level](event, details),
})

/**
 * Main's own port into the index service (electron/mainIndexReader.ts): the clip server's
 * owner picker and owner check ask the people index's bounded operations (READ-1, KIND-3).
 */
let mainIndexPortSequence = 0
/** Main's own ports (the clip server's reader): they may read the vaults some window has mounted (SEC-1). */
const mainIndexPortIds = new Set<string>()
function vaultIdsMountedInAnyWindow(): string[] {
  return [...new Set([...indexServiceWindowVaults.values()].flatMap((vaults) => [...vaults.values()]))]
}
async function updateMainIndexPortVaults() {
  await mainIndexPortVaultChain.run(async () => {
    const vaultIds = vaultIdsMountedInAnyWindow()
    await Promise.all([...mainIndexPortIds].map((portId) => indexServiceHost.setPortVaults(portId, vaultIds)))
  })
}
const mainIndexReader = createMainIndexReader({
  connect: () => {
    const { port1, port2 } = new MessageChannelMain()
    const portId = `main_${++mainIndexPortSequence}`
    for (const old of mainIndexPortIds) indexServiceHost.disconnectPort(old)
    mainIndexPortIds.clear()
    mainIndexPortIds.add(portId)
    indexServiceHost.connectPort(portId, port1, vaultIdsMountedInAnyWindow())
    return servicePortFromMainPort(port2)
  },
})
indexServiceHost.onExited(() => mainIndexReader.reconnect())
// Text extraction after a source is saved (102e). The save itself does not wait. iOS never starts this.
const sourceTextExtraction = createSourceTextExtractionQueue({
  readText: (root, relativePath) => readVaultFileText(root, relativePath),
  readBytes: (root, relativePath) => readVaultQueueFileBytes(root, relativePath),
  run: (root, job) => vaultWriteQueueFor(root).run('source-text-extraction', (context) => job({
    writeText: (path, content) => context.writeText(path, content),
    writeBytes: (path, bytes) => context.writeBinary(path, bytes),
  })),
  listSourceIds: async (root) => mainIndexReader.query('objectIdsForKind', { kind: 'source' }, await vaultKeyForRoot(root)),
  log: (event, error) => logElectronError(event, error),
  // Image sources: Vision for a page saved without text, then the Ollama pass (CAM-5, D6-D8).
  pageReading: { store: mainPageStoreFor, engines: () => macPageEngines() },
})
// A file a sync made unreadable shows in every window of its vault as it happens (SE4).
indexServiceHost.onReadErrors((events) => { for (const event of events) if (event.subject?.root) sendToVaultWindows(event.subject.root, 'app:notice', event) })
const clipPeopleReader: ClipPeopleReader = {
  nameMatches: (vaultId, query) => mainIndexReader.query('personNameMatches', { query }, vaultId),
  byIds: (vaultId, ids) => mainIndexReader.query('personCandidatesByIds', { ids }, vaultId),
}

/** Each window's MessagePort ids into the service (one per connect), closed with the window. */
const indexServicePortsByWebContents = new Map<number, Set<string>>()
let nextIndexServicePort = 1

/**
 * SEC-1: the vaults each window may read through its ports: per mounted root, the id the
 * service answered `index-service:vaultReady` with for that window. A port reads only these
 * (the service refuses any other vault in a read's scope), and a vault the window unmounts
 * stops being readable through it.
 */
const indexServiceWindowVaults = new Map<number, Map<string, string>>()

function indexServiceVaultIdsFor(webContentsId: number): string[] {
  return [...new Set(indexServiceWindowVaults.get(webContentsId)?.values() ?? [])]
}

/** Tells the service which vaults each of the window's ports may read now (waits for it to hold them). */
async function updateIndexServicePortVaults(webContentsId: number) {
  const vaultIds = indexServiceVaultIdsFor(webContentsId)
  await Promise.all([...(indexServicePortsByWebContents.get(webContentsId) ?? [])].map((portId) => indexServiceHost.setPortVaults(portId, vaultIds)))
  await updateMainIndexPortVaults()
}

/**
 * Grant and revoke of one window's index ports run one at a time, and each one
 * re-reads the mounts it is about to publish. Overlapping `setPortVaults` calls
 * otherwise finish out of order and a vault unmounted before the grant lands
 * stays readable (SEC-1).
 */
const indexServiceVaultGrantChain = serialByKey<number>()
const mainIndexPortVaultChain = serialChain()

/** A window's vault is ready under `vaultId`: its ports may read it, if the window mounted it. */
async function grantIndexServiceVault(webContentsId: number, root: string, vaultId: string) {
  await indexServiceVaultGrantChain.run(webContentsId, async () => {
    if (!vaultMounts.subscriberIds(root).includes(webContentsId)) return
    let vaults = indexServiceWindowVaults.get(webContentsId)
    if (!vaults) {
      vaults = new Map()
      indexServiceWindowVaults.set(webContentsId, vaults)
    }
    if (vaults.get(vaultMountKey(root)) === vaultId) return
    vaults.set(vaultMountKey(root), vaultId)
    await updateIndexServicePortVaults(webContentsId)
    // The index can list this vault now. Sources with no text yet (a quit mid-extract, or a file synced while closed) are extracted in the background.
    sourceTextExtraction.sweep(root)
  })
}

/** A window unmounted a vault: its ports can't read it any more. */
async function revokeIndexServiceVault(webContentsId: number, root: string) {
  await indexServiceVaultGrantChain.run(webContentsId, async () => {
    if (!indexServiceWindowVaults.get(webContentsId)?.delete(vaultMountKey(root))) return
    await updateIndexServicePortVaults(webContentsId)
  })
}

/** Closes every port a window's page holds into the service (its reads are cancelled). */
function releaseIndexServicePorts(webContentsId: number) {
  const ports = indexServicePortsByWebContents.get(webContentsId)
  if (!ports || ports.size === 0) return
  poutineElectronLogger.info('index_service.ports_released', { webContentsId, ports: [...ports] })
  for (const id of ports) indexServiceHost.disconnectPort(id)
  ports.clear()
}

/**
 * A window asks for its port into the index service: main creates a channel, hands one end
 * to the service and posts the other to the window (preload passes it to the page, whose
 * read-model client reads through it). A page's ports are released when it goes: the window
 * closes, its renderer is gone, or it navigates or reloads (the new page connects again).
 */
function connectWindowToIndexService(sender: Electron.WebContents, options: { reconnect?: boolean } = {}) {
  const { port1, port2 } = new MessageChannelMain()
  const portId = `window_${sender.id}_${nextIndexServicePort++}`
  indexServiceHost.connectPort(portId, port1, indexServiceVaultIdsFor(sender.id))
  let ports = indexServicePortsByWebContents.get(sender.id)
  if (!ports) {
    const created = new Set<string>()
    ports = created
    indexServicePortsByWebContents.set(sender.id, created)
    const webContentsId = sender.id
    sender.once('destroyed', () => {
      releaseIndexServicePorts(webContentsId)
      indexServicePortsByWebContents.delete(webContentsId)
      indexServiceWindowVaults.delete(webContentsId)
      // best-effort: re-announcing vaults to the index port is retried on the next change
      void updateMainIndexPortVaults().catch(() => undefined)
    })
    sender.on('render-process-gone', () => releaseIndexServicePorts(webContentsId))
    sender.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) releaseIndexServicePorts(webContentsId)
    })
  }
  // SEC-1: a renderer connecting in a loop can't open unbounded channels: its oldest ports close.
  for (const evicted of indexServicePortsToEvict(ports)) {
    indexServiceHost.disconnectPort(evicted)
    ports.delete(evicted)
  }
  ports.add(portId)
  // `reconnect`: the service restarted; the page's read-model transport takes this port in place of its dead one.
  postIpcEvent(sender, 'index-service:port', { portId, ...(options.reconnect ? { reconnect: true } : {}) }, [port2])
  return { ok: true as const, portId }
}

// The service exited unexpectedly: every page that held a port gets a new one (its client
// re-sends what it was waiting for) and the mounted vaults open again in the new service.
indexServiceHost.onExited(() => {
  // A quit (or the signal that started it) stops the service with the app: nothing to reconnect.
  if (appIsQuitting) return
  for (const [webContentsId, ports] of indexServicePortsByWebContents) {
    if (ports.size === 0) continue
    ports.clear()
    const contents = webContents.fromId(webContentsId)
    if (contents && !contents.isDestroyed()) connectWindowToIndexService(contents, { reconnect: true })
  }
  for (const root of vaultMounts.roots()) openVaultInIndexService(root)
})

/**
 * (c) A window mounted the vault: the service opens it and catches it up (forked on its first
 * vault). The window does no indexing: it waits for `index-service:vaultReady`.
 */
function openVaultInIndexService(root: string) {
  void indexServiceHost.vaultOpened(root)
    .catch((error: unknown) => poutineElectronLogger.warn('index_service.vault_open_failed', { reason: unknownErrorMessage(error, 'unknown') }))
}

/**
 * Vaults the device no longer knows (left the registry, no window mounts them) lose their
 * device index rows (electron/vaultIndexRetention.ts). A window's unmount alone never does.
 */
function forgetVaultsTheDeviceNoLongerKnows(roots: readonly string[], registryRoots: readonly string[]) {
  for (const root of roots) {
    if (deviceStillKnowsVault(root, { registryRoots, mountedRoots: vaultMounts.roots() })) continue
    void (async () => {
      try {
        const forgotten = await indexServiceHost.forgetVault(vaultIndexRootKey(root))
        if (forgotten.length > 0) poutineElectronLogger.info('index_service.vault_forgotten', { count: forgotten.length })
      } catch (error: unknown) {
        return poutineElectronLogger.warn('index_service.vault_forget_failed', { reason: unknownErrorMessage(error, 'unknown') })
      }
    })()
  }
}

/** (a) After a queue commit: the commit and its parent, so the service can record what it now holds. */
async function reportQueueCommitToIndexService(root: string) {
  const revisions = await runGit(root, ['rev-parse', 'HEAD', 'HEAD^'])
  const [head, parent] = revisions.stdout.split('\n').map((line) => line.trim())
  if (head && /^[0-9a-f]{40}$/u.test(head)) void indexServiceHost.queueCommitted(root, /^[0-9a-f]{40}$/u.test(parent ?? '') ? parent ?? null : null, head)
}

/** (b) A sync's report of what it changed reaches the index service too, with no window open:
 *  the paths it names, or — when the sync couldn't say what it changed — the whole vault read
 *  again ("unknown" is never "nothing changed", STORE-11). */
function forwardSyncReportToIndexService(event: SyncEvent) {
  const root = event.repoPath
  if (!root) return
  const changes = syncReportedVaultChanges(root, event)
  if (changes === null) {
    poutineElectronLogger.warn('index_service.sync_changes_unknown', { status: event.kind === 'sync_complete' ? String(event.status ?? '') : '' })
    void indexServiceHost.rebuild(root)
      .catch((error: unknown) => poutineElectronLogger.warn('index_service.sync_rebuild_failed', { reason: unknownErrorMessage(error, 'unknown') }))
    return
  }
  if (!changes.length) return
  sourceTextExtraction.notePaths(root, changes.filter((change) => change.event === 'change').map((change) => change.relativePath))
  void indexServiceHost.syncChanged(root, changes.map((change) => ({ path: change.relativePath, status: change.event === 'unlink' ? 'D' : 'M' })))
    .catch((error: unknown) => poutineElectronLogger.warn('index_service.sync_forward_failed', { reason: unknownErrorMessage(error, 'unknown') }))
}

/** Each window sees a queue write as its own (`local-ui`) or as a change to re-read (STORE-2). */
function broadcastVaultChange(root: string, change: VaultChangeEvent, origin: VaultQueueOrigin) {
  for (const win of vaultEventWindows(root)) {
    const source = vaultChangeSourceForWindow(change.source, origin, win.webContents.id)
    sendIpcEvent(win.webContents, 'vault:changed', root, source === change.source ? change : { ...change, source })
  }
}

/** The file system, git and window effects of one vault's queue. */
// e2e seam "<ms>:<path prefix>": a vault op under the prefix waits that long first, like a slow disk.
const slowVaultWrite = /^(\d+):(.+)$/u.exec(devOnlyEnv('POUTINE_TEST_SLOW_VAULT_WRITE') ?? '')

function mainVaultQueueEffects(root: string): VaultWriteQueueEffects {
  const absolute = (relativePath: string) => join(root, relativePath)
  // What a change event reports about the op that made it.
  const facts = new WeakMap<VaultFileOp, { generation: number; contentHash?: string }>()
  return {
    readText: (path) => readVaultFileText(root, path),
    readBytes: (path) => readVaultQueueFileBytes(root, path),
    async apply(op) {
      if (slowVaultWrite && 'path' in op && op.path.startsWith(slowVaultWrite[2] ?? '')) await new Promise((resolve) => setTimeout(resolve, Number(slowVaultWrite[1])))
      const generation = nowMs()
      const applied = await applyVaultQueueOp(root, op, {
        beforeTextWrite: (path, content) => mainInvariants.beforeTextWrite(root, path, content),
        contentHash: sha256Hex,
      })
      facts.set(op, { generation, ...(applied.contentHash ? { contentHash: applied.contentHash } : {}) })
    },
    // R10: an auto commit or snapshot never makes the queue wait behind a sync holding the
    // repo write lock; its paths stay pending and the queue retries.
    commit: (request) => (request.kind === 'auto' || request.kind === 'snapshot') && repoWriteLockHeldByLiveWriter(root)
      ? Promise.resolve({ committed: false, deferred: true })
      : commitQueuedVaultWork(root, request),
    emitChange(change) {
      // The app's own runtime files (diagnostics log) are not vault changes: reporting them
      // would feed the diagnostics logger its own writes. The event names the file by its
      // vault-relative path only (PORT-1).
      if (isRuntimeInternalVaultPath(change.path)) return
      const fact = change.op ? facts.get(change.op) : undefined
      broadcastVaultChange(root, {
        root,
        relativePath: change.path,
        event: change.event,
        source: change.source ?? 'local-ui',
        ...(change.event === 'change' && fact?.contentHash ? { contentHash: fact.contentHash } : {}),
        generation: fact?.generation ?? nowMs(),
      }, change.job.origin)
      // (a) Once per change, however many windows have the vault open.
      indexServiceHost.queueChanged(root, change.path, change.event)
      if (change.event === 'change') sourceTextExtraction.notePath(root, change.path)
      // FR87: a running agent's own write records the blob this job left, read inside the job.
      agentRunServices.queueChanged(root, change.path, change.event, change.job.origin, vaultOpAgentRunId(change.op))
    },
    // A running agent holds the files it wrote: they become its one run commit.
    committable: (path) => Boolean(committableRelativePath(root, path)) && !isRuntimeInternalVaultPath(absolute(path)) && !sandboxAgentHost.holdsPath(root, path),
    // SD3: every commit outcome; a failure is logged and every window of the vault shows it
    // (the "History isn't being saved" notice, with Retry) until a commit succeeds.
    onCommitHealth: (health, failure) => {
      if (failure) poutineElectronLogger.warn('workspace_git.flush_failed', { job: failure.job.id, state: health.state, reason: unknownErrorMessage(failure.error, 'Unable to commit workspace files.') })
      sendToVaultWindows(root, 'app:notice', commitHealthNoticeEvent(root, health))
    },
  }
}

/** The git work of a queue commit job, under the repo write lock (SYNC-3, inside the commit functions). */
async function commitQueuedVaultWork(root: string, request: VaultCommitRequest) {
  const result = request.kind === 'snapshot' || request.paths === 'all'
    ? await commitWorkspaceSnapshot(root)
    : await commitWorkspaceFiles(root, [...request.paths])
  // After the repo lock: the question about a cloud vault's missing files waits for the user (SD2).
  if (request.kind === 'snapshot' || request.paths === 'all') void cloudVaultDeletions.askPending(root)
  if (!result.ok) throw new Error(result.reason)
  if (result.committed) {
    // Remote sync piggybacks on the commit cadence: a commit arms the debounced push to the
    // configured git remote. Every window refreshes its git history.
    scheduleRemoteSyncPush(root)
    sendToVaultWindows(root, 'vault:committed', root)
    // best-effort: a commit report to the index service is retried; commit health already reports the commit
    if (isKnownVaultRoot(root)) await reportQueueCommitToIndexService(root).catch(() => undefined)
  }
  return {
    committed: Boolean(result.committed),
    ...(result.deferred ? { deferred: true } : {}),
    ...(result.keepPending?.length ? { keepPending: result.keepPending } : {}),
  }
}

/** A renderer text write: one job of its vault's queue, with compare-before-write (SEC-1 path trust first). */
async function queueTrustedVaultTextWrite(senderId: number, path: string, content: unknown, condition: VaultTextWriteCondition, attribution: VaultWriteAttribution = {}) {
  if (typeof content !== 'string') throw new Error('A vault text write needs text content.')
  const { trustedPath, root } = await senderVaultFile(senderId, path)
  const origin: VaultQueueOrigin = senderId
  return vaultWriteQueueFor(root).write({ path: vaultQueuePath(root, trustedPath), content, ...condition, ...attribution }, origin)
}

function readAppSettingsSync() {
  return appSettingsStore.readSync()
}

/** A patch applied at once (window close, quit, the startup vault); a file that can't be written is logged, never thrown into a close. */
function writeAppSettingsSync(patch: Record<string, unknown>) {
  try {
    appSettingsStore.writeSync(patch)
  } catch (error) {
    poutineElectronLogger.warn('app_settings.sync_write_refused', { reason: unknownErrorMessage(error, 'unknown') })
  }
}

function prepareAppSettingsWrite(
  currentSettings: Record<string, unknown>,
  currentSessionState: Record<string, unknown>,
  patch: Record<string, unknown>,
) {
  const { durable: durablePatch, session: sessionPatch } = splitAppSettingsByDurability(patch)
  const nextSettings = sanitizeDurableAppSettings({ ...currentSettings, ...durablePatch })
  const nextSessionState = sanitizeSessionState({ ...currentSessionState, ...sessionPatch })
  const settingsChanged = stableJsonValue(nextSettings) !== stableJsonValue(currentSettings)
  const sessionStateChanged = stableJsonValue(nextSessionState) !== stableJsonValue(currentSessionState)
  const shouldWriteSessionState = sessionStateChanged
  return {
    nextSettings,
    nextSessionState,
    settingsChanged,
    shouldWriteSessionState,
  }
}

function browserExtensionRoot() {
  return join(isDev ? process.cwd() : app.getAppPath(), 'browser-extension', 'poutine-clipper')
}

function macShareExtensionPath() {
  if (!macShareExtensionSupported(hostPlatform())) return ''
  const packagedContentsPath = join(dirname(dirname(process.execPath)), 'PlugIns', 'PoutineShareExtension.appex')
  if (existsSync(packagedContentsPath)) return packagedContentsPath
  return join(process.cwd(), 'mac', 'ShareExtension', '.build', 'PoutineShareExtension.appex')
}

async function macShareExtensionStatus(): Promise<MacShareExtensionStatus> {
  if (!macShareExtensionSupported(hostPlatform())) return { available: false, registered: false, enabled: false, reason: 'Mac share extensions are only available on macOS.' }
  const extensionPath = macShareExtensionPath()
  const available = Boolean(extensionPath && existsSync(extensionPath))
  const result = await runCommand('pluginkit', ['-m', '-A', '-D', '-v', '-i', macShareExtensionBundleId], { allowFailure: true })
  const output = `${result.stdout}\n${result.stderr}`.trim()
  const registered = output.includes(macShareExtensionBundleId) && !output.includes('(no matches)')
  const enabled = registered && new RegExp(`^\\s*\\+.*${escapeRegExp(macShareExtensionBundleId)}`, 'imu').test(output)
  return {
    available,
    registered,
    enabled,
    ...(extensionPath ? { extensionPath } : {}),
    ...(!available ? { reason: missingHelperMessage('share-extension', extensionPath ?? 'PoutineShareExtension.appex') } : {}),
  }
}

async function openMacShareExtensionSettings(): Promise<{ ok: true }> {
  const urls = [
    'x-apple.systempreferences:com.apple.ExtensionsPreferences?com.apple.share-services',
    'x-apple.systempreferences:com.apple.ExtensionsPreferences',
  ]
  for (const url of urls) {
    const opened = await runCommand('open', [url], { allowFailure: true })
    if (opened.code === 0) return { ok: true }
  }
  throw new Error('Unable to open System Settings Extensions.')
}

async function openMacShareExtensionInstaller(): Promise<MacShareExtensionInstallerResult> {
  if (!macShareExtensionSupported(hostPlatform())) return { ok: false, reason: 'mac-share-unsupported' }
  const status = await macShareExtensionStatus()
  if (status.extensionPath && existsSync(status.extensionPath)) {
    await runCommand('pluginkit', ['-a', status.extensionPath], { allowFailure: true })
    await runCommand('pluginkit', ['-e', 'use', '-i', macShareExtensionBundleId], { allowFailure: true })
  }
  await openMacShareExtensionSettings()
  const refreshed = await macShareExtensionStatus()
  return {
    ok: true,
    title: refreshed.enabled ? 'Mac Share Extension Enabled' : 'Enable Mac Share Extension',
    message: refreshed.enabled
      ? 'The Poutine macOS Share extension is registered and enabled.'
      : 'Poutine opened the macOS Extensions settings. Enable Poutine in Sharing so other Mac apps can send text, links, and images to Quick Entry.',
    extensionPath: refreshed.extensionPath,
    openLabel: 'Open Extensions Settings',
    steps: [
      'Open System Settings > Privacy & Security > Extensions > Sharing.',
      'Turn on Poutine.',
      'If Poutine is not listed, open the packaged Poutine app once, then log out and back in or restart macOS.',
      'Share selected text, a webpage, or an image from another Mac app and choose Poutine.',
    ],
  }
}

function browserExtensionVersion() {
  try {
    return readFileSync(join(browserExtensionRoot(), 'VERSION'), 'utf8').trim()
  } catch {
    // best-effort: a missing extension version file is blank
    return ''
  }
}

function browserExtensionBrowserFromValue(value: unknown): BrowserExtensionBrowser {
  return value === 'safari' ? 'safari' : 'chrome'
}

function safariExtensionProjectLocation() {
  return join(app.getPath('userData'), 'browser-extension', 'safari')
}

function safariExtensionPbxprojPath(projectLocation: string) {
  const nested = join(projectLocation, 'Poutine Clipper', 'Poutine Clipper.xcodeproj', 'project.pbxproj')
  if (existsSync(nested)) return nested
  return join(projectLocation, 'Poutine Clipper.xcodeproj', 'project.pbxproj')
}

async function repairSafariExtensionBundleIdentifiers(projectLocation: string) {
  const pbxprojPath = safariExtensionPbxprojPath(projectLocation)
  if (!existsSync(pbxprojPath)) return
  const source = await readFile(pbxprojPath, 'utf8')
  const lines = source.split('\n')
  let inBuildSettings = false
  let target: 'app' | 'extension' | '' = ''
  const next = lines.map((line) => {
    if (line.includes('buildSettings = {')) {
      inBuildSettings = true
      target = ''
      return line
    }
    if (inBuildSettings && line.includes('INFOPLIST_FILE = "Poutine Clipper Extension/Info.plist"')) {
      target = 'extension'
      return line
    }
    if (inBuildSettings && line.includes('INFOPLIST_FILE = "Poutine Clipper/Info.plist"')) {
      target = 'app'
      return line
    }
    if (inBuildSettings && line.includes('PRODUCT_BUNDLE_IDENTIFIER =')) {
      if (target === 'app') return line.replace(/PRODUCT_BUNDLE_IDENTIFIER = .*;/, `PRODUCT_BUNDLE_IDENTIFIER = ${safariContainerBundleId};`)
      if (target === 'extension') return line.replace(/PRODUCT_BUNDLE_IDENTIFIER = .*;/, `PRODUCT_BUNDLE_IDENTIFIER = ${safariExtensionBundleId};`)
    }
    if (inBuildSettings && /^\s*};\s*$/.test(line)) {
      inBuildSettings = false
      target = ''
    }
    return line
  }).join('\n')
  if (next !== source) await writeFileAtomic(pbxprojPath, next, { mode: 0o644, preserveMode: true, createParents: false })
}

function browserExtensionStatusFromSettings(settings: Record<string, unknown>): BrowserExtensionStatus {
  const installedRecord = readSetting(settings, 'browserExtensionInstalled')
  const latestVersion = browserExtensionVersion()
  const browsers: BrowserExtensionStatus['browsers'] = browserExtensionBrowsers(hostPlatform()).map((browser) => {
    const version = installedRecord[browser]?.version
    const text = typeof version === 'string' ? version : ''
    return { browser, installed: Boolean(text), version: text, needsUpdate: Boolean(latestVersion) && text !== latestVersion }
  })
  return { latestVersion, browsers }
}

function currentVaultPathFromSettings(settings: Record<string, unknown>) {
  const normalized = normalizeAppSettingsWithVaultIdentity(settings)
  const vaultId = normalized.lastActiveVaultId
  const path = vaultId ? normalized.vaults[vaultId]?.path : ''
  return typeof path === 'string' && path.trim() ? path : ''
}

function recentVaultsFromSettings(settings: Record<string, unknown>) {
  return [...readSetting(settings, 'recentVaults').slice(0, 8)]
}

function withRecentVault(settings: Record<string, unknown>, root: string) {
  const resolved = resolve(root)
  return [resolved, ...recentVaultsFromSettings(settings).filter((item) => resolve(item) !== resolved)].slice(0, 8)
}

function vaultRegistryPathsFromSettings(settings: Record<string, unknown>) {
  const { vaults } = normalizeAppSettingsWithVaultIdentity(settings)
  return Object.values(vaults).map((vault) => vault.path).filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
}

/** A root a main-process flow produced (native chooser, create-vault): trusted from now on. */
function grantVaultRoot(root: string | null | undefined) {
  vaultRootTrust().grant(root)
}

/** Trusted already, or a known vault that still carries its registered id (session grant). */
function isTrustedVaultRootSync(root: string, settings: Record<string, unknown>) {
  if (!root?.trim()) return false
  if (vaultRootTrust().has(root)) return true
  const known = knownVaultRootForMount(settings, root, readVaultSettingsYamlSync)
  if (!known.ok) return false
  vaultRootTrust().grantForSession(known.root)
  return true
}

/** The active vault root from settings, only when main trusts it (the registry is renderer-writable). */
function trustedActiveVaultRoot(settings: Record<string, unknown>) {
  const root = currentVaultPathFromSettings(settings)
  return root && isTrustedVaultRootSync(root, settings) ? root : ''
}

/** A save-dialog pick: the renderer may write this one file (SEC-1). Open-dialog picks use importReadRoots.grantFile. */
function grantWritableStandaloneFile(path: string | null | undefined) {
  if (path?.trim()) writableStandaloneFilePaths.add(resolve(path))
}

/** Main refuses a renderer settings patch that steers what main trusts or names a volatile window key (SEC-1). */
function assertRendererSettingsPatch(patch: Record<string, unknown>, settingsBeforeWrite: Record<string, unknown>, callerMeta: unknown) {
  const mainOnly = nonRendererKeysIn(patch)
  if (mainOnly.length > 0) throw new Error(`These settings are written by Poutine itself, not by a window: ${mainOnly.join(', ')}${writeSettingsCallerSummary(callerMeta)}`)
  const untrusted = untrustedSettingsPatchReason(patch, {
    current: { ...normalizeAppSettingsWithVaultIdentity(settingsBeforeWrite), customBackupFolderPath: readSetting(settingsBeforeWrite, 'customBackupFolderPath'), bluetoothDeviceIdentity: readRawSetting(settingsBeforeWrite, 'bluetoothDeviceIdentity') },
    isTrustedRoot: (root) => isTrustedVaultRootSync(root, settingsBeforeWrite),
  })
  if (untrusted) throw new Error(`${untrusted}${writeSettingsCallerSummary(callerMeta)}`)
  assertRendererLeavesRunMcpServers(Object.keys(patch))
  const volatileKeys = Object.keys(patch).filter(isVolatileAppSettingKey)
  if (volatileKeys.length > 0) {
    throw new Error(`Volatile window session keys must be written through window session APIs: ${volatileKeys.join(', ')}${writeSettingsCallerSummary(callerMeta)}`)
  }
}

async function assertAllowedSettingsVaultPath(patch: Record<string, unknown>) {
  if (!Object.prototype.hasOwnProperty.call(patch, 'vaultPath')) return
  if (typeof patch.vaultPath !== 'string' || !patch.vaultPath.trim()) return
  if (!isTrustedVaultRootSync(resolve(patch.vaultPath), await readAppSettings())) throw new Error('Vault path changes must use the native folder chooser.')
}

async function selectedVaultRoot() {
  return trustedActiveVaultRoot(await readAppSettings())
}

function trustedFileRoots(selectedRoot = '') {
  return [
    selectedRoot,
    ...vaultRootTrust().roots(),
    evalConfigDirectory('test-gen'),
    evalConfigDirectory('eval'),
  ].filter(Boolean)
}

function trustedVaultRoots(selectedRoot = '') {
  return [
    selectedRoot,
    ...vaultRootTrust().roots(),
  ].filter(Boolean)
}

/** Exactly a trusted vault root — never a folder inside one, nor one whose realpath is in `.git` (electron/vaultPathTrust.ts, SEC-1). */
async function assertTrustedVaultRoot(root: unknown) {
  return resolveTrustedVaultRootReal(root, trustedVaultRoots(await selectedVaultRoot()))
}

/** Inside a trusted root (also by realpath, so no symlink leads out of it or into `.git`), or a save-dialog file (SEC-1). */
async function assertTrustedFilePath(path: unknown) {
  return resolveTrustedFilePathReal(path, trustedFileRoots(await selectedVaultRoot()), writableStandaloneFilePaths)
}

// Files picked in an open dialog are readable but never writable (electron/readOnlyImportRoots.ts).
const importReadRoots = new ReadOnlyImportRoots()

/**
 * The device-local current user for the vault at `vaultPath` (app settings
 * `currentUserByVault`, keyed by the vault's synced vaultId), not the legacy
 * synced `currentUserId` in settings.yaml.
 */
async function deviceCurrentUserForVault(vaultPath: string, appSettings: Record<string, unknown>) {
  return currentUserFromAppSettings(appSettings, { vaultId: await stampedVaultId(vaultPath) }, vaultPath)
}

function shortObjectId(prefix: 'note' | 'task') {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
}

function sha256Hex(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

function browserFromPayload(value: unknown): 'chrome' | 'safari' {
  return value === 'safari' ? 'safari' : 'chrome'
}

/** A clip server request's body (SJ8): over 15 MB it is refused with a 413 the clipper can read. */
async function readClipRequestBody(request: IncomingMessage) {
  return (await readRequestBody(request, maxBrowserClipBodyBytes, browserClipTooLargeReason)).toString('utf8')
}

function sendClipJson(response: ServerResponse, statusCode: number, payload: Record<string, unknown>, origin?: string) {
  const corsOrigin = browserClipCorsOrigin(origin)
  response.writeHead(statusCode, {
    ...(corsOrigin ? { 'access-control-allow-origin': corsOrigin, vary: 'Origin' } : {}),
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': `content-type, ${browserClipPairingHeader}`,
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(payload))
}

async function handleBrowserExtensionHeartbeat(payload: Record<string, unknown>) {
  const settings = await readAppSettings()
  const browser = browserFromPayload(payload.browser)
  const installed = readSetting(settings, 'browserExtensionInstalled')
  const nextInstalled = {
    ...installed,
    [browser]: { version: typeof payload.version === 'string' ? payload.version : '', checkedAt: nowDate().toISOString() },
  }
  await writeAppSettings({ browserExtensionInstalled: nextInstalled })
  return browserExtensionStatusFromSettings({ ...settings, browserExtensionInstalled: nextInstalled })
}

async function handleBrowserClip(payload: Record<string, unknown>, options: { vaultPath?: string; origin?: 'extension' | 'in-app-browser' } = {}) {
  const settings = await readAppSettings()
  // The in-app browser's Clip button (browser:clip below) passes the SENDING
  // window's own vault; other callers (the extension's HTTP clip server, which
  // has no per-window context) keep the last-active-vault fallback (B11).
  const vaultPath = options.vaultPath || currentVaultPathFromSettings(settings)
  if (!vaultPath) throw new Error('No Poutine vault is selected.')
  const currentUserId = await deviceCurrentUserForVault(vaultPath, settings)
  const task = payload.task && typeof payload.task === 'object' ? payload.task as Record<string, unknown> : {}
  const screenshot = payload.screenshot && typeof payload.screenshot === 'object' ? payload.screenshot as Record<string, unknown> : {}
  const fullImage = validateBrowserClipDataUrl(screenshot.fullDataUrl)
  const thumbnail = validateBrowserClipDataUrl(screenshot.thumbnailDataUrl)
  // The owner is the id of a person of this vault, checked in the index, or the clip is refused (KIND-3, READ-2).
  const ownerId = await checkedClipOwnerId(clipPeopleReader, await vaultKeyForRoot(vaultPath), task.ownerId)
  const captured = await captureSource({
    origin: options.origin ?? 'extension',
    clip: {
      title: typeof payload.title === 'string' ? payload.title : '',
      url: safeBrowserClipUrl(payload.url),
      excerpt: typeof payload.excerpt === 'string' ? payload.excerpt : '',
      noteMarkdown: typeof payload.noteMarkdown === 'string' ? payload.noteMarkdown : '',
      pageHtml: typeof payload.pageHtml === 'string' ? payload.pageHtml : '',
      screenshot: browserClipScreenshot(fullImage, thumbnail),
      task: {
        title: typeof task.title === 'string' ? task.title : '',
        ownerId,
        dueDate: typeof task.dueDate === 'string' ? task.dueDate : '',
        urgent: task.urgent === true,
      },
      currentUserId,
      now: nowIso(),
      createTaskId: () => shortObjectId('task'),
      hash: browserClipHash,
    },
  })
  if (!captured.ok || captured.shape !== 'web') throw new Error(captured.ok ? 'That clip was not a page.' : captured.message)
  const plan = captured.plan

  // One batch job of the vault's write queue: every file written atomically (temp + rename),
  // never interleaved with other vault writes, and committed together (STORE-9).
  // A re-clip's replaced capture files are deleted in that batch, only while they are what the
  // earlier clip wrote and nothing links them (F7); a kept one is logged.
  const vaultId = await vaultKeyForRoot(vaultPath)
  const { keptFiles, ...saved } = await persistBrowserClipImportPlan(plan, {
    readText: (relativePath) => readVaultFileText(vaultPath, relativePath),
    readBytes: (relativePath) => readVaultQueueFileBytes(vaultPath, relativePath),
    exists: (relativePath) => existsSync(join(vaultPath, relativePath)),
    hash: browserClipHash,
    fileLinkers: (paths) => mainIndexReader.query('fileLinkers', { paths }, vaultId),
    queue: vaultWriteQueueFor(vaultPath),
  })
  for (const kept of keptFiles) poutineElectronLogger.warn('browser_clip.replaced_file_kept', { reasonCode: kept.reason })
  // The in-app browser's window gets the result from browser:clip; a clip from outside (the extension) tells the vault's windows.
  tellVaultWindowsOfReclip(saved, options.origin, (event) => sendToVaultWindows(vaultPath, 'browser:reclipped', event))
  return saved
}

function browserClipHash(bytes: string | Uint8Array) {
  return sha256Hex(typeof bytes === 'string' ? bytes : Buffer.from(bytes))
}

// The clipper's pairing code (R31 clip-server auth): made once per profile, kept in secure
// storage, shown in Settings ▸ Browser Clipper and sent by the extension with every request.
const browserClipPairingSecret = 'browser-clip-pairing-code'
let browserClipPairingCodeValue: Promise<string> | null = null
function browserClipPairingCode() {
  browserClipPairingCodeValue ??= (async () => {
    const stored = await secretStore.get(browserClipPairingSecret)
    if (stored) return stored
    const code = randomBytes(12).toString('base64url')
    await secretStore.set(browserClipPairingSecret, code)
    return code
  })().catch((error: unknown) => {
    browserClipPairingCodeValue = null
    throw error
  })
  return browserClipPairingCodeValue
}

/** A clip's screenshot pair, each stored under the extension its bytes (then the C7 table) name. */
function browserClipScreenshot(full: BrowserClipDataUrl | null, thumbnail: BrowserClipDataUrl | null) {
  const fullExtension = full && imageExtensionFor(full.bytes, full.mimeType)
  const thumbnailExtension = thumbnail && imageExtensionFor(thumbnail.bytes, thumbnail.mimeType)
  if (!full || !thumbnail || !fullExtension || !thumbnailExtension) return undefined
  return { full: { bytes: full.bytes, extension: fullExtension }, thumbnail: { bytes: thumbnail.bytes, extension: thumbnailExtension } }
}
type BrowserClipDataUrl = NonNullable<ReturnType<typeof validateBrowserClipDataUrl>>

function startBrowserClipServer() {
  if (browserClipServerStarted) return
  const port = browserClipPort()
  if (port === null) return
  browserClipServerStarted = true
  const server: Server = openBrowserClipServer((request, response) => {
    const port = boundBrowserClipPort(server) ?? 0
    const origin = request.headers.origin
    const rejection = browserClipRequestRejection({ remoteAddress: request.socket.remoteAddress, host: request.headers.host, origin }, port)
    if (rejection === 'local-only') {
      sendClipJson(response, 403, { ok: false, reason: 'local-only', message: browserClipRejectionMessage('local-only') })
      return
    }
    if (rejection === 'bad-host') {
      sendClipJson(response, 403, { ok: false, reason: 'bad-host', message: browserClipRejectionMessage('bad-host') })
      return
    }
    if (rejection === 'extension-only') {
      sendClipJson(response, 403, { ok: false, reason: 'extension-only', message: browserClipRejectionMessage('extension-only') })
      return
    }
    if (request.method === 'OPTIONS') {
      sendClipJson(response, 204, {}, origin)
      return
    }
    void (async () => {
      try {
        // Only /api/status answers an unpaired clipper (so it can say it needs the code), and
        // then with no vault details.
        const paired = await browserClipPaired(request.headers[browserClipPairingHeader], browserClipPairingCode)
        if (!paired && request.url !== '/api/status') {
          sendClipJson(response, 401, { ok: false, reason: 'unpaired', message: browserClipUnpairedReason }, origin)
          return
        }
        if (request.url === '/api/status' && request.method === 'GET') {
          const settings = await readAppSettings()
          const vaultPath = currentVaultPathFromSettings(settings)
          const vaultDetails = Boolean(vaultPath) && paired
          const currentUserId = vaultDetails ? await deviceCurrentUserForVault(vaultPath, settings) : ''
          // The current user's label from the index (never a scan of person files, READ-1); the
          // popup's owner picker searches through /api/people.
          const currentUser = currentUserId
            ? await clipPersonById(clipPeopleReader, await vaultKeyForRoot(vaultPath), currentUserId).catch((error: unknown) => {
              logElectronError('clip.person_read_failed', error)
              return null
            })
            : null
          const theme = readSetting(settings, 'theme')
          sendClipJson(response, 200, { ok: true, paired, port, currentUserId, currentUser, theme, resolvedTheme: resolvedAppearanceTheme(theme), ...browserExtensionStatusFromSettings(settings) }, origin)
          return
        }
        if (request.url?.startsWith('/api/people?') && request.method === 'GET') {
          // The popup's owner picker: people only to the paired clipper, bounded (READ-1).
          const settings = await readAppSettings()
          const vaultPath = currentVaultPathFromSettings(settings)
          if (!vaultPath) {
            sendClipJson(response, 200, { ok: true, people: [] }, origin)
            return
          }
          const query = new URL(request.url, 'http://127.0.0.1').searchParams.get('q') ?? ''
          const people = await searchClipPeople(clipPeopleReader, await vaultKeyForRoot(vaultPath), query)
          sendClipJson(response, 200, { ok: true, people }, origin)
          return
        }
        if (request.url === '/api/extension/heartbeat' && request.method === 'POST') {
          const status = await handleBrowserExtensionHeartbeat(decodeJsonOrThrow(await readClipRequestBody(request), isRecord))
          sendClipJson(response, 200, { ok: true, ...status }, origin)
          return
        }
        if (request.url === '/api/clip' && request.method === 'POST') {
          const result = await handleBrowserClip(decodeJsonOrThrow(await readClipRequestBody(request), isRecord))
          sendClipJson(response, 200, { ok: true, ...result }, origin)
          return
        }
        sendClipJson(response, 404, { ok: false, reason: 'not-found', message: 'Not found.' }, origin)
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          sendClipJson(response, error.statusCode, { ok: false, reason: 'too-large', message: browserClipTooLargeReason }, origin)
          return
        }
        if (error instanceof ClipOwnerRefused) {
          sendClipJson(response, 400, { ok: false, reason: 'owner-refused', message: error.message }, origin)
          return
        }
        sendClipJson(response, 500, { ok: false, reason: 'failed', message: 'Poutine clip failed.' }, origin)
      }
    })()
  })
  server.on('close', () => {
    browserClipServerStarted = false
    if (browserClipServer === server) browserClipServer = null
  })
  browserClipServer = server
  listenBrowserClipServer(server, port, {
    onDeferred: () => {
      browserClipServerStarted = false
      browserClipServer = null
      poutineElectronLogger.info('browser_clip_server.deferred', { port })
    },
    onError: (error) => {
      browserClipServerStarted = false
      browserClipServer = null
      logElectronError('browser_clip_server.start_failed', error)
    },
  })
}

function browserClipServerPort() {
  return browserClipServer ? boundBrowserClipPort(browserClipServer) : null
}

function closeBrowserClipServer() {
  const server = browserClipServer
  browserClipServer = null
  browserClipServerStarted = false
  if (!server) return
  try {
    server.close()
  } catch {
    // best-effort: the server may already be closing as Electron exits.
  }
}

// --- In-app browser panels (docs/in-app-browser-design.md) -----------------
// One BrowserHost per window; WebContentsView-backed views keyed by panel id.
// History is device-local (app-support JSONL) — never written to the vault.

let browserHistoryStoreInstance: ReturnType<typeof createBrowserHistoryStore> | null = null

function browserHistory() {
  if (!browserHistoryStoreInstance) {
    browserHistoryStoreInstance = createBrowserHistoryStore(browserHistoryFilePath(app.getPath('userData')))
  }
  return browserHistoryStoreInstance
}

const browserHostsByWindowId = new Map<number, BrowserHost>()

let browserSessionPolicyInstalled = false

// Browser views share a dedicated partition with deny-by-default permissions,
// camera/mic prompts and dialog-free downloads (electron/browserSessionPolicy.ts).
function ensureBrowserSessionPolicy(win: BrowserWindow) {
  if (browserSessionPolicyInstalled) return
  browserSessionPolicyInstalled = true
  installBrowserSessionPolicy(session.fromPartition(browserSessionPartition), {
    promptForMedia: async ({ origin, mediaTypes }) => {
      const what = mediaTypes.length === 2 ? 'camera and microphone' : mediaTypes[0] === 'video' ? 'camera' : 'microphone'
      const parent = BrowserWindow.getFocusedWindow() ?? (win.isDestroyed() ? null : win)
      const options = { type: 'question' as const, buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1, message: `${origin} wants to use your ${what}.`, detail: 'This applies until Poutine quits.' }
      const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
      return result.response === 0
    },
    downloadsDir: () => app.getPath('downloads'),
    quarantine: (path) => quarantineDownload(path),
    onQuarantineFailed: (_path, error) => logElectronError('browser.download_quarantine_failed', error),
    onDownloadDone: ({ state, path, filename }) => {
      if (state === 'completed') showSystemNotification('download-complete', { title: 'Download complete', body: `${filename} was saved to Downloads.` }, () => externalOpener.showItemInFolder(path))
      else {
        if (!win.isDestroyed()) sendIpcEvent(win.webContents, 'app:notice', browserDownloadFailedNotice(filename))
        showSystemNotification('download-failed', { title: 'Download failed', body: filename })
      }
    },
  })
}

// SM1: the native text, link and image menu for the app window and each browser panel.
function installNativeContextMenu(win: BrowserWindow, contents: Electron.WebContents, surface: ContextMenuHost['surface']) {
  installContextMenu(contents, {
    actionsFor: (params) => contextMenuActions({
      surface,
      contents,
      platform: hostPlatform(),
      isPackaged: app.isPackaged,
      copyText: (text) => { void clipboard.writeText(text) },
      sendCommand: ({ id, ...extra }) => runRendererCommand(id, extra, win),
      searchUrl: (text) => webSearchUrl(text),
    }, params),
    show: (template) => {
      if (!win.isDestroyed()) Menu.buildFromTemplate(template).popup({ window: win })
    },
  })
}

function createBrowserViewAdapter(win: BrowserWindow, handlers: BrowserViewEventHandlers): BrowserViewAdapter {
  ensureBrowserSessionPolicy(win)
  const view = new WebContentsView({ webPreferences: browserViewWebPreferences() })
  const contents = view.webContents
  installBrowserWindowOpenPolicy(contents, handlers)
  installNativeContextMenu(win, contents, 'browser')
  contents.on('before-input-event', (event, input) => {
    if (handlers.onKeyInput(input)) event.preventDefault()
  })
  contents.on('will-navigate', (event, url) => {
    if (sanitizeBrowserNavigationUrl(url)) return
    event.preventDefault()
    handlers.onNavigationBlocked(url)
  })
  contents.on('did-navigate', (_event, url) => handlers.onNavigated(url, false))
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame) handlers.onNavigated(url, true)
  })
  contents.on('page-title-updated', (_event, title) => handlers.onTitleUpdated(title))
  contents.on('page-favicon-updated', (_event, favicons) => handlers.onFaviconUpdated(favicons[0] ?? ''))
  contents.on('did-start-loading', () => handlers.onLoadingChanged(true))
  contents.on('did-stop-loading', () => handlers.onLoadingChanged(false))
  win.contentView.addChildView(view)
  view.setVisible(false)
  let attached = true
  return {
    loadUrl: (url) => { void contents.loadURL(url).catch((error: unknown) => { logElectronError('browser.load_failed', error) }) },
    goBack: () => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack() },
    goForward: () => { if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward() },
    reload: () => contents.reload(),
    stop: () => contents.stop(),
    findInPage: (query, options) => { contents.findInPage(query, { forward: options.forward, findNext: options.next }) },
    stopFindInPage: () => contents.stopFindInPage('clearSelection'),
    setBounds: (rect) => view.setBounds(rect),
    setVisible: (visible) => view.setVisible(visible),
    destroy: () => {
      if (!attached) return
      attached = false
      if (!win.isDestroyed()) win.contentView.removeChildView(view)
      contents.close()
    },
    currentUrl: () => contents.getURL(),
    currentTitle: () => contents.getTitle(),
    isLoading: () => contents.isLoading(),
    canGoBack: () => contents.navigationHistory.canGoBack(),
    canGoForward: () => contents.navigationHistory.canGoForward(),
    // Isolated world + no user gesture (B2): the page's own globals (window.String,
    // location getters, …) cannot affect what the probe reports, and it gets no
    // user-activation grant to spend on a popup or fullscreen request.
    executeJavaScript: (script) => contents.executeJavaScriptInIsolatedWorld(browserClipProbeWorldId, [{ code: script }], false),
    captureScreenshots: async () => {
      try {
        const image = await contents.capturePage()
        if (image.isEmpty()) return null
        const size = image.getSize()
        const thumbnail = size.width > 480 ? image.resize({ width: 480 }) : image
        return {
          fullDataUrl: `data:image/jpeg;base64,${image.toJPEG(82).toString('base64')}`,
          thumbnailDataUrl: `data:image/jpeg;base64,${thumbnail.toJPEG(78).toString('base64')}`,
        }
      } catch {
        // best-effort: a page that cannot be captured answers null
        return null
      }
    },
  }
}

function browserHostForWindow(win: BrowserWindow): BrowserHost {
  const existing = browserHostsByWindowId.get(win.id)
  if (existing) return existing
  const windowId = win.id
  const host = createBrowserHost({
    createView: (_panelId, handlers) => createBrowserViewAdapter(win, handlers),
    history: browserHistory(),
    emitState: (state) => {
      if (!win.isDestroyed()) sendIpcEvent(win.webContents, 'browser:event', state)
    },
    // SM2: the app's key path is the renderer, so the key moves focus back to it first.
    forwardKey: (panelId, key) => {
      if (win.isDestroyed()) return
      win.webContents.focus()
      if (key.type === 'command') runRendererCommand(key.id, { browserPanelId: panelId }, win)
      else sendIpcEvent(win.webContents, 'browser:focus-address', panelId)
    },
  })
  browserHostsByWindowId.set(windowId, host)
  win.on('closed', () => {
    browserHostsByWindowId.delete(windowId)
    host.destroyAll()
  })
  return host
}

function browserHostFromEvent(event: IpcMainInvokeEvent): BrowserHost | null {
  const win = windowFromEvent(event)
  return win ? browserHostForWindow(win) : null
}


registerBrowserIpc(ipcMain, {
  hostFromEvent: browserHostFromEvent,
  allHosts: () => [...browserHostsByWindowId.values()],
  readSettings: readAppSettings,
  searchHistory: (query, limit) => browserHistory().search(query, limit),
  clearHistory: () => browserHistory().clear(),
  clearSessionData: () => clearBrowserSessionData(session),
  sessionIdForEvent: (event) => {
    const win = windowFromEvent(event)
    return win ? windowSessionIdForWindow(win) : ''
  },
  vaultPathForSession: vaultPathForWindowSession,
  clipToVault: (payload, options) => handleBrowserClip(payload, { ...options, origin: 'in-app-browser' }),
})
function windowStateFromSettings(settings: Record<string, unknown>, sessionId?: string): WindowBounds | null {
  if (!sessionId) return null
  return windowSessionFromSettings(settings, sessionId)?.bounds ?? null
}

function visibleWindowState(settings: Record<string, unknown>, sessionId?: string) {
  const saved = windowStateFromSettings(settings, sessionId)
  return saved ? restoredWindowFrame(saved, screen.getAllDisplays().map((display) => display.workArea)) : null
}

/** The frame a maximized or full-screen window leaves back to, with both states (SM11). */
function currentWindowState(win: BrowserWindow): WindowBounds {
  const isFullScreen = win.isFullScreen()
  const bounds = win.isMaximized() || isFullScreen ? win.getNormalBounds() : win.getBounds()
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized: win.isMaximized(),
    isFullScreen,
  }
}

function sendWindowFullScreenState(win: BrowserWindow) {
  if (win.isDestroyed()) return
  sendIpcEvent(win.webContents, 'app:window-fullscreen-changed', win.isFullScreen())
}

async function persistWindowState(win: BrowserWindow) {
  if (win.isDestroyed()) return
  const state = currentWindowState(win)
  await windowSessionStore.patchWindowBounds(windowSessionIdForWindow(win), state)
}

function persistWindowStateSync(win: BrowserWindow) {
  if (win.isDestroyed()) return
  const state = currentWindowState(win)
  windowSessionStore.patchWindowBoundsSync(windowSessionIdForWindow(win), state)
}

function persistAllWindowStatesSync() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) persistWindowStateSync(win)
  }
}

function rememberWindowState(win: BrowserWindow) {
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const scheduleSave = () => {
    if (win.isDestroyed()) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      void persistWindowState(win)
    }, 300)
  }
  win.on('resize', scheduleSave)
  win.on('move', scheduleSave)
  win.on('maximize', () => {
    scheduleSave()
  })
  win.on('unmaximize', () => {
    scheduleSave()
  })
  win.on('enter-full-screen', () => {
    scheduleSave()
    sendWindowFullScreenState(win)
  })
  win.on('leave-full-screen', () => {
    scheduleSave()
    sendWindowFullScreenState(win)
  })
  win.on('close', () => {
    if (saveTimer) clearTimeout(saveTimer)
    persistWindowStateSync(win)
  })
}

/** Power breadcrumbs (tab layout, browser panel URLs …), redacted like every persisted log (SEC-7). */
async function appendPowerEventLog(event: Record<string, unknown>) {
  await appendRedactedLogEntries(join(app.getPath('userData'), 'power-events.log'), [event], sizeRotatedLogRetention)
}

function assetPath(relativePath: string) {
  const packaged = join(app.getAppPath(), relativePath)
  const candidates = [packaged, join(appDir, '../../', relativePath), join(process.cwd(), relativePath)]
  return candidates.find((candidate) => existsSync(candidate)) ?? packaged
}

function resolvedAppearanceTheme(preference: unknown) {
  if (preference === 'dark') return 'dark'
  if (preference === 'light') return 'light'
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
}

function poutineIcon() {
  const iconFile = nativeTheme.shouldUseDarkColors ? 'assets/poutine-fry-icon-dark.svg' : 'assets/poutine-fry-icon.png'
  const icon = nativeImage.createFromPath(assetPath(iconFile))
  if (!icon.isEmpty()) return icon
  const fallback = nativeImage.createFromPath(assetPath('assets/poutine-fry-icon.png'))
  return fallback.isEmpty() ? undefined : fallback
}

nativeTheme.on('updated', () => {
  repaintWindowBackgrounds(nativeTheme, BrowserWindow.getAllWindows())
})

function disableImplicitNetworkServices() {
  app.commandLine.appendSwitch('disable-background-networking')
  app.commandLine.appendSwitch('disable-component-update')
  app.commandLine.appendSwitch('disable-domain-reliability')
  app.commandLine.appendSwitch('disable-breakpad')
  app.commandLine.appendSwitch('disable-features', [
    'AutofillServerCommunication',
    'CertificateTransparencyComponentUpdater',
    'OptimizationHints',
    'SafeBrowsingEnhancedProtectionMessageInInterstitials',
    'SafeBrowsingSurveys',
    'SubresourceFilter',
  ].join(','))
}

function currentDialogParent() {
  return BrowserWindow.getFocusedWindow() ?? primaryWindow()
}

async function readCurrentGitBranch() {
  // A packaged app is not a git checkout (its app path is the app.asar file): no branch, and
  // nothing is spawned (IN1).
  if (!isDev) return ''
  const result = await runGit(process.cwd(), ['branch', '--show-current'], { timeoutMs: 5_000 })
  return result.code === 0 ? result.stdout.trim() : ''
}

function compactLocalTimestamp(date = nowDate()) {
  const year = `${date.getFullYear() % 100}`.padStart(2, '0')
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  const hour = `${date.getHours()}`.padStart(2, '0')
  const minute = `${date.getMinutes()}`.padStart(2, '0')
  const second = `${date.getSeconds()}`.padStart(2, '0')
  return `${year}${month}${day}-${hour}${minute}${second}`
}

async function restartOllamaApp(): Promise<{ ok: true } | { ok: false; reason: 'unsupported-platform' }> {
  if (!ollamaAppRestartSupported(hostPlatform())) return { ok: false, reason: 'unsupported-platform' }
  const restartOnWindows = ollamaRestartFor(hostPlatform())
  if (restartOnWindows) {
    await restartOnWindows()
    return { ok: true }
  }
  await runCommand('osascript', ['-e', 'quit app "Ollama"'], { allowFailure: true })
  const opened = await runCommand('open', ['-a', 'Ollama'])
  if (opened.code === 0) return { ok: true }
  const restartedService = await runCommand('brew', ['services', 'restart', 'ollama'])
  if (restartedService.code !== 0) {
    throw new Error(restartedService.stderr.trim() || restartedService.stdout.trim() || opened.stderr.trim() || opened.stdout.trim() || 'Unable to restart Ollama.')
  }
  return { ok: true }
}

function browserExtensionInstallerInstructions(
  browser: BrowserExtensionBrowser,
  title: string,
  message: string,
  extensionPath: string,
  openLabel: string,
  steps: string[],
): BrowserExtensionInstallerResult {
  return {
    ok: true,
    browser,
    title,
    message,
    extensionPath,
    openLabel,
    steps,
  }
}

function openChromeExtensionInstallFlow(): BrowserExtensionInstallerResult {
  const extensionRoot = browserExtensionRoot()
  if (!existsSync(join(extensionRoot, 'manifest.json'))) {
    return { ok: false, reason: 'chrome-manifest-missing', extensionPath: extensionRoot }
  }
  const loadUnpackedStep = chromeLoadUnpackedStep(hostPlatform())
  return browserExtensionInstallerInstructions(
    'chrome',
    'Install Chrome Extension',
    'Chrome needs you to load the exact Poutine Clipper folder that contains manifest.json.',
    extensionRoot,
    'Open Chrome',
    [
      'Copy the extension folder path below. It must end with poutine-clipper and contain manifest.json.',
      'In Chrome, turn on Developer mode.',
      loadUnpackedStep,
    ],
  )
}

function safariUnsignedExtensionSteps() {
  return [
    'Open Safari > Settings > Advanced.',
    'Turn on Show features for web developers.',
    'In the menu bar, open Develop.',
    'Enable Allow Unsigned Extensions.',
    'Quit and reopen Safari, then check Settings > Extensions again.',
  ]
}

async function openSafariExtensionInstallFlow(): Promise<BrowserExtensionInstallerResult> {
  if (!safariExtensionInstallSupported(hostPlatform())) return { ok: false, reason: 'safari-unsupported' }
  const extensionRoot = browserExtensionRoot()
  if (!existsSync(join(extensionRoot, 'manifest.json'))) {
    return { ok: false, reason: 'safari-manifest-missing', extensionPath: extensionRoot }
  }
  const projectLocation = safariExtensionProjectLocation()
  // Full Xcode by DEVELOPER_DIR, so no `sudo xcode-select --switch` is needed (electron/xcodeDeveloperDir.ts).
  const xcodeEnv = xcodeDeveloperEnv()
  const converter = await runCommand('xcrun', ['--find', 'safari-web-extension-converter'], { allowFailure: true, env: xcodeEnv })
  if (converter.code !== 0) {
    return browserExtensionInstallerInstructions(
      'safari',
      'Install Safari Extension',
      "Safari needs full Xcode before Poutine can create and build the Safari extension project.",
      projectLocation,
      'Open Project Path',
      [
        'Install full Xcode from the App Store if it is not installed. Without admin rights, drag Xcode into the Applications folder in your home folder.',
        'Then click Install Safari Extension again: Poutine uses that Xcode for this step, so the Command Line Tools need not be switched.',
        'After the project exists, open the Poutine Clipper project in Xcode, choose the Poutine Clipper scheme, then build and run it. If macOS asks, allow the local developer app.',
        ...safariUnsignedExtensionSteps(),
        'Open Safari Settings > Extensions, enable Poutine Clipper, and allow it on the websites you want to clip.',
      ],
    )
  }
  await mkdir(projectLocation, { recursive: true })
  const converted = await runCommand('xcrun', [
    'safari-web-extension-converter',
    extensionRoot,
    '--project-location',
    projectLocation,
    '--app-name',
    'Poutine Clipper',
    '--bundle-identifier',
    'com.poutine.clipper',
    '--macos-only',
    '--force',
    '--no-prompt',
    '--no-open',
  ], { env: xcodeEnv })
  if (converted.code !== 0) {
    return browserExtensionInstallerInstructions(
      'safari',
      'Install Safari Extension',
      'Poutine tried to create the Safari extension project, but the Safari converter did not finish.',
      projectLocation,
      'Open Project Path',
      [
        'Install full Xcode from the App Store if it is not installed.',
        'Open the Safari project path with the button below. If it is not usable yet, click Install Safari Extension again.',
        'When conversion succeeds, open the Poutine Clipper project in Xcode, choose the Poutine Clipper scheme, then build and run it. If conversion still fails, copy the converter error from the Poutine app logs.',
        ...safariUnsignedExtensionSteps(),
        'Open Safari Settings > Extensions, enable Poutine Clipper, and allow it on the websites you want to clip.',
      ],
    )
  }
  await repairSafariExtensionBundleIdentifiers(projectLocation)
  return browserExtensionInstallerInstructions(
    'safari',
    'Install Safari Extension',
    'The Safari extension project is ready.',
    projectLocation,
    'Open Project Path',
    [
      'Install full Xcode from the App Store if it is not installed.',
      'Open the generated Safari project path with the button below.',
      'In Xcode, open the Poutine Clipper project, choose the Poutine Clipper scheme, build it, and run the app once. Keep the built app installed.',
      ...safariUnsignedExtensionSteps(),
      'Open Safari Settings > Extensions, enable Poutine Clipper, then allow it on the websites you want to clip.',
    ],
  )
}

function openBrowserExtensionInstallFlow(browser: BrowserExtensionBrowser) {
  return browser === 'safari'
    ? openSafariExtensionInstallFlow()
    : openChromeExtensionInstallFlow()
}

async function openBrowserExtensionTarget(browser: BrowserExtensionBrowser): Promise<{ ok: true }> {
  if (browser === 'safari') {
    const projectLocation = safariExtensionProjectLocation()
    if (existsSync(projectLocation)) {
      const opened = await runCommand('open', ['-R', projectLocation], { allowFailure: true })
      if (opened.code === 0) return { ok: true }
      const openedFolder = await runCommand('open', [projectLocation], { allowFailure: true })
      if (openedFolder.code === 0) return { ok: true }
    }
    const openedSafari = await runCommand('open', ['-a', 'Safari'], { allowFailure: true })
    if (openedSafari.code === 0) return { ok: true }
    throw new Error(openedSafari.stderr.trim() || openedSafari.stdout.trim() || 'Unable to open Safari.')
  }
  if (chromeExtensionsOpensThroughMacApp(hostPlatform())) {
    const openedChrome = await runCommand('open', ['-a', 'Google Chrome', 'chrome://extensions/'], { allowFailure: true })
    if (openedChrome.code === 0) return { ok: true }
    const openedChromium = await runCommand('open', ['-a', 'Chromium', 'chrome://extensions/'], { allowFailure: true })
    if (openedChromium.code === 0) return { ok: true }
    throw new Error(openedChrome.stderr.trim() || openedChrome.stdout.trim() || openedChromium.stderr.trim() || openedChromium.stdout.trim() || 'Unable to open Chrome extensions.')
  }
  await externalOpener.openExternal('chrome://extensions/')
  return { ok: true }
}

// The synced trunk branch. Must match the Swift GitRefPolicy.mainBranch
// (swift/PoutineSyncCore/.../BluetoothSyncProtocol.swift) so both platforms sync the same ref.
const workspaceGitMainBranch = 'main'

/** Creates or repairs the vault's git repo (`init`, main branch, .gitignore) under the repo write lock (SYNC-3). */
function ensureWorkspaceGitRepo(root: string) {
  return withRecoveredRepoWriteLock(root, () => ensureWorkspaceGitRepoLocked(root))
}

/** `ensureWorkspaceGitRepo` for a caller that already holds the repo write lock. */
async function ensureWorkspaceGitRepoLocked(root: string) {
  // Never re-created here: a vault folder that is gone stays gone (SE2). Only vaultCreate.ts makes one.
  if (vaultFolderMissing(root)) throw vaultFolderMissingError(root)
  // A `.git` a killed first init left half made is initialized again: its presence used to skip
  // the init, and every commit in the vault then failed "not a git repository" for good.
  if (!existsSync(join(root, '.git')) || await recoverInterruptedGitInit(root)) {
    const init = await runGit(root, ['init', `--initial-branch=${workspaceGitMainBranch}`])
    if (init.code !== 0) await runGit(root, ['init'])
  }
  await ensureWorkspaceGitMainBranch(root)
  await ensureWorkspaceGitIgnore(root)
}

async function ensureWorkspaceGitMainBranch(root: string) {
  const current = await runGit(root, ['branch', '--show-current'])
  const currentBranch = current.stdout.trim()
  if (current.code === 0 && currentBranch === workspaceGitMainBranch) return
  const mainRef = await runGit(root, ['show-ref', '--verify', '--quiet', `refs/heads/${workspaceGitMainBranch}`])
  if (mainRef.code === 0) {
    const checkout = await runGit(root, ['checkout', workspaceGitMainBranch])
    if (checkout.code !== 0) poutineElectronLogger.warn('git_repo.checkout_main_failed', { stderr: checkout.stderr.trim() })
    return
  }
  if (current.code === 0 && currentBranch.length > 0) {
    const rename = await runGit(root, ['branch', '-m', workspaceGitMainBranch])
    if (rename.code !== 0) poutineElectronLogger.warn('git_repo.rename_main_failed', { stderr: rename.stderr.trim() })
    return
  }
  await runGit(root, ['checkout', '-B', workspaceGitMainBranch])
}

async function ensureWorkspaceGitIgnore(root: string) {
  const gitignorePath = join(root, '.gitignore')
  // Rewrite to the CANONICAL content verbatim when it differs (not append-missing): both
  // platforms must converge to a byte-identical .gitignore, or it conflicts on every sync.
  // Disk write ONLY here — staging + committing happens in commitWorkspaceGitIgnoreLocked,
  // which runs under the repo write lock so the `git add` can't lose a race with the LAN
  // helper's libgit2 holding `.git/index.lock` (that race left the canonical .gitignore
  // rewritten on disk but never committed, so it kept re-diverging on every sync).
  // readFile/writeFile follow a symlink: replace the link itself before any read.
  if (await replaceSymlinkWithFile(gitignorePath, workspaceGitIgnoreContent)) return
  let current = ''
  try {
    const stats = await lstat(gitignorePath)
    if (stats.isSymbolicLink()) {
      if (await replaceSymlinkWithFile(gitignorePath, workspaceGitIgnoreContent)) return
    } else if (stats.isFile()) current = await readFile(gitignorePath, 'utf8')
  } catch (error) {
    // A missing file is empty and rewritten below. Any other read is unknown, so the file is not overwritten (READ-2).
    if (!isMissingFileError(error)) {
      logElectronError('gitignore.read_failed', error)
      throw error
    }
  }
  if (current !== workspaceGitIgnoreContent) {
    try {
      await writeRegularFileNoFollow(gitignorePath, workspaceGitIgnoreContent)
    } catch (error) {
      // A symlink that appeared after the stat is not followed.
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code === 'ELOOP' && await replaceSymlinkWithFile(gitignorePath, workspaceGitIgnoreContent)) return
      throw error
    }
  }
}

// Stage + commit the (already canonicalized) .gitignore. MUST be called while holding the
// repo write lock — e.g. from commitWorkspaceSnapshot — so the `git add`/`commit` can't
// overlap the LAN helper's libgit2 writes on `.git/index.lock`.
async function commitWorkspaceGitIgnoreLocked(root: string) {
  if (!existsSync(join(root, '.git'))) return
  const add = await runGit(root, ['add', '--', '.gitignore'])
  if (add.code !== 0) {
    poutineElectronLogger.warn('gitignore.stage_failed', { stderr: add.stderr.trim() })
    return
  }
  const diff = await runGit(root, ['diff', '--cached', '--quiet', '--', '.gitignore'])
  if (diff.code === 0) return
  const identity = workspaceGitCommitIdentityFromSettings(readAppSettingsSync())
  const commit = await runGit(root, ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`, 'commit', '-m', 'Initialize vault gitignore', '--', '.gitignore'])
  if (commit.code !== 0) poutineElectronLogger.warn('gitignore.commit_failed', { stderr: commit.stderr.trim() })
}

// LAN helper commands of one repo run one at a time. They are not jobs of the vault write
// queue: the helper is another process, and its git work and main's commits exclude each
// other through the repo write lock (SYNC-3), so file writes keep flowing during a sync.
const lanHelperCommandQueues = serialByKey()

function serializeLanHelperCommand<T>(repoPath: string, run: () => Promise<T>): Promise<T> {
  return lanHelperCommandQueues.run(repoPath, run)
}

// withRepoWriteLock: the cross-process `.git` write lock shared with the LAN sync helper
// (electron/repoWriteLock.ts).

function isGitRevision(value: string) {
  return /^[a-f0-9]{7,40}$/i.test(value)
}


async function gitDirtyWorkspacePaths(root: string): Promise<{ ok: true; dirtyPaths: string[] } | { ok: false; reason: 'no-repository' | 'status-failed' }> {
  if (!existsSync(join(root, '.git'))) return { ok: false, reason: 'no-repository' }
  const status = await runGit(root, ['status', '--porcelain', '-z', '--untracked-files=all'])
  if (status.code !== 0) return { ok: false, reason: 'status-failed' }
  const dirtyPaths = dirtyCommittablePathsFromStatusZ(status.stdout)
  return { ok: true as const, dirtyPaths }
}

/** Paths a pending sync merge holds, or a deferral when that list cannot be read (READ-2). */
async function pendingMergeHoldOrDefer(root: string): Promise<{ held: Set<string> } | { defer: true }> {
  try {
    return { held: await pendingMergePaths(runGit, root) }
  } catch (error) {
    poutineElectronLogger.warn('git_autocommit.pending_merge_unknown', { reason: unknownErrorMessage(error, 'unknown') })
    return { defer: true }
  }
}

function slashVaultPath(path: string) {
  return slashPath(path)
}

async function readGitObjectVersion(root: string, path: string, revision: string): Promise<Awaited<ReturnType<typeof readObjectGitVersion>>> {
  const relativePath = gitHistoryRelativePath(root, path)
  if (!relativePath) return { ok: false, reason: 'outside-vault' }
  if (!isGitRevision(revision)) return { ok: false, reason: 'invalid-revision' }
  if (!existsSync(join(root, '.git'))) return { ok: false, reason: 'no-repository' }
  return readObjectGitVersion({ text: runGit, bytes: runGitBytes }, root, relativePath, revision)
}

function workspaceGitFlushFailure(reason: string): WorkspaceGitFlushResult {
  return { ok: false, reason }
}

/** The files the HEAD commit changed (vault-relative) with their blob ids, for the invariant monitors. */
function headCommitFilesOf(root: string) {
  return headCommitFiles(runGit, root)
}

async function commitWorkspaceFiles(root: string, paths: string[]): Promise<WorkspaceGitFlushResult> {
  // Under the cross-process .git lock (shared with the LAN helper), after clearing the git
  // locks a killed writer left, so this CLI commit can't race a sync (SYNC-3, SYNC-4).
  if (paths.length === 0) return { ok: true, committed: false }
  return withRecoveredRepoWriteLock(root, async (): Promise<WorkspaceGitFlushResult> => {
    // A path-limited commit is refused while MERGE_HEAD exists. Leave the paths pending
    // for the sync resolution commit (STORE-9, SYNC-1).
    const mergeHead = await runGit(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
    if (mergeHead.code === 0) return { ok: true, committed: false, deferred: true }
    const heldOrDefer = await pendingMergeHoldOrDefer(root)
    if ('defer' in heldOrDefer) return { ok: true, committed: false, deferred: true }
    const held = heldOrDefer.held
    const requestedRelativePaths = paths.map((path) => committableRelativePath(root, path)).filter(Boolean).map(slashVaultPath)
    const keepPending = [...new Set(requestedRelativePaths.filter((path) => held.has(path)))]
    const kept = keepPending.length > 0 ? { keepPending } : {}
    const shouldSweepChats = !isChatKeptLocal(root) && requestedRelativePaths.some((path) => path.startsWith('chat/'))
    let dirtyChatPaths: string[] = []
    if (shouldSweepChats && existsSync(join(root, '.git'))) {
      const status = await runGit(root, ['status', '--porcelain', '-z', '--untracked-files=all', '--', 'chat'])
      if (status.code === 0) dirtyChatPaths = chatJsonDirtyPathsFromStatusZ(status.stdout)
    }
    const relativePaths = [...new Set([...requestedRelativePaths, ...dirtyChatPaths])].filter((path) => !held.has(path))
    if (relativePaths.length === 0) return { ok: true, committed: false, ...kept }
    await ensureWorkspaceGitRepoLocked(root)
    const identity = workspaceGitCommitIdentityFromSettings(readAppSettingsSync())
    const staged = await stageAndCommitPaths(runGit, root, { paths: relativePaths, stage: ['add'], commitArgs: ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`, 'commit', '-m', poutineGitCommitMessage(commitOsName(hostPlatform()), identity)] })
    if (!staged.ok) {
      return workspaceGitFlushFailure(staged.stderr || (staged.step === 'stage' ? 'Unable to stage workspace files for git autocommit.' : 'Unable to commit workspace files.'))
    }
    if (!staged.committed) return { ok: true, committed: false, ...kept }
    await mainInvariants.afterCommit(root, () => headCommitFilesOf(root))
    return { ok: true, committed: true, ...kept }
  })
}

async function commitWorkspaceSnapshot(root: string): Promise<WorkspaceGitFlushResult> {
  // Hold the cross-process .git lock so this CLI commit can't overlap the LAN
  // helper's libgit2 writes (active or passive sync).
  // A ref or index lock a killed commit left behind would fail every commit below: the
  // recovered lock clears it first.
  return withRecoveredRepoWriteLock(root, async (): Promise<WorkspaceGitFlushResult> => {
    await ensureWorkspaceGitRepoLocked(root)
    // A merge git itself has in progress must not be finished by a snapshot, and a
    // path-limited commit is refused while MERGE_HEAD exists. Leave it for the sync
    // resolution commit, which records the peer as a parent.
    const mergeHead = await runGit(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
    if (mergeHead.code === 0) return { ok: true, committed: false, deferred: true }
    // Canonicalize + commit .gitignore under the lock (ensureWorkspaceGitRepo only rewrote
    // the file on disk). This is the one place that race-safely commits it.
    await commitWorkspaceGitIgnoreLocked(root)
    const status = await runGit(root, ['status', '--porcelain', '-z', '--untracked-files=all'])
    if (status.code !== 0) {
      poutineElectronLogger.warn('git_autocommit.status_failed', { stderr: status.stderr.trim() })
      return workspaceGitFlushFailure(status.stderr.trim() || 'Unable to read git status.')
    }
    // Files a running agent holds become its own run commit, not a snapshot; files a
    // pending (conflicted) LAN merge wrote belong to that merge's resolution commit.
    const heldOrDefer = await pendingMergeHoldOrDefer(root)
    if ('defer' in heldOrDefer) return { ok: true, committed: false, deferred: true }
    const mergeHeld = heldOrDefer.held
    // A cloud vault's missing files are left out until the user confirms them (SD2).
    const cloudHeld = await cloudVaultDeletions.hold(root, worktreeDeletedPathsFromStatusZ(status.stdout))
    const relativePaths = dirtyCommittablePathsFromStatusZ(status.stdout).filter((path) => !sandboxAgentHost.holdsPath(root, path) && !cloudHeld.has(path))
    const plan = snapshotCommitPlan({ mergeInProgress: existsSync(join(root, pendingCheckoutRelativePath)), held: mergeHeld, snapshotPaths: relativePaths })
    const keepPending = [...mergeHeld]
    if (plan.action === 'defer') return { ok: true, committed: false, deferred: true }
    if (plan.action !== 'commit') return { ok: true, committed: false, keepPending }
    if (plan.unstage.length > 0) {
      const unstage = gitPathspecCall(plan.unstage)
      const reset = await runGit(root, ['reset', '-q', 'HEAD', ...unstage.args], unstage.options)
      if (reset.code !== 0) {
        poutineElectronLogger.warn('git_autocommit.unstage_merge_failed', { stderr: reset.stderr.trim() })
        return workspaceGitFlushFailure(reset.stderr.trim() || 'Unable to leave the pending sync merge out of the snapshot.')
      }
    }
    const identity = workspaceGitCommitIdentityFromSettings(readAppSettingsSync())
    const staged = await stageAndCommitPaths(runGit, root, { paths: plan.paths, stage: ['add', '--all'], commitArgs: ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`, 'commit', '-m', poutineGitCommitMessage(commitOsName(hostPlatform()), identity)] })
    if (!staged.ok) {
      poutineElectronLogger.warn(staged.step === 'stage' ? 'git_autocommit.stage_failed' : 'git_autocommit.commit_failed', { stderr: staged.stderr })
      return workspaceGitFlushFailure(staged.stderr || (staged.step === 'stage' ? 'Unable to stage the vault snapshot.' : 'Unable to commit the vault snapshot.'))
    }
    if (!staged.committed) return { ok: true, committed: false, keepPending }
    await mainInvariants.afterCommit(root, () => headCommitFilesOf(root))
    return { ok: true, committed: true, keepPending }
  })
}

// Periodically commit local vault changes (window-focus, a 5-min timer): a `snapshot` job of
// the vault's write queue, so it runs between writes, never during one (STORE-9). Sync is
// LAN-only and resolves conflicts in the Swift engine; this only snapshots local edits the
// queue's auto commits did not already take (edits made while no window watched the vault).
// Throttled per `minIntervalMs`.
function scheduleWorkspaceSnapshotCommit(root: string, minIntervalMs = 60_000) {
  if (!existsSync(join(root, '.git'))) return
  const now = nowMs()
  if (now - (lastSnapshotAt.get(root) ?? 0) < minIntervalMs) return
  lastSnapshotAt.set(root, now)
  void vaultWriteQueueFor(root).snapshot().catch((error: unknown) => {
    poutineElectronLogger.exception('git_autocommit.snapshot_failed', error)
  })
}

/**
 * Drains the vault's write queue: every job submitted so far runs, then the pending paths
 * are committed (R6). The close, quit, restart, unwatch and explicit renderer flushes.
 */
async function flushWorkspaceGitCommit(root: string): Promise<WorkspaceGitFlushResult> {
  const queue = vaultWriteQueues.existing(root)
  if (!queue) return { ok: true }
  try {
    const result = await queue.drain()
    return { ok: true, committed: result.committed }
  } catch (error) {
    return workspaceGitFlushFailure(unknownErrorMessage(error, 'Unable to commit workspace files.'))
  }
}

async function drainAllWorkspaceGitCommits(): Promise<{ ok: boolean; reason?: string }> {
  const results = await Promise.all(vaultWriteQueues.roots().map((root) => flushWorkspaceGitCommit(root)))
  const failed = results.find((result) => result.ok === false)
  return failed ? { ok: false, reason: 'flush-failed' } : { ok: true }
}

async function flushAllWorkspaceGitCommits() {
  return drainAllWorkspaceGitCommits()
}

const workspaceGitLifecycleFlushTimeoutMs = 2_500

async function flushAllWorkspaceGitCommitsBounded(reason: string, timeoutMs = workspaceGitLifecycleFlushTimeoutMs) {
  const startedAt = nowMs()
  const roots = vaultWriteQueues.roots().length
  poutineElectronLogger.info('workspace_git.lifecycle_flush_start', { reasonCode: reason, timeoutMs, roots })
  // Abandon the wait at the time limit. The flush keeps running; quitting does not abort it.
  const finished = (async () => {
    try {
      await drainAllWorkspaceGitCommits()
      return 'flushed' as const
    } catch (error: unknown) {
      logElectronError('workspace_git.lifecycle_flush_failed', error, { reason, roots })
      return 'failed' as const
    }
  })()
  let outcome: 'flushed' | 'failed' | 'timed-out' = 'timed-out'
  await new Promise<void>((resolve) => {
    const followed = followAbort(withTimeout(undefined, timeoutMs), () => {
      poutineElectronLogger.warn('workspace_git.lifecycle_flush_timeout', { reasonCode: reason, timeoutMs })
      resolve()
    })
    void (async () => {
      const result = await finished
      followed.stop()
      outcome = result
      resolve()
    })()
  })
  poutineElectronLogger.info('workspace_git.lifecycle_flush_complete', {
    reason,
    outcome,
    elapsedMs: nowMs() - startedAt,
    roots,
  })
}

const rendererFlushTimeoutMs = 10_000

function flushRendererUnsavedData(win: BrowserWindow, reason: string, timeoutMs = rendererFlushTimeoutMs): Promise<RendererFlushResult> {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return Promise.resolve({ ok: true })
  const requestId = `main_flush_${randomUUID()}`
  const startedAt = nowMs()
  let timedOut = false
  poutineElectronLogger.info('renderer.flush_unsaved_start', { reasonCode: reason, timeoutMs, windowId: win.id })
  return new Promise<RendererFlushResult>((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true
      poutineElectronLogger.warn('renderer.flush_unsaved_timeout', { reasonCode: reason, timeoutMs, windowId: win.id })
      done(false)
    }, timeoutMs)
    function done(saved: boolean) {
      clearTimeout(timer)
      ipcMain.removeListener('app:flush-unsaved-data-complete', onComplete)
      const ok = saved && !timedOut
      poutineElectronLogger.info('renderer.flush_unsaved_complete', {
        reason,
        outcome: ok ? 'flushed' : timedOut ? 'timed-out' : 'failed',
        elapsedMs: nowMs() - startedAt,
        windowId: win.id,
      })
      resolve({ ok, timedOut })
    }
    function onComplete(_event: IpcMainEvent, completedRequestId: string, saved?: boolean) {
      if (completedRequestId === requestId) done(saved === true)
    }
    ipcMain.on('app:flush-unsaved-data-complete', onComplete)
    sendIpcEvent(win.webContents, 'app:flush-unsaved-data', requestId, reason)
  })
}

async function flushAllRendererUnsavedData(reason: string) {
  const windows = BrowserWindow.getAllWindows()
  poutineElectronLogger.info('renderer.flush_all_unsaved_start', { reasonCode: reason, windows: windows.length })
  const results = await Promise.all(windows.map((win) => flushRendererUnsavedData(win, reason)))
  poutineElectronLogger.info('renderer.flush_all_unsaved_complete', { reasonCode: reason, windows: windows.length })
  // `refused`: a window answered that it could not save. A window that only ran past the deadline is not a loss we can see:
  // its queued vault writes still land (the shutdown waits for them), so the quit does not ask about it.
  return { ok: results.every((result) => result.ok), refused: results.some(rendererFlushRefused) }
}

async function releaseVaultWatchSubscriber(webContentsId: number) {
  windowVaultAccess.unmountSubscriber(webContentsId)
  // Still synced in the background (last window closed): this instance keeps the vault.
  await releaseStoppedVaultRoots(vaultMounts.unmountSubscriber(webContentsId), {
    flush: flushWorkspaceGitCommit,
    isBackgroundOnly: (root) => lanSyncRepos.isBackgroundOnly(root),
    releaseLock: releaseVaultInstanceLock,
  })
}

async function showOpenDialogWithParent(options: OpenDialogOptions) {
  const parent = currentDialogParent()
  return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
}

/** A native yes/no question over the window of `contents` (no window: an app-modal one). Cancel is the default. */
async function askNativeQuestion(contents: Electron.WebContents | undefined, question: NativeQuestion): Promise<boolean> {
  const parent = contents && !contents.isDestroyed() ? BrowserWindow.fromWebContents(contents) : null
  const options: MessageBoxOptions = { type: 'question', message: question.message, detail: question.detail, buttons: [question.confirmLabel, question.cancelLabel ?? 'Cancel'], defaultId: 1, cancelId: 1, noLink: true }
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
  return result.response === 0
}

async function showMessageBoxWithParent(options: MessageBoxOptions) {
  const parent = currentDialogParent()
  return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
}

/** The cloud provider whose folder holds `folder` (SD2), counting the home folders iCloud Drive syncs. */
async function cloudVaultProviderOf(folder: string) {
  const home = app.getPath('home')
  return cloudVaultProvider(folder, home, await icloudSyncedHomeFolders(home, realpathOfNearestExisting))
}

/** A vault in a cloud provider's folder is warned about once when it is chosen (SD2); false: the user chose Cancel. */
async function confirmCloudVaultFolder(folder: string | null | undefined) {
  const provider = folder ? await cloudVaultProviderOf(folder) : null
  if (!provider) return true
  return (await showMessageBoxWithParent(cloudVaultWarning(provider))).response === 0
}

// Missing files of a vault in a cloud folder are never committed as deleted without the user (SD2).
const keptCloudDeletionsPath = () => join(app.getPath('userData'), 'cloud-vault-kept-deletions.json')
const cloudVaultDeletions = createCloudVaultDeletionGuard({
  provider: cloudVaultProviderOf,
  keptDeletions: createKeptCloudDeletionsFile({
    read: () => (existsSync(keptCloudDeletionsPath()) ? readFileSync(keptCloudDeletionsPath(), 'utf8') : null),
    write: (text) => writeFileAtomicSync(keptCloudDeletionsPath(), text),
  }),
  exists: (root, relativePath) => existsSync(join(root, relativePath)),
  ask: async (question) => {
    const { response } = await showMessageBoxWithParent(question)
    return response === 2 ? undefined : response === 1
  },
  onConfirmed: (root) => {
    void vaultWriteQueueFor(root).snapshot().catch((error: unknown) => {
      poutineElectronLogger.exception('git_autocommit.snapshot_failed', error)
    })
  },
})

async function showSaveDialogWithParent(options: SaveDialogOptions) {
  const parent = currentDialogParent()
  return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options)
}

const gitRepoBackupStore = createElectronGitRepoBackupStore({
  assertTrustedVaultRoot,
  ensureWorkspaceGitRepoLocked,
  withRepoWriteLock: withRecoveredRepoWriteLock,
  flushAllWorkspaceGitCommits,
  flushAllRendererUnsavedData,
  readAppSettings,
  currentVaultPathFromSettings,
  runCommand,
  runGit,
  compactLocalTimestamp,
  broadcastToWindows,
  hasPendingLanSyncCommands: () => lanSyncPendingCommands.size > 0,
  beginVaultRestore: (root) => { vaultRestoresInProgress.add(restoreKey(root)) },
  endVaultRestore: (root) => { vaultRestoresInProgress.delete(restoreKey(root)) },
  runExclusiveRestore: (root, run) => vaultWriteQueueFor(root).exclusive('restore', run),
  documentsPath: () => app.getPath('documents'),
  showItemInFolder: (path) => externalOpener.showItemInFolder(path),
  appVersion: () => app.getVersion(),
})

disableImplicitNetworkServices()
// Before ready: the renderer's own origin, app://poutine (electron/appProtocol.ts).
protocol.registerSchemesAsPrivileged([appSchemePrivilege])
const remoteDebugPort = devOnlyEnv('POUTINE_REMOTE_DEBUG_PORT')
if (remoteDebugPort) app.commandLine.appendSwitch('remote-debugging-port', remoteDebugPort)
const runtimeProfile = parseRuntimeProfile(process.env, process.argv, app.isPackaged)
const runtimePaths = runtimeProfilePaths(runtimeProfile, app.getPath('appData'))
// Only temporary profiles use a distinct app name (and so Keychain item).
app.setName(keychainAppName({ isTemporaryProfile: runtimePaths.isTemporary }))
for (const keychainSwitch of keychainCommandLineSwitches({ isTemporaryProfile: runtimePaths.isTemporary })) app.commandLine.appendSwitch(keychainSwitch)
hardenCreatedWebContents(app)
app.setAppUserModelId('com.poutine.desktop')
app.setPath('userData', runtimePaths.userData)
// IN5: one running app per profile. The lock lives in userData, so it is taken right after
// userData is set (a temporary profile has its own) and before anything else is set or written
// (settings, the launch vault, the index). A second launch hands its arguments to the running
// app ('second-instance' below) and exits here, before it writes anything.
if (!app.requestSingleInstanceLock()) process.exit(0)
// IN6: the helper children a crashed run left behind are killed now, before this run starts its own.
for (const orphan of processSupervisor.start(runtimePaths.userData)) poutineElectronLogger.warn('supervised_child.reaped', { ...orphan })
if (runtimePaths.documents) {
  mkdirSync(runtimePaths.documents, { recursive: true })
  app.setPath('documents', runtimePaths.documents)
}
if (runtimePaths.logs) setElectronLogDirectory(runtimePaths.logs)
if (runtimeProfile.vaultPath) {
  // The launch arguments name this vault, so it is created like a new vault (SE2).
  createVaultFolderSync(runtimeProfile.vaultPath)
  writeAppSettingsSync(settingsWithStartupVault(readAppSettingsSync(), runtimeProfile.vaultPath))
  // The runtime profile's vault comes from main's own launch arguments, not the renderer.
  grantVaultRoot(runtimeProfile.vaultPath)
}
registerPoutineProtocol(hostPlatform(), app, { isTemporary: runtimePaths.isTemporary })

// `webContentsId`: a command for one window only (a notification click): it waits for that
// page, and goes nowhere if the window closes first.
const pendingAppCommands: Array<{ command: PoutineAppCommand; strategy: 'default' | 'activation-stack'; webContentsId?: number }> = []
const appCommandReadyWebContents = new Set<number>()

/** `windowOnly`: deliver in `preferredWindow` or not at all (never in another window). */
function sendAppCommand(command: PoutineAppCommand, preferredWindow?: BrowserWindow | null, strategy: 'default' | 'activation-stack' = 'default', options: { windowOnly?: boolean } = {}) {
  const pinned = options.windowOnly ? usableWindow(preferredWindow) : null
  if (options.windowOnly && !pinned) return
  const win = pinned ?? targetWindow(preferredWindow, strategy)
  if (!win || win.isDestroyed()) {
    pendingAppCommands.push({ command, strategy })
    if (app.isReady()) void openSavedWindowSession()
    return
  }
  if (win.webContents.isLoading() || !appCommandReadyWebContents.has(win.webContents.id)) {
    pendingAppCommands.push({ command, strategy, ...(pinned ? { webContentsId: pinned.webContents.id } : {}) })
    return
  }
  deliverAppCommand(win, command)
}

function deliverAppCommand(win: BrowserWindow, command: PoutineAppCommand) {
  if (win.isDestroyed()) return
  presentWindow(win)
  sendIpcEvent(win.webContents, 'app:command', command)
  // The share stays claimed by this page until it acknowledges it (saved or discarded).
  if (command.shareId) macShareInbox.delivered(command.shareId, win.webContents.id)
}

function flushPendingAppCommands(win: BrowserWindow) {
  if (pendingAppCommands.length === 0) return
  const commands = pendingAppCommands.splice(0, pendingAppCommands.length)
  for (const item of commands) {
    if (item.webContentsId !== undefined) {
      // A command for one window: delivered when that page is ready, dropped once it is gone.
      const pinned = windowForWebContentsId(item.webContentsId)
      if (!pinned) continue
      if (pinned === win && appCommandReadyWebContents.has(item.webContentsId)) deliverAppCommand(pinned, item.command)
      else pendingAppCommands.push(item)
      continue
    }
    const target = targetWindow(win, item.strategy)
    if (target && appCommandReadyWebContents.has(target.webContents.id)) deliverAppCommand(target, item.command)
    else pendingAppCommands.push(item)
  }
}

// The Share extension's handoff folder: shares stay on disk until a page acknowledges them
// (saved or discarded), and one consumer sends each once (electron/macShareQueue.ts, STORE-4).
const macShareInbox = createMacShareInbox({
  read: () => readMacShareQueue(macShareIncomingDirectoryForRun()),
  remove: (shareId) => acknowledgeMacShare(shareId, macShareIncomingDirectoryForRun()),
  send: (command) => sendAppCommand(command, null, 'activation-stack'),
  log: (event, error) => poutineElectronLogger.exception(event, error),
})

/** The built extension's team-prefixed app group, read once (undefined: not read yet). */
let macShareAppGroup: string | null | undefined

/**
 * The share folder, or null when the extension names no app group (built with no team). A temporary
 * (test) profile never reads the real app group: it uses the folder its launcher names, or one inside
 * its own profile.
 */
function macShareIncomingDirectoryForRun(): string | null {
  if (runtimePaths.isTemporary) return devOnlyEnv('POUTINE_MAC_SHARE_INCOMING_DIR') || join(runtimePaths.userData, 'mac-share-incoming')
  if (macShareAppGroup === undefined) macShareAppGroup = readMacShareAppGroup(macShareExtensionPath())
  return macShareAppGroup ? macShareIncomingDirectory(macShareAppGroup) : null
}

function macShareConsumptionEnabled() {
  return macShareConsumptionEnabledFor({ platform: hostPlatform(), isTemporary: runtimePaths.isTemporary })
}

/** Whether this run has read the share folder after a share wake (macOS has asked, if it asks). */
let macShareFolderAskedThisRun = false

async function consumeQueuedMacShares(reason: MacShareConsumeReason) {
  if (!macShareConsumptionEnabled()) return
  // An unentitled (dev) build never reads the app group on a plain launch: macOS would hold the
  // read behind an "access data from other apps" prompt nobody asked for (macShareReadAllowed).
  if (!macShareReadAllowed({ reason, groupEntitled: app.isPackaged, temporaryProfile: runtimePaths.isTemporary, askedThisRun: macShareFolderAskedThisRun })) return
  if (reason === 'open-url') macShareFolderAskedThisRun = true
  poutineElectronLogger.info('mac_share.queue_consume', { reasonCode: reason })
  await macShareInbox.consume()
}

/** A page went away (closed, reloading, crashed) holding unacknowledged shares: send them again. */
function releaseMacSharesOf(webContentsId: number) {
  // Quitting: the files stay on disk and the next launch sends them.
  if (macShareInbox.release(webContentsId) > 0 && !appIsQuitting) void consumeQueuedMacShares('page-released')
}

/**
 * A `poutine://` link from macOS or a second launch: the Share extension's wake link reads the
 * share folder; any other link goes to a page as open.link, in the window that opened the vault
 * the link names when there is one (electron/poutineUrlRoute.ts).
 */
function openPoutineUrl(url: string) {
  const route = poutineUrlRoute(url)
  if (!route) return false
  if (route.type === 'share-wake') {
    void consumeQueuedMacShares('open-url')
    return true
  }
  const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
  void (async () => {
    const target = await windowShowingLinkVault(windows, route.vaultId, (win, vaultId) => senderOpenedVaultId(win.webContents.id, vaultId))
      // best-effort: a window lookup that fails delivers the command with no target window
      .catch(() => null)
    sendAppCommand(route.command, target, 'activation-stack')
  })()
  return true
}

async function sendDockDrop(paths: string[]) {
  try {
    for (const command of await dockDropCommands(paths)) sendAppCommand(command, null, 'activation-stack')
  } catch (error) {
    logElectronError('dock.drop_failed', error)
  }
}

const fileIntake = fileIntakeFor(hostPlatform())
fileIntake?.installOpenFile({
  onOpenFile: (listener) => { app.on('open-file', listener) },
  deliver: (paths) => { void sendDockDrop(paths) },
})
fileIntake?.firstProcess(process.argv, (paths) => { void sendDockDrop(paths) })
if (dockOpenEventsSupported(hostPlatform())) {
  app.on('open-url', (event, url) => {
    if (openPoutineUrl(url)) event.preventDefault()
  })
}

// IN5: a second launch of this profile exits at its lock; its arguments arrive here. The running
// app comes forward (or opens a window) and takes a `poutine://` link the launch carried.
app.on('second-instance', (_event, argv) => {
  const link = poutineUrlFromArgv(argv)
  if (link) openPoutineUrl(link)
  fileIntake?.secondLaunch(argv, (paths) => { void sendDockDrop(paths) })
  const win = primaryWindow()
  if (win) presentWindow(win)
  else if (app.isReady()) void openSavedWindowSession()
})

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** A time limit for a script that waits on the "allow Automation" prompt (CH6). */
const osascriptTimeoutMs = 10_000

async function runOsascript(args: string[], input?: string) {
  const result = await runCommand('/usr/bin/osascript', args, { timeoutMs: osascriptTimeoutMs, ...(input === undefined ? {} : { input: Buffer.from(input) }) })
  if (result.code === 0) return result.stdout.trim()
  throw new Error(result.stderr.trim() || `osascript exited with code ${result.code}.`)
}

async function runAppleScript(script: string) {
  await runOsascript(['-e', script])
}

/** One JavaScript-for-Automation script (`osascript -l JavaScript`), stdin piped in (macOS only). */
function runJxa(script: string, args: readonly string[], stdin?: string) {
  return runOsascript(['-l', 'JavaScript', '-e', script, ...args], stdin ?? '')
}

const clipboardReaders = electronClipboardReaders(clipboard, (bytes) => {
  const image = nativeImage.createFromBuffer(bytes)
  return image.isEmpty() ? undefined : image.toDataURL()
})

/**
 * Quick Entry with the clipboard's text or image; a clipboard that cannot be read (or an image
 * the intake owner refuses, such as one over the size cap) opens it empty and says why.
 */
function runQuickEntryFromClipboard(preferredWindow?: BrowserWindow | null) {
  void (async () => {
    let extra
    try {
      extra = await quickEntryCommandFromClipboardReaders(clipboardReaders)
    } catch (error: unknown) {
      logElectronError('quick-entry.clipboard-read-failed', error)
      runRendererCommand('quickEntry.open', {}, preferredWindow)
      reportMainFailure('quick-entry-failed', error, preferredWindow)
      return
    }
    runRendererCommand('quickEntry.open', extra, preferredWindow)
  })()
}

/**
 * Send to Inbox (PORT-1, APP-3). The Mac captures the frontmost app's selection
 * (electron/macSelectionCapture.ts): Accessibility selected text, or else a Cmd-C with the
 * pasteboard restored. A concealed or transient clipboard (SM7) is left alone. Windows reads
 * the clipboard at this moment and does not read another app's selection. Linux is refused.
 */
const accessibilityTrustCheck = createAccessibilityTrustCheck((prompt) => systemPreferences.isTrustedAccessibilityClient(prompt))

async function captureSelectionToInbox() {
  return sendToInboxFor({
    platform: hostPlatform(),
    captureSelection: () => captureMacSelection({
      pasteboard: createJxaPasteboard(runJxa),
      accessibilityTrusted: accessibilityTrustCheck,
      accessibilitySelectedText: () => runJxa(jxaAccessibilitySelectedTextScript, []),
      sendCopy: () => runAppleScript('tell application "System Events" to keystroke "c" using {command down}'),
      delay: async (ms) => { await delay(ms) },
      ...clipboardReaders,
    }),
    clipboard: clipboardReaders,
    openQuickEntry: (command) => sendAppCommand(command, null, 'activation-stack'),
  })
}

/** A shortcut-started action failed: an in-app notice to the window that takes it, else the OS notification. */
function reportMainFailure(code: 'quick-entry-failed' | 'send-to-inbox-failed', error: unknown, preferredWindow?: BrowserWindow | null) {
  const win = targetWindow(preferredWindow, 'activation-stack')
  deliverMainFailure(code, error, {
    window: win && !win.isDestroyed() ? { send: (notice) => sendIpcEvent(win.webContents, 'app:notice', notice) } : null,
    postOs: (kind, text) => { showSystemNotification(kind, text) },
  })
}

function captureSelectionToInboxReportingErrors() {
  void captureSelectionToInbox().catch((error: unknown) => {
    logElectronError('send-to-inbox.failed', error)
    reportMainFailure('send-to-inbox-failed', error)
  })
}

let globalShortcutStatus: GlobalShortcutStatus[] = []

function registerGlobalShortcuts() {
  globalShortcutStatus = registerPoutineGlobalShortcuts({
    platform: hostPlatform(),
    commands: poutineCommandDefinitions,
    register: (accelerator, callback) => globalShortcut.register(accelerator, callback),
    quickEntry: () => runQuickEntryFromClipboard(),
    // Pressed in another app, that app stays frontmost. The owner decides what is read.
    sendToInbox: captureSelectionToInboxReportingErrors,
    log: (event, details) => poutineElectronLogger.warn(event, details),
  })
}

function runRendererCommand(id: PoutineAppCommandId, extra: Omit<PoutineAppCommand, 'id'> = {}, preferredWindow?: BrowserWindow | null) {
  if (id === 'file.newWindow') {
    void createWindow()
    return
  }
  if (id === 'file.restart') {
    void restartPoutineApp().catch(showRestartPoutineError)
    return
  }
  sendAppCommand(
    { id, ...extra },
    id === 'quickEntry.open' ? null : preferredWindow,
    id === 'quickEntry.open' ? 'activation-stack' : 'default',
  )
}

function showRestartPoutineError(error: unknown) {
  logElectronError('app.restart_failed', error)
  showRestartFailureBox(errorMessageOr(error, 'Unable to restart Poutine.'), (title, content) => { dialog.showErrorBox(title, content) })
}

async function restartPoutineApp() {
  await flushAllRendererUnsavedData('restart')
  for (const win of BrowserWindow.getAllWindows()) persistWindowStateSync(win)
  await flushAllWorkspaceGitCommitsBounded('restart')
  if (restartManagedDevApp()) {
    poutineElectronLogger.info('app.restart_managed_dev')
  } else {
    const args = process.argv.slice(1)
    poutineElectronLogger.info('app.restart_relaunch', { execPath: process.execPath, args })
    app.relaunch({ execPath: process.execPath, args })
  }
  app.quit()
  return { ok: true as const }
}

function toggleTargetWindowAlwaysOnTop() {
  const win = targetWindow()
  if (!win || win.isDestroyed()) return
  win.setAlwaysOnTop(!win.isAlwaysOnTop(), 'floating')
  syncKeepOnTopMenuItem()
}

function editUndoCommandMenuItem(id: 'edit.undo' | 'edit.redo', extra: Partial<MenuItemConstructorOptions>): MenuItemConstructorOptions {
  const which = id === 'edit.undo' ? 'undo' : 'redo'
  const command = poutineCommandDefinitions.find((item) => item.id === id)
  return {
    id,
    label: editUndoMenuItemLabel(which),
    accelerator: command?.accelerator === undefined ? undefined : chordForPlatform(command.accelerator, hostPlatform()),
    ...extra,
    registerAccelerator: false,
    click: (_item, browserWindow) => {
      const win = menuBrowserWindow(browserWindow)
      const focused = webContents.getFocusedWebContents() ?? win?.webContents ?? null
      void runEditUndoFromMenu({
        which,
        focused,
        send: () => runRendererCommand(id, {}, win),
      })
    },
  }
}

function commandMenuItem(id: PoutineAppCommandId, extra: Partial<MenuItemConstructorOptions> = {}): MenuItemConstructorOptions {
  if (id === 'edit.undo' || id === 'edit.redo') return editUndoCommandMenuItem(id, extra)
  const command = poutineCommandDefinitions.find((item) => item.id === id)
  return {
    label: commandMenuLabel(id, hostPlatform()),
    accelerator: command?.accelerator === undefined ? undefined : chordForPlatform(command.accelerator, hostPlatform()),
    ...extra,
    // Show the shortcut. Do not register it: the renderer keydown handler is
    // the only key path, so one press runs the command once. A registered
    // menu accelerator plus that handler can both run.
    registerAccelerator: false,
    click: (_item, browserWindow) => {
      if (id === 'quickEntry.open') runQuickEntryFromClipboard(menuBrowserWindow(browserWindow))
      else runRendererCommand(id, {}, menuBrowserWindow(browserWindow))
    },
  }
}

/** The settings the menu bar shows, kept from the settings store's change hook (SM18); read once, at the first install. */
let applicationMenuRecentVaults: string[] | null = null

/** A settings change the menu bar shows rebuilds it; nothing else does (SM18). */
function refreshApplicationMenuSettings(keys: string[], after: Record<string, unknown>) {
  if (!applicationMenuSettingsChanged(keys)) return
  applicationMenuRecentVaults = recentVaultsFromSettings(after)
  if (app.isReady()) installApplicationMenu()
}

/** A focus or an always-on-top toggle only sets the Keep Window on Top item (SM18). */
function syncKeepOnTopMenuItem() {
  const item = Menu.getApplicationMenu()?.getMenuItemById(keepOnTopMenuItemId)
  if (!item) return
  const focusedWindow = targetWindow()
  item.checked = focusedWindow?.isAlwaysOnTop() ?? false
  item.enabled = Boolean(focusedWindow)
}

function installApplicationMenu() {
  applicationMenuRecentVaults ??= recentVaultsFromSettings(readAppSettingsSync())
  const focusedWindow = targetWindow()
  const recentVaults = recentVaultMenu(applicationMenuRecentVaults, {
    open: (path, browserWindow) => runRendererCommand('file.openVaultPath', { path }, menuBrowserWindow(browserWindow)),
    clear: () => void updateAppSettings(() => ({ recentVaults: [] })),
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate({
    platform: hostPlatform(),
    isPackaged: app.isPackaged,
    command: (id) => commandMenuItem(id),
    sendToInbox: {
      label: 'Poutine: Send to Inbox',
      accelerator: poutineCommandDefinitions.find((command) => command.id === 'inbox.captureSelection')?.accelerator,
      registerAccelerator: false,
      click: captureSelectionToInboxReportingErrors,
    },
    vaultItems: [commandMenuItem('file.chooseVault'), recentVaults, commandMenuItem('file.revealVault'), commandMenuItem('file.backupVault')],
    keepOnTop: { checked: focusedWindow?.isAlwaysOnTop() ?? false, enabled: Boolean(focusedWindow), toggle: toggleTargetWindowAlwaysOnTop },
    closeWindow: () => {
      const win = targetWindow()
      if (win && !win.isDestroyed()) win.close()
    },
  })))
  app.dock?.setMenu(Menu.buildFromTemplate(dockMenuTemplate({ newWindow: () => runRendererCommand('file.newWindow'), recentVaults })))
}

async function createWindow(options: { sessionId?: string } = {}) {
  const icon = poutineIcon()
  const sessionId = options.sessionId ?? `window_${randomUUID().replace(/-/g, '').slice(0, 10)}`
  const liveWindow = liveWindows.get(sessionId)
  if (liveWindow && !liveWindow.isDestroyed()) {
    presentWindow(liveWindow)
    return liveWindow
  }
  const savedWindowState = visibleWindowState(await readAppSettings(), sessionId)
  // QUIT-INPUT: a quit never turns back, and its renderer flush has already gone to every window, so a
  // window opened now (New Window, Dock, a second launch, a link) would take edits nothing saves.
  if (appIsQuitting) {
    poutineElectronLogger.info('app.window_open_refused', { reasonCode: 'quitting' })
    return null
  }
  const initialBounds = savedWindowState ?? defaultBoundsForNewWindow()
  // Automated/dev runs (POUTINE_WINDOW_DISPLAY) create the window on that display.
  const placedBounds = automationInitialBounds(initialBounds) ?? { x: savedWindowState?.x, y: savedWindowState?.y, width: initialBounds.width, height: initialBounds.height }

  // Tests/dev:temp (POUTINE_WINDOW_INACTIVE) show the window without taking keyboard focus.
  const windowActivation = windowActivationPolicy()
  const win = new BrowserWindow({
    show: windowActivation.showOnCreate,
    x: placedBounds.x,
    y: placedBounds.y,
    width: placedBounds.width,
    height: placedBounds.height,
    minWidth: windowMinimumSize.width,
    minHeight: windowMinimumSize.height,
    title: 'Poutine',
    backgroundColor: windowBackgroundColor(nativeTheme.shouldUseDarkColors),
    icon,
    ...windowChromeOptions(hostPlatform()),
    webPreferences: appWindowWebPreferences(join(appDir, '../preload/preload.cjs'), { isPackaged: app.isPackaged }),
  })
  installNavigationGuard(win.webContents, appNavigationOrigin(), { openExternal: (url) => externalOpener.openExternal(url) })
  installNativeContextMenu(win, win.webContents, 'app')
  attachWindowCrashHandlers(win, {
    log: (event, details) => poutineElectronLogger.error(event, details),
    report: (error) => reportMainProcessError(error, win),
    entryUrl: () => devServerUrl ?? appEntryUrl,
  })
  if (!windowActivation.showOnCreate) win.showInactive()
  allowUnloadWhileQuitting(win.webContents, () => appIsQuitting)
  const webContentsId = win.webContents.id
  windowSessionIds.set(win.id, sessionId)
  liveWindows.set(sessionId, win)
  logPerfEvent('perf.startup_ready', { durationMs: Math.round(process.uptime() * 1000) })
  applySavedWindowState(win, savedWindowState)
  void windowSessionStore.markWindowOpen(sessionId)
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = win
  rememberWindowState(win)
  win.on('focus', () => {
    rememberFocusedWindow(win)
    syncKeepOnTopMenuItem()
    for (const root of vaultMounts.roots()) scheduleWorkspaceSnapshotCommit(root)
  })
  win.on('close', (event) => {
    if (appIsQuitting || windowsFlushingBeforeClose.has(win.id)) return
    poutineElectronLogger.info('app.window_close_requested', { windowId: win.id })
    event.preventDefault()
    windowsFlushingBeforeClose.add(win.id)
    // LR4: the last window on macOS is hidden, not closed, so its routines keep running.
    const action = windowCloseAction({ platform: hostPlatform(), quitting: appIsQuitting, lastOpenWindow: isLastOpenWindow(win, BrowserWindow.getAllWindows()) })
    void (async () => {
      // Stays true when the flush itself throws: the window closes as before.
      let closing = true
      try {
        const flushed = await flushRendererUnsavedData(win, 'window-close')
        // An edit that cannot be saved is asked about, never dropped (A5): Keep open leaves the window as it is.
        closing = await windowMayCloseAfterFlush(flushed, () => askQuitWithUnsavedChanges(win.webContents))
        if (closing) await flushAllWorkspaceGitCommitsBounded('window-close')
      } finally {
        poutineElectronLogger.info('app.window_close_flush_complete', { windowId: win.id, action, closing })
        windowsFlushingBeforeClose.delete(win.id)
        if (!closing) { /* Keep open: the window and its edits stay. */ }
        else if (action === 'hide' && !appIsQuitting && !win.isDestroyed()) win.hide()
        else if (!win.isDestroyed()) win.destroy()
      }
    })()
  })
  win.on('closed', () => {
    appCommandReadyWebContents.delete(webContentsId)
    releaseMacSharesOf(webContentsId)
    windowsFlushingBeforeClose.delete(win.id)
    forgetFocusedWindow(win)
    windowSessionIds.delete(win.id)
    liveWindows.delete(sessionId)
    void releaseVaultWatchSubscriber(webContentsId)
    // The last window closing keeps its vaults syncing in the background (the app keeps
    // running with no window on macOS); electron/lanSyncRepoSet.ts.
    reconcileLanSyncHelperRepos(lanSyncRepos.unmountWindow(webContentsId, { lastWindow: isLastOpenWindow(win, BrowserWindow.getAllWindows()) }))
    routineLeaseOwner.releaseWindow(webContentsId)
    if (!appIsQuitting) void windowSessionStore.markWindowClosed(sessionId)
    if (mainWindow === win) mainWindow = null
    primaryWindow()
    installApplicationMenu()
  })
  win.webContents.on('did-start-loading', () => {
    appCommandReadyWebContents.delete(webContentsId)
    releaseMacSharesOf(webContentsId)
  })

  if (devServerUrl) {
    loadDevRendererWithRetry(win, devServerUrl)
    if (devOnlyEnv('POUTINE_OPEN_DEVTOOLS') === '1') {
      win.webContents.openDevTools({ mode: 'detach' })
    }
  } else {
    void win.loadURL(appEntryUrl)
  }
  win.webContents.on('did-finish-load', () => flushPendingAppCommands(win))
}

function loadDevRendererWithRetry(win: BrowserWindow, url: string, attempt = 1) {
  void win.loadURL(url).catch((error: unknown) => {
    if (win.isDestroyed()) return
    const message = errorMessage(error)
    poutineElectronLogger.exception('renderer.load_failed', error, { url, attempt, message })
    if (!mayRetry(devRendererLoadRetry, attempt - 1)) return
    setTimeout(() => {
      if (!win.isDestroyed()) loadDevRendererWithRetry(win, url, attempt + 1)
    }, backoffDelayMs(devRendererLoadRetry, attempt - 1))
  })
}

function devRestartWorkspaceRoot() {
  if (!isDev) return null
  const candidates = [
    process.env.CODEX_WORKSPACE,
    process.cwd(),
    app.getAppPath(),
  ].filter((candidate): candidate is string => Boolean(candidate))
  return candidates.find((candidate) => existsSync(join(candidate, 'scripts/dev-server-manager.mjs')) && existsSync(join(candidate, 'package.json'))) ?? null
}

function canUseManagedDevRestart() {
  return Boolean(devRestartWorkspaceRoot())
}

function commandLineFirstToken(command: unknown) {
  if (typeof command !== 'string') return null
  const trimmed = command.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1)
    return end > 1 ? trimmed.slice(1, end) : null
  }
  return trimmed.split(/\s+/u)[0] ?? null
}

function managedDevRegistryNodeExecutable(workspace: string) {
  try {
    const registry = parseJsonRecord(readFileSync(join(workspace, '.codex', 'run', 'app.json'), 'utf8'))
    return commandLineFirstToken(registry?.command)
  } catch {
    // best-effort: a dev registry that cannot be read leaves the restart on the default node
    return null
  }
}

function nodeExecutableForManagedDevRestart(workspace: string) {
  const candidates = [
    managedDevRegistryNodeExecutable(workspace),
    process.env.npm_node_execpath,
    process.env.NODE_BINARY,
    process.env.NODE,
    'node',
  ].filter((candidate): candidate is string => Boolean(candidate))
  return candidates.find((candidate) => commandStarts(candidate, ['--version'], { env: withTelemetryOff(process.env) })) ?? null
}

function restartManagedDevApp() {
  const workspace = devRestartWorkspaceRoot()
  if (!workspace) return false
  const nodeExecutable = nodeExecutableForManagedDevRestart(workspace)
  if (!nodeExecutable) return false
  const child = spawnDetached(nodeExecutable, ['scripts/dev-server-manager.mjs', 'restart'], {
    cwd: workspace,
    detached: true,
    stdio: 'ignore',
    env: withTelemetryOff({
      ...process.env,
      CODEX_MANAGED: '1',
      CODEX_WORKSPACE: workspace,
      POUTINE_RESTART_REQUESTED: '1',
    }),
  })
  child.once('error', (error) => {
    poutineElectronLogger.exception('app.managed_dev_restart_failed', error)
  })
  return true
}

type BrowserViewSnapshot = {
  visible: boolean
  bounds: { x: number; y: number; width: number; height: number }
  url: string
  screenshot: string
}

/** Child WebContentsViews on every window. `dir` receives one PNG per view. */
async function browserViewSnapshots(dir: string): Promise<BrowserViewSnapshot[]> {
  const views: BrowserViewSnapshot[] = []
  let index = 0
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    for (const child of win.contentView.children) {
      const bounds = child.getBounds()
      const contents = child instanceof WebContentsView && !child.webContents.isDestroyed() ? child.webContents : null
      let screenshot = ''
      if (dir && contents) {
        try {
          const image = await contents.capturePage()
          screenshot = join(dir, `view-${index}.png`)
          await writeFileAtomic(screenshot, image.toPNG(), { mode: 0o644, createParents: false })
        } catch {
          screenshot = ''
        }
      }
      views.push({
        visible: child.getVisible(),
        bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
        url: contents?.getURL() ?? '',
        screenshot,
      })
      index += 1
    }
    if (dir) {
      try {
        const image = await win.capturePage()
        await writeFileAtomic(join(dir, `window-${win.id}.png`), image.toPNG(), { mode: 0o644, createParents: false })
      } catch {
        // best-effort: the view row above is the record the spec asserts. This PNG is evidence.
      }
    }
  }
  return views
}

function testControlScreenshotDir(value: unknown): string {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('..') ? value : ''
}

/** The e2e harness's control channel (temporary profiles only, electron/testControl.ts). */
function installTestControl(socketPath: string) {
  const changes: unknown[] = []
  const liveWrites = new Map<string, {
    sender: Electron.WebContents
    name: string
    input: Record<string, unknown>
    result: Promise<string | null>
  }>()
  indexServiceHost.onChanged((event) => changes.push(event))
  startTestControlServer(socketPath, {
    'index-service.idle': () => indexServiceHost.idle(),
    // The next native open dialog (a folder chooser) answers this path (electron/nativeDialogGuard.ts).
    'native-dialog.answer-open': (args) => {
      if (typeof args.path !== 'string') throw new Error('native-dialog.answer-open needs a path.')
      answerNextOpenDialog(args.path)
    },
    // The next native message box (a confirm) answers the button with this label.
    'native-dialog.answer-message-box': (args) => answerNextMessageBox(typeof args.button === 'string' ? args.button : ''),
    // The next async message box is recorded but not resolved until the release (a spec acts in between).
    'native-dialog.hold-message-box': () => holdNextMessageBox(),
    'native-dialog.release-message-box': () => releaseHeldMessageBoxes(),
    'index-service.stats': () => indexServiceHost.stats(),
    'index-service.changes': () => changes,
    'index-service.checkpoint': () => indexServiceHost.checkpoint(),
    // A snapshot of every mounted vault, as window focus and the 5-minute timer submit (here
    // unthrottled), then every index message it caused handled.
    // The harness's quit on Windows, which has no signal that asks a program to quit: the same
    // app.quit() a user's Quit runs. Answered before the quit starts.
    'app.quit': () => {
      setImmediate(() => app.quit())
      return true
    },
    'vault.snapshot': async () => {
      const committed: boolean[] = []
      for (const root of vaultMounts.roots()) committed.push((await vaultWriteQueueFor(root).snapshot()).committed)
      await indexServiceHost.idle()
      return committed
    },
    // A line exactly as the LAN helper writes it on stdout, through main's own parser.
    'lan-helper.line': (args) => parseLanSyncHelperLine(JSON.stringify(args.event ?? {})),
    'windows.count': () => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()).length,
    'windows.closeAll': () => {
      for (const win of BrowserWindow.getAllWindows()) win.close()
    },
    // As the dock icon does with no window open (`activate`).
    'windows.open': async () => {
      await openSavedWindowSession()
      return BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()).length
    },
    // The e2e app is an accessory, so menu accelerators (Command-K) do not fire.
    'renderer.command': (args) => {
      const id = typeof args.id === 'string' ? args.id : ''
      if (!poutineCommandDefinitions.some((item) => item.id === id)) throw new Error(`Unknown command ${id}.`)
      runRendererCommand(id as PoutineAppCommandId)
      return { sent: id }
    },
    'window.resize': (args) => {
      const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed())
      if (!win) throw new Error('No window.')
      const width = typeof args.width === 'number' && args.width >= 800 ? Math.round(args.width) : 1440
      const height = typeof args.height === 'number' && args.height >= 600 ? Math.round(args.height) : 900
      win.setSize(width, height)
      const [nextWidth, nextHeight] = win.getSize()
      return { width: nextWidth, height: nextHeight }
    },
    // SM8: the menu bar as built (labels, roles, shortcuts), two levels deep.
    'menu.snapshot': () => {
      type Row = { label: string; role: string; accelerator: string; items?: Row[] }
      const rows = (menu: Electron.Menu | null | undefined, depth: number): Row[] => (menu?.items ?? []).map((item) => ({
        label: item.label,
        role: item.role ?? '',
        accelerator: item.accelerator ?? '',
        ...(item.submenu && depth < 2 ? { items: rows(item.submenu, depth + 1) } : {}),
      }))
      return rows(Menu.getApplicationMenu(), 0)
    },
    // SM2: a key typed into the first browser panel's page, as the user would type it.
    'browser.key': (args) => {
      const contents = BrowserWindow.getAllWindows().flatMap((win) => win.contentView.children)
        .find((child): child is WebContentsView => child instanceof WebContentsView && !child.webContents.isDestroyed())?.webContents
      if (!contents) throw new Error('No browser view.')
      const keyCode = typeof args.keyCode === 'string' ? args.keyCode : ''
      const modifiers = Array.isArray(args.modifiers) ? args.modifiers.filter((value): value is 'meta' | 'control' | 'shift' | 'alt' => typeof value === 'string') : []
      contents.focus()
      contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
      contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    },
    // Native WebContentsView visibility. The renderer screenshot does not include this layer.
    'browser.views': async (args) => {
      const dir = testControlScreenshotDir(args.dir)
      if (dir) mkdirSync(dir, { recursive: true })
      return browserViewSnapshots(dir)
    },
    // One chat-tool write through the same approval IPC a coding agent uses.
    'chat-write.begin': (args) => {
      const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed())
      if (!win) throw new Error('No window.')
      const name = typeof args.name === 'string' ? args.name : ''
      const input = args.input && typeof args.input === 'object' && !Array.isArray(args.input) ? args.input as Record<string, unknown> : null
      if (!name || !input) throw new Error('A tool name and input are required.')
      const asked = codingAgentRuns.askApproval(win.webContents, name, input)
      // Cancel rejects the grant and the control socket does not await it (AI11). A cancel is
      // handled here, and so is a refusal the caller expects; any other rejection still surfaces, and
      // chat-write.finish still awaits it.
      const result = asked.result
      void result.catch((error: unknown) => {
        if (args.expectRefusal === true) return
        if (error instanceof Error && error.message === 'The tool was cancelled.') return
        throw error
      })
      liveWrites.set(asked.requestId, { sender: win.webContents, name, input, result })
      return { requestId: asked.requestId }
    },
    // Cancel of the run behind a pending chat write: the exit event the renderer gets when a run is stopped (AI11).
    'chat-write.cancel': (args) => {
      const requestId = typeof args.requestId === 'string' ? args.requestId : ''
      const pending = liveWrites.get(requestId)
      if (!pending) throw new Error('No write is waiting.')
      sendIpcEvent(pending.sender, 'coding-agent:event', { requestId, kind: 'exit', code: null })
      return { cancelled: true }
    },
    'chat-write.finish': async (args) => {
      const requestId = typeof args.requestId === 'string' ? args.requestId : ''
      const pending = liveWrites.get(requestId)
      if (!pending) throw new Error('No write is waiting.')
      liveWrites.delete(requestId)
      const approvalId = await pending.result
      if (!approvalId) return { approvalId: '', output: null }
      const root = vaultMounts.roots().find((candidate) => vaultMounts.subscriberIds(candidate).includes(pending.sender.id))
      if (!root) throw new Error('No vault is mounted in this window.')
      const output = await codingAgentRuns.askTool(pending.sender, requestId, root, pending.name, pending.input, approvalId)
      return { approvalId, output }
    },
  })
}

// showInactive cannot resign an activation macOS already gave a newly launched app, so an
// inactive launch (e2e, dev:temp) is an accessory app and never becomes frontmost (electron/windowPlacement.ts).
if (activationPolicySupported(hostPlatform())) app.setActivationPolicy(windowActivationPolicy().activationPolicy)

// KEYCHAIN-LAZY: a Mac that has not set up LAN sync asks the helper for no Keychain item.
const lanSyncSetUp = createLanSyncSetUp({
  readSetUp: () => readSetting(readAppSettingsSync(), 'lanTransportPrimed'),
  onSetUp: () => { if (deviceIdentityId) void keepLastingDeviceId(deviceIdentityPorts, deviceIdentityId) },
})

const deviceIdentityPorts: DeviceIdentityPorts = {
  readIdentity: () => readAppSettingsSync().bluetoothDeviceIdentity as { deviceId?: unknown; deviceName?: unknown } | undefined,
  writeDeviceId: (deviceId) => writeAppSettingsSync({ bluetoothDeviceIdentity: { ...(readAppSettingsSync().bluetoothDeviceIdentity as object | undefined), deviceId } }),
  ...helperLastingIdPorts({
    helperPath: lanSyncHelperPath,
    env: () => lanSyncHelperEnv({ env: process.env, isTemporaryProfile: runtimePaths.isTemporary, userData: runtimePaths.userData }),
  }),
  newId: randomUUID,
  syncSetUp: () => lanSyncSetUp.isSetUp(),
  reportCopyProblem: (action, error) => poutineElectronLogger.warn('device_identity.copy_problem', { action, reason: unknownErrorMessage(error, 'unknown') }),
}

async function startWhenReady() {
  await app.whenReady()
  const testControlSocket = testControlSocketPath(process.env, { isTemporaryProfile: runtimePaths.isTemporary, isPackaged: app.isPackaged })
  if (testControlSocket) installTestControl(testControlSocket)
  if (droppedLaunchSeams.length > 0) poutineElectronLogger.warn('app.packaged_env_seams_ignored', { names: droppedLaunchSeams })
  installRendererProtocol()
  app.on('child-process-gone', childProcessGoneHandler({ log: (event, details) => poutineElectronLogger.error(event, details), report: (error) => reportMainProcessError(error) }))
  installAppSessionPolicy(session.defaultSession, appNavigationOrigin, () => captureWindowIpc.openWebContentsId())
  installAutomationWindowPlacement()
  installApplicationMenu()
  registerGlobalShortcuts()
  deviceIdentityId = await ensureDeviceIdentity(deviceIdentityPorts)
  const settings = readAppSettingsSync()
  applyAppearanceTheme(nativeTheme, readSetting(settings, 'theme'), [])
  startBrowserClipServer()
  const startupSessionIds = startupWindowSessionIdsFromSettings(settings)
  if (startupSessionIds.length > 0) {
    startupSessionIds.forEach((sessionId) => void createWindow({ sessionId }))
  } else {
    void createWindow()
  }
  void consumeQueuedMacShares('app-ready')
  // A crash or a kill mid-install leaves a component staging folder; it goes once the window is up.
  setTimeout(() => void removeStaleStaging(componentsRoot(app.getPath('userData'))).catch((error) => logElectronError('components.staging_cleanup_failed', error)), 5_000)
  setupLanSyncBackground()
  powerMonitor.on('suspend', () => {
    suspendedAt = nowDate().toISOString()
    const event = { type: 'suspend' as const, at: suspendedAt }
    void appendPowerEventLog(event)
    broadcastToWindows('app:power-event', event)
    // MB-2: save every window's unsaved drafts before the Mac sleeps (a recording keeps going:
    // 'suspend' is a flush-only reason, transcriptionFlushPolicy.ts).
    void flushAllRendererUnsavedData('suspend')
  })
  powerMonitor.on('resume', () => {
    const event = { type: 'resume' as const, at: nowDate().toISOString(), suspendedAt }
    void appendPowerEventLog(event)
    broadcastToWindows('app:power-event', event)
    suspendedAt = null
  })
  // Before the wake sync: a running agent run's sync hold survives the sleep.
  agentRunServices.wirePowerEvents(powerMonitor)
  wireLanSyncWakeTriggers(powerMonitor, { onWake: syncLanPeersNow })
  lanBackgroundSync = createLanBackgroundSyncHost({
    blocker: powerSaveBlocker,
    monitor: powerMonitor,
    stayAwake: {
      read: async () => readSetting(await appSettingsStore.read(), 'stayAwakeOnPower'),
      write: async (enabled: boolean) => { await updateAppSettings(() => ({ stayAwakeOnPower: enabled })) },
    },
    publish: (status) => broadcastToWindows(lanBackgroundSyncStatusChannel, status),
    secrets: secretStore,
    chooseApnsKeyFile: chooseApnsKeyFile,
    // Throwaway profiles never touch the owner's login items.
    ...(() => {
      if (runtimePaths.isTemporary) return {}
      const loginItem = loginSwitch(hostPlatform(), app)
      return loginItem ? { loginItem } : {}
    })(),
    loadPeers: async () => {
      if (!lanSyncConfigured || !lanSyncSetUp.isSetUp()) return []
      const devices = await requestLanSyncResponse(
        'list_paired_devices',
        (event) => event.kind === 'paired_devices' ? { value: event.pairedDevices ?? [] } : undefined,
        { timeoutMs: 20_000, timeoutMessage: 'LAN sync helper did not return paired devices in time.' },
      )
      return devices.filter((device) => !device.isRevoked).map((device) => ({ deviceId: device.deviceId, deviceName: device.deviceName, wake: device.wake }))
    },
  })
  registerLanBackgroundSyncIpc(ipcMain, lanBackgroundSync)
  setInterval(() => {
    for (const root of vaultMounts.roots()) scheduleWorkspaceSnapshotCommit(root, 5 * 60_000)
  }, 5 * 60_000).unref()
}
void startWhenReady()

// One bounded shutdown for every quit (electron/appShutdown.ts): the renderer flush (10 s per
// window), the sandbox agent runs (stopped "app quit" and finished: at most the broker's 5 s kill
// deadline plus 2 s, then the run's commit), the queued vault writes and the agent-run handoff
// (never cut), the git flush (2.5 s) and the index service (1.5 s), under one 12 s deadline for
// the bounded steps. A run the deadline cuts off is handed to the next launch's recovery by the
// agent-run handoff.
let rendererFlushFailed = false
/** A quit or a window close after a flush that failed (a write failed or a panel's draft cannot be saved): ask, with Keep open as the default. */
async function askQuitWithUnsavedChanges(contents?: Electron.WebContents): Promise<'quit' | 'keep-open'> {
  const quit = await askNativeQuestion(contents, {
    message: 'Some changes could not be saved',
    detail: contents
      ? 'Poutine could not save every edit in this window. If you close it now they are lost. Keep it open to fix them, or close anyway.'
      : 'Poutine could not save every open edit. If you quit now they are lost. Keep Poutine open to fix them, or quit anyway.',
    confirmLabel: contents ? 'Close anyway' : 'Quit anyway',
    cancelLabel: contents ? 'Keep Window Open' : 'Keep Open',
  })
  return quit ? 'quit' : 'keep-open'
}
const appShutdown = createAppShutdown({
  steps: [
    { name: 'renderer-flush', run: async () => { const flushed = await flushAllRendererUnsavedData('before-quit'); rendererFlushFailed = flushed.refused; return flushed } },
    // Unbounded: it waits for the person. Keep open stops the quit; the windows are still open and keep their edits.
    { name: 'confirm-unsaved-quit', unbounded: true, run: async () => (rendererFlushFailed ? askQuitWithUnsavedChanges() : 'nothing-to-ask'), cancelsQuit: (answer) => answer === 'keep-open' },
    // The point of no return: the quit goes on from here, so the helper dies now instead of lingering through the vault writes (a smaller window to collide with the next launch's helper).
    { name: 'lan-sync-helper-stop', run: () => { killLanSyncHelper(); return Promise.resolve() } },
    // Before the vault writes: a run's commit is a write-queue job, so that step waits for it.
    { name: 'sandbox-agent-runs', run: () => sandboxAgentHost.quitRuns() },
    // No deadline: every vault write already queued lands, however slow the disk (STORE-4).
    { name: 'vault-writes', unbounded: true, run: () => Promise.all(vaultWriteQueues.roots().map((root) => vaultWriteQueues.for(root).idle())) },
    // Past the deadline too: a run it cut off goes into its vault's hold, under the repo write lock.
    { name: 'agent-run-handoff', unbounded: true, run: () => agentRunServices.handOffRunsOnQuit() },
    { name: 'workspace-git-flush', run: () => flushAllWorkspaceGitCommitsBounded('before-quit') },
    // After the last commits: the index service records them, then stops (bounded).
    { name: 'index-service', run: () => indexServiceHost.shutdown() },
  ],
  deadlineMs: 12_000,
  progressMs: 2_000,
  quitGraceMs: 3_000,
  log: poutineElectronLogger,
  cancelled: () => {
    appIsQuitting = false
    rendererFlushFailed = false
    // Every window locked for the quit: release them (the renderer drops its quit screen and takes edits again).
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) sendIpcEvent(win.webContents, 'app:quit-cancelled')
  },
  finish: () => {
    // app.exit skips 'will-quit', so this is the only spot that covers the managed-dev exit.
    killLanSyncHelper()
    codingAgentRuns.killAll()
    sandboxAgentHost.abortAll(sandboxAgentAppQuitReason)
    learnKernelHost.stopAll()
    speechHelperHost?.shutdown()
    if (canUseManagedDevRestart()) {
      killEveryRecordedCodexProcess()
      app.exit(0)
    } else {
      app.quit()
    }
  },
  forceExit: () => app.exit(0),
})
// A termination signal from a script or agent quits like Cmd-Q, bounded by the exit watchdog (a held quit never outlives 10 s).
quitOnTerminationSignal({ quit: () => app.quit(), graceMs: 10_000 })
app.on('before-quit', (event) => {
  appIsQuitting = true
  const request = appShutdown.request()
  poutineElectronLogger.info('app.before_quit_requested', { request })
  // The LAN helper is not stopped here: Keep open (A5) can still cancel this quit. The 'lan-sync-helper-stop' step stops it past that point.
  persistAllWindowStatesSync()
  if (request === 'hold') event.preventDefault()
})

app.on('quit', () => {
  appShutdown.quitting()
  // Every write is flushed by now; Chromium's teardown gets 3 s.
  armExitWatchdog(process.pid, 3_000)
  // e2e seam: a teardown that never ends, like one waiting on an unanswered Keychain prompt.
  const hangMs = Number(devOnlyEnv('POUTINE_TEST_QUIT_HANG_MS') ?? 0)
  if (hangMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, hangMs)
})

app.on('will-quit', () => {
  appIsQuitting = true
  lanBackgroundSync?.dispose()
  persistAllWindowStatesSync()
  globalShortcut.unregisterAll()
  closeBrowserClipServer()
  killLanSyncHelper()
  indexServiceHost.dispose()
})

app.on('window-all-closed', () => {
  if (quitsWhenLastWindowCloses(hostPlatform())) app.quit()
})

/** A window opened with none open (Dock, tray, a second launch, an app command) brings the saved session back, never a blank one (SM10). */
function openSavedWindowSession() {
  return createWindow(savedSessionWindowOptions(readAppSettingsSync()))
}

app.on('activate', () => {
  const hidden = windowToShowOnActivate(BrowserWindow.getAllWindows())
  if (hidden) {
    hidden.show()
    return
  }
  if (BrowserWindow.getAllWindows().length === 0) void openSavedWindowSession()
})

// Remote Sync: opportunistic fetch+merge when the app regains focus
// (throttled; complements the helper's periodic background loop).
app.on('browser-window-focus', () => {
  triggerRemoteSyncOnFocus()
})

const vaultCreator = createVaultCreator({
  documentsPath: () => app.getPath('documents'),
  homePath: () => app.getPath('home'),
  chooseParentFolder: async (defaultPath) => {
    const result = await showOpenDialogWithParent({
      title: 'Choose where to create your vault',
      message: 'Poutine creates a "Poutine" folder here for your notes, tasks and people.',
      buttonLabel: 'Create Vault Here',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      defaultPath,
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  },
  confirmParentFolder: confirmCloudVaultFolder,
  allowVaultRoot: grantVaultRoot,
})
// Open shared vault (docs/shared-vaults-design.md "Joining a shared vault"): the user picks where,
// main makes a new folder named after the repository, the helper clones the remote's main into it
// with the typed token, and main grants the folder. The renderer then saves the remote config and
// the token under the returned vault id and opens it. A failed clone throws its reason.
/** A vault just opened from a shared remote keeps chats on the device that started them: the flag is set (and committed, so the remote learns it on the next round) and this repo's exclude is written. */
async function markOpenedVaultShared(root: string) {
  // The exclude first: whatever happens to the settings file, no chat is committed here.
  keepChatsLocal(root)
  const path = join(root, 'settings', 'settings.yaml')
  const current = existsSync(path) ? await readFile(path, 'utf8') : null
  if (current === null || !parseVaultSettings(current).sharedVault) {
    await vaultWriteQueueFor(root).write({ path: 'settings/settings.yaml', content: settingsTextMarkedShared(current) }, 'open-shared')
  }
}


function evalOpenDialogCopy(kind: 'test-gen' | 'pairs' | 'eval' | 'model-comparison' = 'eval') {
  if (kind === 'test-gen') {
    return {
      title: 'Open Test Gen',
      message: 'Choose a Test Gen TOML file.',
      buttonLabel: 'Open Test Gen',
    }
  }
  if (kind === 'pairs') {
    return {
      title: 'Open Pairs',
      message: 'Choose a Pairs JSON file.',
      buttonLabel: 'Open Pairs',
    }
  }
  if (kind === 'model-comparison') {
    return {
      title: 'Open Model Comparison',
      message: 'Choose a Model Comparison JSON file.',
      buttonLabel: 'Open Comparison',
    }
  }
  return {
    title: 'Open Eval',
    message: 'Choose an Eval JSON run file.',
    buttonLabel: 'Open Eval',
  }
}

function vaultEvalArtifactDirectory(root: string, kind: 'test-gen' | 'pairs' | 'eval' | 'model-comparison' = 'eval') {
  if (kind === 'pairs') return join(root, 'pairs')
  if (kind === 'model-comparison') return join(root, 'model-comparisons')
  return join(root, 'evals')
}

registerSchedulerIpc(ipcMain, {
  assertSenderVaultRoot,
  acquire: (root, windowId, vaultId, purpose) => routineLeaseOwner.acquire(root, windowId, vaultId, purpose),
  release: (root, windowId, vaultId, purpose) => routineLeaseOwner.release(root, windowId, vaultId, purpose),
})


registerIndexServiceIpc(ipcMain, {
  connect: (sender) => connectWindowToIndexService(sender),
  assertTrustedVaultRoot,
  vaultReady: (root) => indexServiceHost.vaultReady(root),
  grantVault: grantIndexServiceVault,
  assertSenderVaultRoot,
  indexed: (root) => indexServiceHost.indexed(root),
  rebuild: (root) => indexServiceHost.rebuild(root),
})

// PV7: the first log append of a day prunes that vault's day logs older than 30 days.
const pruneVaultDayLogsDaily = createDailyDayLogPruner()

registerWindowSessionIpc(ipcMain, {
  senderSessionId: senderWindowSessionId,
  openedVaultRoot: senderOpenedVaultRoot,
  replaceTabLayout: (request) => windowSessionStore.replaceWindowTabLayout(request),
  replaceMountedVaults: (request) => windowSessionStore.replaceWindowMountedVaults(request),
  assertTrustedVaultRoot,
})
const notificationPrivacy = createNotificationPrivacy()
/** The webContents id of every open window: the id each one's `app:lock-state` reports under. */
function openWindowContentIds(): number[] {
  return BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed()).map((window) => window.webContents.id)
}
/** C5: main's one notification poster; while any window is locked (or has not said) it shows the kind's generic copy. */
function showSystemNotification(kind: NotificationKind, text: NotificationText, onClick?: (() => void) | null): boolean {
  if (!Notification.isSupported()) return false
  const notification = new Notification({ ...notificationContent(kind, text, notificationPrivacy.privacy(openWindowContentIds(), notificationPreviewsFrom(readAppSettingsSync()))), silent: false, icon: poutineIcon() })
  if (onClick) notification.on('click', onClick)
  notification.show()
  return true
}
// SM15: Mac drag-out. Sync so webContents.startDrag runs inside the renderer's dragstart.
registerNoteExport(ipcMain, {
  platform: hostPlatform(),
  share: (texts) => {
    const menu = new ShareMenu({ texts })
    const parent = currentDialogParent()
    menu.popup(parent ? { window: parent } : {})
  },
  saveDialog: (options) => showSaveDialogWithParent(options),
  saveExport: writeNoteExportFile,
  documentsPath: () => app.getPath('documents'),
  log: (error) => poutineElectronLogger.exception('note_export.failed', error),
})
registerObjectDragOut(ipcMain, {
  platform: hostPlatform(),
  mountedRoots: (senderId) => windowVaultAccess.rootsForSubscriber(senderId),
  createIcon: (png) => nativeImage.createFromBuffer(png),
  startDrag: (sender, item) => { sender.startDrag(item) },
})
registerEditUndoMenuIpc(ipcMain, { installApplicationMenu })
registerVaultBackupIpc(ipcMain, async (event, root: string) => {
  try {
    const trustedRoot = await assertSenderVaultRoot(event.sender.id, root)
    await requireVaultFlush(flushAllRendererUnsavedData, flushAllWorkspaceGitCommits, 'backup-vault')
    const picked = await showOpenDialogWithParent({
      title: 'Back Up Vault',
      message: 'Choose where to put the backup. Poutine creates a new folder and does not change an existing one.',
      buttonLabel: 'Choose Folder',
      defaultPath: dirname(trustedRoot),
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, reason: 'cancelled' }
    // PF14: the copy reports files and bytes to the asking window (its Jobs entry) and can be cancelled.
    const sender = event.sender
    const copiedPath = await runVaultBackup(trustedRoot, resolve(picked.filePaths[0]), compactLocalTimestamp(), (progress) => {
      if (!sender.isDestroyed()) sendIpcEvent(sender, 'app:backupVaultProgress', progress)
    })
    showSystemNotification('backup-saved', { title: 'Vault backup saved', body: copiedPath }, () => externalOpener.showItemInFolder(copiedPath))
    return { ok: true, path: copiedPath }
  } catch (error) {
    if (error instanceof VaultBackupCancelledError) return { ok: false, reason: 'cancelled', cancelled: true }
    throw error
  }
})

const securityPostureProbe = createSecurityPostureProbe({
  platform: hostPlatform(),
  runCommand,
  currentVaultPath: async () => currentVaultPathFromSettings(await readAppSettings()),
})

// MLX chat runs on the component owner's mlx-lm and each model's pinned weights (item 9.2).
const mlxRuntime = ownedMlxRuntime(() => componentsRoot(app.getPath('userData')), mlxModelCatalog.map((model) => model.id))
registerMlxIpc(ipcMain, { runtime: mlxRuntime })

function adoptLanSyncDeviceIdentity(deviceId: string, deviceName: string): boolean {
  const changed = deviceId !== lanSyncDeviceId
  lanSyncDeviceId = deviceId
  lanSyncDeviceName = deviceName
  return changed
}

function scheduleLanSyncHelperRelaunch(changed: boolean) {
  // If the helper already spawned with a stale device id, restart it so the next command
  // relaunches with the correct device id (the helper owns its keys,
  // so this is cheap — no identity is lost). DEBOUNCE the relaunch: boot calls this
  // several times in quick succession as values arrive (device id → name → repo path),
  // and relaunching on each one thrashes the helper, dropping in-flight read-only
  // commands (the "did not return … in time" errors). Coalesce into one relaunch once
  // the config settles.
  if (changed && lanSyncHelper && !lanSyncHelper.killed) {
    if (lanSyncConfigureRelaunchTimer) clearTimeout(lanSyncConfigureRelaunchTimer)
    if (resolveLanSyncConfigureRelaunch) {
      resolveLanSyncConfigureRelaunch()
      resolveLanSyncConfigureRelaunch = null
    }
    lanSyncConfigureRelaunchPromise = new Promise((resolve) => {
      resolveLanSyncConfigureRelaunch = resolve
      lanSyncConfigureRelaunchTimer = setTimeout(() => {
        lanSyncConfigureRelaunchTimer = null
        rejectAllPendingLanSyncCommands('LAN sync helper restarting for updated configuration.')
        if (lanSyncHelper && !lanSyncHelper.killed) {
          lanSyncHelper.kill()
          lanSyncHelper = null
        }
        resolveLanSyncConfigureRelaunch = null
        resolve()
        lanSyncConfigureRelaunchPromise = null
      }, 400)
    })
  }
}

registerLanSyncIpc(ipcMain, {
  assertTrustedVaultRoot,
  windowHasVault,
  assertSenderVaultRoot,
  adoptDeviceIdentity: adoptLanSyncDeviceIdentity,
  repos: lanSyncRepos,
  markConfigured: () => { lanSyncConfigured = true },
  reconcileHelperRepos: (removed) => reconcileLanSyncHelperRepos(removed),
  relaunchHelperForDeviceChange: scheduleLanSyncHelperRelaunch,
  preConfigureQueue: lanSyncPreConfigureQueue,
  sendLanSyncCommand,
  requestLanSyncResponse,
  fillStoredRemoteSyncToken: (command) => withStoredRemoteSyncToken(command, secretStore, secretDestinations),
  runHelperSyncSerialized,
  pendingCommands: lanSyncPendingCommands,
  pairingWaiters: lanSyncPairingInvitationWaiters,
  remoteSyncConfig,
  lastRemoteSyncStartedAt,
  syncSetUp: lanSyncSetUp,
})

// --- Coding agents (Claude Code, GitHub Copilot, OpenAI Codex) -------------
// One run per request in the asking window's mounted vault. Claude Code's
// bundled process is Seatbelt-wrapped around a localhost model proxy.
// Copilot and Codex are not wrapped: they run as the user's own CLIs and get
// exactly "MCP servers for Poutine runs" (electron/runMcpServerList.ts).
// Chat tools are a per-run loopback MCP server. Runs: electron/codingAgentRuns.ts.
/** The sandbox kernel folder: the app's Resources when packaged, the repo's sandbox/ otherwise (or POUTINE_SANDBOX_DIR in dev). */
function sandboxKernelDir() {
  return devOnlyEnv('POUTINE_SANDBOX_DIR') || (app.isPackaged ? join(process.resourcesPath, 'sandbox') : join(app.getAppPath(), 'sandbox'))
}

function sandboxHelperBinaryPath() {
  return devOnlyEnv('POUTINE_SANDBOX_HELPER')
    || (app.isPackaged ? join(process.resourcesPath, 'PoutineSandboxHelper') : join(app.getAppPath(), 'mac/SandboxHelper/.build/release/PoutineSandboxHelper'))
}

async function openClaudeSandbox(env: Record<string, string>) {
  if (!claudeSandboxSupported(hostPlatform())) throw new Error('Claude Code runs only inside the macOS sandbox.')
  const helper = sandboxHelperBinaryPath()
  if (!existsSync(helper)) throw new Error(missingHelperMessage('sandbox', helper))
  const scratch = mkdtempSync(join(tmpdir(), agentScratchPrefix(claudeScratchPrefix)))
  let proxy: Awaited<ReturnType<typeof startClaudeConnectProxy>> | null = null
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    void proxy?.close()
    void removeTree(scratch)
  }
  try {
    proxy = await startClaudeConnectProxy(await claudeModelHosts(env), undefined, claudeUpstreamProxy(env))
    const proxyPort = proxy.port
    return {
      wrap(binary: string, args: string[], cwd: string, childEnv: Record<string, string>, mcpUrl: string) {
        const launch = claudeSandboxLaunch({ helper, binary, vault: cwd, scratch, proxyPort, mcpUrl, args, env: childEnv })
        return { command: launch.file, args: launch.args, cwd: launch.cwd, env: launch.env }
      },
      close,
    }
  } catch (error) {
    close()
    throw error
  }
}


async function codingAgentAppEnv(provider: CodingAgentId) {
  const env = codingAgentEnv(provider, process.env)
  return withCorporateNetwork(env, await corporateNetwork.forUrl(codingAgentEndpoint(provider, env)))
}
// A token saved in Settings → Coding agents joins the agent's environment here, in main only:
// a run's, and the model listing's (Codex and Copilot list models only when signed in).
const codingAgentRunEnv = async (provider: CodingAgentId) => codingAgentSignIn.runEnv(provider, await codingAgentAppEnv(provider))
const codingAgentModelCatalog = createCodingAgentModelCatalog({ env: codingAgentRunEnv })
const codingAgentRuns = createCodingAgentRuns({
  env: codingAgentRunEnv,
  fetch: mainHttpFetch,
  agentInstalled: codingAgentBinaryInstalled,
  agentSignedIn: (provider) => codingAgentSignIn.signedIn(provider),
  openClaudeSandbox,
  drive: driveCodingAgent,
  browserHistoryConsent: () => browserHistoryConsented(readAppSettingsSync()),
  runMcpServers: () => runMcpServersFromSettings(readAppSettingsSync()),
  approveTool: (senderId, agent, request) => askNativeQuestion(webContents.fromId(senderId), runMcpToolQuestion(agent, request)),
  addedServerAuth: (server) => runMcpServerCredentials.httpAuth(server),
  resolveRunRoot: async (senderId, root) => {
    if (typeof root !== 'string' || !root.trim()) return null
    // best-effort: a root that is not a trusted vault cannot host an agent run
    const trusted = await assertTrustedVaultRoot(root).catch(() => null)
    return trusted && vaultMounts.subscriberIds(trusted).includes(senderId) ? trusted : null
  },
})
registerCodingAgentIpc(ipcMain, {
  runs: codingAgentRuns,
  listModels: (provider) => codingAgentModelCatalog.list(provider),
  readSettings: readAppSettings,
  confirm: (sender, question) => askNativeQuestion(sender, question),
  writeSettings: writeAppSettings,
  forgetCredentials: (servers) => runMcpServerCredentials.forgetUnlisted(servers),
})
app.on('will-quit', () => {
  killEveryRecordedCodexProcess()
  codingAgentRuns.killAll()
})

// --- Sandboxed Python agent provider -----------------------------------------
// Runs, bridge routing and runtime provisioning live in electron/sandboxAgentHost.ts;
// run commits, the run log and revert in electron/agentRunServices.ts
// (docs/sandboxed-agents-design.md); this only supplies paths, git plumbing and IPC.
const agentRunServices = createAgentRunServices({
  runGit,
  withRepoWriteLock,
  // commitRun calls it under its own repo write lock.
  ensureGitRepo: ensureWorkspaceGitRepoLocked,
  flushPending: async (root) => { await flushWorkspaceGitCommit(root) },
  // A run's commit and a revert are jobs of the vault's write queue (STORE-9).
  queueVaultOperation: (root, fn) => vaultWriteQueueFor(root).run('agent-run', fn),
  identity: () => workspaceGitCommitIdentityFromSettings(readAppSettingsSync()),
  assertSenderVaultRoot: (event, root) => assertSenderVaultRoot((event as IpcMainInvokeEvent).sender.id, root),
  broadcastRunLogged: (root, entry) => sendToVaultWindows(root, 'agent:run-logged', { root, entry }),
  // The error itself stays in the run record (the run log); the notification never carries it.
  notifyFailure: (root, entry) => {
    sendToVaultWindows(root, 'app:notice', agentRunFailedNotice(root, entry))
    showSystemNotification('agent-run-failed', { title: `Scheduled agent run failed: ${entry.agentName}`, body: 'See the run log in Settings → Sandboxed Agents.' }, () => sendAppCommand({ id: 'file.openSettings' }))
  },
})
agentRunServices.registerIpc(ipcMain)
/** The download sources (sources.json), their Keychain tokens and Electron's HTTP client, for every owner install. */
function componentInstallOptions() {
  const sources = readComponentSources(componentsRoot(app.getPath('userData')))
  return Promise.resolve({
    sources,
    auth: (ecosystem: ComponentEcosystem) => componentSourceAuth({ store: secretStore, destinations: secretDestinations }, sources, ecosystem),
    fetchImpl: electronComponentFetch,
  })
}

const desktopRuntimeOwner = desktopRuntime(hostPlatform())
const pythonAgentDirectLaunch = agentLaunchFor(hostPlatform())
const sandboxAgentHost = desktopRuntimeOwner?.startPythonAgent && desktopRuntimeOwner.lock
  ? createSandboxAgentHost({
    recorder: agentRunServices.recorder,
    // Unpackaged runs (npm run dev, dev:temp, e2e) use the repo's build outputs.
    helperPath: sandboxHelperBinaryPath,
    agentDir: sandboxKernelDir,
    componentsRoot: () => componentsRoot(app.getPath('userData')),
    lock: desktopRuntimeOwner.lock,
    arch: pythonRuntimeArch(),
    exists: existsSync,
    timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    requiresHelper: claudeSandboxSupported(hostPlatform()),
    ...(pythonAgentDirectLaunch ? { directLaunch: pythonAgentDirectLaunch } : {}),
    directBridge: sandboxDirectBridge(hostPlatform()),
  })
  : {
    holdsPath: () => false,
    quitRuns: () => Promise.resolve(),
    abortAll: () => undefined,
  }
if (desktopRuntimeOwner?.startPythonAgent && desktopRuntimeOwner.lock) {
  registerSandboxAgentIpc(ipcMain, sandboxAgentHost as ReturnType<typeof createSandboxAgentHost>, { trustVaultRoot: assertTrustedVaultRoot })
}
registerComponentsIpc(ipcMain, createOllamaPullHost({
  componentsRoot: () => componentsRoot(app.getPath('userData')),
  sources: () => readComponentSources(componentsRoot(app.getPath('userData'))),
  sourceAuth: (ecosystem) => componentSourceAuth(
    { store: secretStore, destinations: secretDestinations },
    readComponentSources(componentsRoot(app.getPath('userData'))),
    ecosystem,
  ),
  modelSource: (tag) => effectiveOllamaModelSource(ollamaModelSourceFromSettings(readAppSettingsSync()), tag),
  huggingFaceImport: (tag) => ollamaHuggingFaceImport(tag),
  downloadFetch: electronComponentFetch,
}))
/** Where the Ollama models download from now (the device-wide choice and the Hugging Face source). */
function ollamaModelsSource() {
  const sources = readComponentSources(componentsRoot(app.getPath('userData')))
  return {
    choice: ollamaModelSourceFromSettings(readAppSettingsSync()).default,
    huggingFace: { url: sourceUrl(sources, 'huggingface'), custom: Boolean(sources.huggingface) },
  }
}
function broadcastComponentsChanged() {
  for (const window of BrowserWindow.getAllWindows()) sendIpcEvent(window.webContents, componentsChangedChannel)
}
// Settings -> Components (electron/components/componentsHost.ts): every row, one install queue, Remove after the process stops.
/** Main's part of the component status model: MLX and the LAN helper (the Components pane and Copy Diagnostics read it). */
function mainComponentRunning(checkedAt: string): ComponentStatusReport {
  return { mlx: mlxRunningState(mlxServerState(), checkedAt), lan: lanSyncHelperStatus.read(checkedAt) }
}
const componentsHost = createComponentsHost({
  root: () => componentsRoot(app.getPath('userData')),
  arch: pythonRuntimeArch(),
  installOptions: componentInstallOptions,
  changed: broadcastComponentsChanged,
  stopProcesses: (id) => {
    if (id === 'python-runtime') {
      sandboxAgentHost.abortAll(sandboxAgentRuntimeRemovedReason)
      learnKernelHost.stopAll()
    } else if (id === 'mlx-lm') stopMlxServer()
    else if (id.startsWith('hf-')) {
      const repo = weightSet(id)?.repo
      if (repo) stopMlxServerFor(repo)
    }
    // Transcription runs (mlx-whisper, mlx-audio, the speech weights) end with their recording.
    transcriptRuns.stopUsing(id)
  },
  running: mainComponentRunning,
  ollamaModelsSource: () => {
    const { choice, huggingFace } = ollamaModelsSource()
    return ollamaModelsRowSource(choice, huggingFace)
  },
})
const componentSourceSettings = createSourceSettings({
  root: () => componentsRoot(app.getPath('userData')),
  secrets: () => ({ store: secretStore, destinations: secretDestinations }),
  lock: desktopRuntimeOwner?.lock ?? { python: { version: '0', release: '0', artifacts: {} }, packages: [] },
  arch: pythonRuntimeArch(),
  fetchImpl: electronComponentFetch,
  changed: broadcastComponentsChanged,
  ollamaModels: () => {
    const { choice, huggingFace } = ollamaModelsSource()
    return ollamaModelsSourcesLine(choice, huggingFace)
  },
})
registerComponentsPaneIpc(ipcMain, componentsHost, componentSourceSettings, (path) => externalOpener.showItemInFolder(path))
const learnKernelHost = desktopRuntimeOwner?.startLearnKernel && desktopRuntimeOwner.lock
  ? createLearnKernelHost({
    resolve: () => {
      const arch = pythonRuntimeArch()
      const lock = desktopRuntimeOwner?.lock
      return resolveLearnKernelPaths({
        helper: sandboxHelperBinaryPath(),
        kernelDir: sandboxKernelDir(),
        learnDir: learnContentDir(),
        runtime: arch && lock ? installedPythonRuntime(componentsRoot(app.getPath('userData')), lock, arch) : null,
        requireHelper: claudeSandboxSupported(hostPlatform()),
      })
    },
  })
  : { stopAll() {} }
if (desktopRuntimeOwner?.startLearnKernel && desktopRuntimeOwner.lock) registerLearnKernelIpc(ipcMain, learnKernelHost as ReturnType<typeof createLearnKernelHost>)
app.on('will-quit', () => {
  sandboxAgentHost.abortAll(sandboxAgentAppQuitReason)
  componentsHost.cancelAll()
  learnKernelHost.stopAll()
})

registerVaultIpc(ipcMain, {
  agentRunServices,
  assertSenderReadableFilePath,
  assertSenderVaultRoot,
  assertTrustedVaultRoot,
  claimVaultInstanceLock,
  confirmCloudVaultFolder,
  ensureWorkspaceGitRepo,
  evalOpenDialogCopy,
  flushWorkspaceGitCommit,
  forgetVaultsTheDeviceNoLongerKnows,
  gitDirtyWorkspacePaths,
  gitRepoBackupStore,
  grantVaultRoot,
  importReadRoots,
  indexServiceHost,
  listJsonFiles,
  markOpenedVaultShared,
  openVaultInIndexService,
  parseVaultGitHistory,
  pruneVaultDayLogsDaily,
  queueDerivedStateOperation,
  queueTrustedVaultTextWrite,
  readAppSettings,
  readGitObjectVersion,
  releaseVaultInstanceLock,
  requestLanSyncResponse,
  revokeIndexServiceVault,
  senderVaultFile,
  showOpenDialogWithParent,
  vaultCreator,
  vaultEvalArtifactDirectory,
  vaultMounts,
  vaultOpenBarrier,
  vaultQueuePath,
  vaultRegistryPathsFromSettings,
  vaultRootTrust,
  vaultWriteQueueFor,
  vaultWriteQueues,
  walkSessionFiles,
  windowVaultAccess,
})


registerBiometricIpc(ipcMain, {
  platform: hostPlatform(),
  canPromptTouchID: () => systemPreferences.canPromptTouchID(),
  promptTouchID: (prompt) => systemPreferences.promptTouchID(prompt),
  windowsPresence: userPresenceFor(hostPlatform(), runCommand),
})

// D4: every image taken in becomes a JPEG page (electron/pageImageNormalizer.ts).
registerPageImageIpc(ipcMain, electronImageDecoder(nativeImage, tmpdir()))
// D10: the docked Mac capture window (camera); electron/captureWindow.ts owns the rules.
const captureWindowIpc = registerCaptureWindowIpc(ipcMain, electronCaptureWindowDeps({
  electron: { BrowserWindow, screen, systemPreferences },
  entryUrl: () => devServerUrl ?? appEntryUrl,
  preloadPath: join(appDir, '../preload/preload.cjs'),
  isPackaged: app.isPackaged,
  crashHandlers: (win) => ({
    log: (event, details) => poutineElectronLogger.error(event, details),
    report: (error) => reportMainProcessError(error, win),
    entryUrl: () => devServerUrl ?? appEntryUrl,
  }),
  guardNavigation: (win) => installNavigationGuard(win.webContents, appNavigationOrigin(), { openExternal: (url) => externalOpener.openExternal(url) }),
  openCameraSettings: async () => { const url = permissionSettingsUrl('camera', hostPlatform()); if (url) await externalOpener.openExternal(url) },
  backgroundColor: () => windowBackgroundColor(nativeTheme.shouldUseDarkColors),
  windowFor: (contents) => BrowserWindow.fromWebContents(contents),
  webContentsById: (id) => webContents.fromId(id),
}))

// Async safeStorage + availability checks live in electron/secretStore.ts: the
// sync APIs froze every window behind a macOS Keychain prompt.
const secretStore = createDesktopSecretStore(hostPlatform(), { safeStorage, dir: () => app.getPath('userData') })

// Where each stored secret may be sent (electron/secretDestinations.ts). A destination
// changed in Settings after the secret was saved needs the user's OK here, in main.
async function confirmSecretDestination(request: DestinationConfirmRequest) {
  const parent = currentDialogParent()
  const options = {
    type: 'warning' as const,
    buttons: ['Cancel', 'Send'],
    defaultId: 0,
    cancelId: 0,
    message: `Send ${request.purpose} to ${request.host}?`,
    detail: `Poutine is about to send ${request.purpose} to ${request.destination}, which is not where it was saved for. Only continue if you set this address yourself.`,
  }
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
  return result.response === 1
}
const secretDestinations = createSecretDestinations({ store: secretStore, confirm: confirmSecretDestination })

// Saved headers and sign-ins of the added MCP address servers; main sends them, the renderer never reads one (SEC-10).
const runMcpServerCredentials = createRunMcpServerCredentials({
  store: secretStore,
  destinations: secretDestinations,
  servers: () => {
    const parsed = runMcpServersFromSettings(readAppSettingsSync())
    return parsed.ok ? parsed.servers : []
  },
  openBrowser: (url) => externalOpener.openExternal(url),
  fetch: mainHttpFetch,
})
// Settings → Coding agents: saved tokens stay in main and reach runs only through their environment (SEC-1, SEC-4).
const codingAgentSignIn = createCodingAgentSignInHost({
  store: secretStore,
  helper: sandboxHelperBinaryPath,
  agentEnv: codingAgentAppEnv,
  networkEnv: async (env, url) => withCorporateNetwork(env, await corporateNetwork.forUrl(url)),
  openBrowser: (url) => externalOpener.openExternal(url),
})
registerCodingAgentSignInIpc(ipcMain, codingAgentSignIn, (sender, question) => askNativeQuestion(webContents.fromId(sender.id), question))

registerRunMcpServerCredentialsIpc(ipcMain, runMcpServerCredentials, (event, server, host) => askNativeQuestion(event.sender, runMcpSignInQuestion(server, host)))

// Keyed model-provider HTTP runs here, never in the renderer (electron/providerRelay.ts).
registerProviderRelayIpc(ipcMain, createProviderRelay({
  fetch: mainHttpFetch,
  getKey: (provider) => secretStore.get(providerKeySecretName(provider)),
  configuredBaseUrls: async (provider) => configuredProviderBaseUrls(await readAppSettings(), provider),
  approveOrigin: async (provider, origin) => {
    // Only a base URL the user configured for this provider is ever considered.
    if (!configuredProviderOrigins(await readAppSettings(), provider).includes(origin)) return false
    const name = providerKeySecretName(provider)
    if (!(await secretStore.has(name))) return true
    return secretDestinations.approve(name, origin, `your ${provider === 'openaiCompatible' ? 'OpenAI-compatible endpoint' : provider} API key`)
  },
}))

// Ollama and MLX HTTP runs here too: the renderer policy has no loopback connect source (electron/localModelRelay.ts).
registerLocalModelRelayIpc(ipcMain, createLocalModelRelay({
  fetch: mainHttpFetch,
  settings: () => readAppSettings(),
  mlxBaseUrls: () => leasedMlxBaseUrls(),
}))

// Learn listening mode: keep the Mac awake while a walk plays (electron/listeningKeepAwake.ts).
const listeningKeepAwake = createListeningKeepAwake(powerSaveBlocker)
registerListeningKeepAwakeIpc(ipcMain, listeningKeepAwake)
app.on('will-quit', () => listeningKeepAwake.dispose())

// Tracker mirror HTTP (Jira/Asana/GitLab) runs here with the per-device token (electron/trackerRelay.ts),
// over Chromium's network stack so keychain-trusted company CAs and the system proxy apply.
// SEC-1: only to a site a mounted vault links (settings/tracker-mirror.json), never any host a renderer names.
registerTrackerRelayIpc(ipcMain, createTrackerRelay({
  store: secretStore,
  fetch: electronTrackerFetch,
  linkedSites: () => committedTrackerMirrorSites(vaultMounts.roots(), runGit),
  online: mainNetworkOnline,
}))

// Named, purpose-scoped secret channels; nothing returns a secret value
// (electron/secretIpc.ts).
registerSecretIpc(ipcMain, secretStore, {
  destinations: secretDestinations,
})

// People directory lookups (H2): main reads the vault's own config, binds the
// device token to its origin and asks for consent first (electron/peopleDirectoryIpc.ts).
registerPeopleDirectoryIpc(ipcMain, secretStore, {
  readVaultConfig: async (root) => {
    const path = join(await assertTrustedVaultRoot(root), peopleDirectoryConfigRelativePath)
    return readFile(path, 'utf8').catch((error: unknown) => {
      if (!isMissingFileError(error)) logElectronError('people_directory.config_read_failed', error)
      return ''
    })
  },
  consentedOrigins: async (vaultKey) => peopleDirectoryConsentedOrigins(await readAppSettings(), vaultKey),
})

// A note's remote image is downloaded here when it is inserted, never by the renderer (SEC-2).
registerRemoteImageIpc(ipcMain)


/** Transcription runs in flight; the ones that use a component are stopped (their commands aborted) before Settings -> Components removes or replaces it. */
const transcriptRuns = createTranscriptRunRegistry()

function childProcessEnv() {
  // PROD-1: the transcription tools (MLX Whisper, whisper.cpp, ffmpeg) send no telemetry.
  return withTelemetryOff({
    ...process.env,
    PATH: toolSearchPath(process.env.PATH ?? ''),
  })
}

// E2: Apple Speech runs in the long-running PoutineSpeechHelper
// (electron/speechHelperHost.ts), signed once at build time — never re-bundled
// or codesigned per call. The Mac owner resolves the binary. Windows does not start it.
const speechOwner = speechFeature(hostPlatform())
const speechExecutable = speechOwner?.available && speechOwner.executable ? speechOwner.executable : null
function speechHelperExecutablePath(): string | null {
  if (!speechExecutable) return null
  return speechExecutable({
    devOverride: devOnlyEnv('POUTINE_SPEECH_HELPER') || null,
    isPackaged: app.isPackaged,
    cwd: process.cwd(),
    resourcesPath: process.resourcesPath,
    exists: existsSync,
  })
}
const speechHelperHost = speechExecutable
  ? new SpeechHelperHost({
    executablePath: () => {
      const path = speechHelperExecutablePath()
      if (!path) throw new Error('Speech is not available on this system.')
      return path
    },
    exists: existsSync,
    spawn: (path) => spawnSupervised('speech-helper', path, [], { stdio: ['pipe', 'pipe', 'pipe'], env: withTelemetryOff(process.env) }),
    log: (message) => poutineElectronLogger.info('speech.helper', { message }),
    onPreparation: (state) => broadcastToWindows('app:notice', textRecognitionPreparingNotice(state)),
  })
  : null
if (speechHelperHost) registerSpeechHelperIpc(ipcMain, speechHelperHost)
/** Apple Vision through the speech helper, when the helper is installed (D6). */
function macVisionRecognizer(): RecognizePage | null {
  const host = speechHelperHost
  if (!host) return null
  const path = speechHelperExecutablePath()
  return path && existsSync(path) ? (bytes) => host.recognizePage(bytes) : null
}
const macPageEngines = macPageOcrEngines({ readSettings: readAppSettings, vision: macVisionRecognizer, log: (event, error) => logElectronError(event, error) })
registerPageOcrIpc(ipcMain, {
  assertSenderVaultRoot,
  pageOcrDeps: async (root) => ({
    store: mainPageStoreFor(root),
    readBytes: (relativePath) => readVaultQueueFileBytes(root, relativePath),
    readText: (relativePath) => readVaultFileText(root, relativePath),
    engines: await macPageEngines(),
    now: nowIso,
  }),
})
/** The page store of a vault in main: its jobs are the vault's write queue (STORE-9), Vision its default recognizer. */
function mainPageStoreFor(root: string) {
  return mainSourcePageStore({
    queue: vaultWriteQueueFor(root),
    readText: (relativePath) => readVaultFileText(root, relativePath),
    now: nowIso,
    recognize: macVisionRecognizer(),
  })
}
registerPermissionSettingsIpc(ipcMain, { openExternal: (url) => externalOpener.openExternal(url), platform: hostPlatform() })
// E3: Apple Foundation Models share the same long-running helper.
registerAppleFoundationModelsIpc(ipcMain, new AppleFoundationModelsClient(speechHelperHost))
app.on('will-quit', () => speechHelperHost?.shutdown())

interface TranscriptCommand {
  command: string
  args: string[]
  env?: Record<string, string>
  outputPath?: string
  cleanupPath?: string
  errorMessage?: string
}

function candidateTranscriptCommands(audioPath: string, backend: TranscriptBackend, language: TranscriptLanguage): TranscriptCommand[] {
  const devTranscribeCommand = devOnlyEnv('POUTINE_TRANSCRIBE_COMMAND')
  if (devTranscribeCommand) {
    const argv = devArgvFrom(devTranscribeCommand)
    if (!argv) return [{ command: '', args: [], errorMessage: 'POUTINE_TRANSCRIBE_COMMAND must be a JSON array of strings, such as ["/path/to/transcribe", "--flag"].' }]
    const [command = '', ...args] = argv
    return [{ command, args: [...args, audioPath] }]
  }
  if (backend === 'apple-speech') {
    // Apple Speech streams PCM to the speech helper (speech:* IPC); it never
    // transcribes recorded files here.
    return [{ command: '', args: [], errorMessage: 'Apple Speech streams through the speech helper; recorded-file transcription is not used.' }]
  }
  // Item 9.2: every command runs the component owner's runtimes and pinned weights.
  const lookup = ownedTranscriptLookup(componentsRoot(app.getPath('userData')))
  if (isExtraTranscriptBackend(backend)) {
    return extraTranscriptCommands({ backend, audioPath, language, memory: { platform: 'mac', totalBytes: totalmem() }, lookup })
  }
  return backend === 'mlx-whisper' ? mlxWhisperCommands({ audioPath, language, lookup }) : whisperCppCommands({ audioPath, language, lookup })
}

/** An hour of audio converts well inside this; a hung ffmpeg is stopped (CH6). */
const ffmpegTimeoutMs = 15 * 60_000

async function convertToWav(inputPath: string) {
  const wavPath = `${inputPath}.wav`
  const command = firstAvailableCommand('ffmpeg')
  const result = await runCommand(command, ['-y', '-i', inputPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath], { env: childProcessEnv(), timeoutMs: ffmpegTimeoutMs })
  if (result.code === 0) return wavPath
  throw new Error(result.stderr.trim() || `${command} exited ${result.code}`)
}

function isIncompleteMediaError(error: unknown) {
  const message = errorMessage(error)
  return /EBML header parsing failed|Invalid data found when processing input|Error opening input file/i.test(message)
}

async function readTranscriptFile(audioPath: string, language: TranscriptLanguage, outputPath?: string) {
  const dir = dirname(audioPath)
  const base = basename(audioPath, extname(audioPath))
  if (outputPath && extname(outputPath) === '.json' && existsSync(outputPath)) {
    const transcript = transcriptResultFromOutput(await readFile(outputPath, 'utf8'), language)
    // best-effort: a transcript output file is removed after it was read
    void removePathIfPresent(outputPath).catch(() => undefined)
    if (transcript.text) return transcript
  }
  const withoutWav = base.endsWith('.webm') || base.endsWith('.m4a') || base.endsWith('.mp3') || base.endsWith('.ogg')
    ? base
    : basename(base, extname(base))
  const candidates = [
    outputPath,
    join(dir, `${base}.txt`),
    join(dir, `${withoutWav}.txt`),
  ].filter((path): path is string => Boolean(path))

  // best-effort: a transcript directory that cannot be listed has no sidecar files
  const entries = await readdir(dir).catch(() => [])
  for (const entry of entries) {
    if (entry.startsWith(base) && entry.endsWith('.txt')) candidates.push(join(dir, entry))
    if (entry.startsWith(withoutWav) && entry.endsWith('.txt')) candidates.push(join(dir, entry))
  }

  for (const txtPath of Array.from(new Set(candidates))) {
    if (!existsSync(txtPath)) continue
    const transcript = stripTranscriptNoise(await readFile(txtPath, 'utf8'))
    // best-effort: a transcript sidecar is removed after it was read
    void removePathIfPresent(txtPath).catch(() => undefined)
    if (transcript) return evaluateTranscriptResult(transcript, [], language)
  }
  return undefined
}

function runTranscriptCommand(audioPath: string, backend: TranscriptBackend, language: TranscriptLanguage) {
  const run = transcriptRuns.start(transcriptBackendComponentIds(backend, pythonRuntimeArch()))
  return new Promise<TranscriptResult>((resolve, reject) => {
    const candidates = candidateTranscriptCommands(audioPath, backend, language)
    let index = 0
    const errors: string[] = []

    const tryNext = () => {
      const candidate = candidates[index]
      if (run.signal.aborted) {
        reject(new Error('Transcription stopped: its component is being removed or updated in Settings → Components.'))
        return
      }
      if (!candidate) {
        reject(new Error(`No local ${backend} transcript command worked. Check Settings, install the selected backend, or set POUTINE_TRANSCRIBE_COMMAND. ${errors.join(' ')}`))
        return
      }
      if (candidate.errorMessage) {
        errors.push(candidate.errorMessage)
        index += 1
        tryNext()
        return
      }

      // A transcript command is bounded (IN6): the component-removal signal stops it, and an hour
      // is the runner's limit so a stuck backend cannot hold the child. A rejection before the
      // result arrives still skips cleanup, the same as the runner promise failing on its own.
      void (async () => {
        const result = await runCommand(candidate.command, candidate.args, {
          env: { ...childProcessEnv(), ...candidate.env },
          signal: run.signal,
          allowFailure: true,
          timeoutMs: 60 * 60_000,
        })
        try {
          const resultFromFile = await readTranscriptFile(audioPath, language, candidate.outputPath)
          if (resultFromFile?.text) {
            resolve(resultFromFile)
            return
          }

          if (result.code === 0) {
            const resultFromStdout = transcriptResultFromOutput(result.stdout, language)
            if (resultFromStdout.text) {
              resolve(resultFromStdout)
              return
            }
            if (backend === 'apple-speech') {
              resolve(resultFromStdout)
              return
            }
          }
          errors.push(`${candidate.command}: ${result.stderr.trim() || `exited ${result.code}`}`)
          index += 1
          tryNext()
        } finally {
          if (candidate.cleanupPath) removeTreeSync(candidate.cleanupPath)
        }
      })()
    }

    tryNext()
  }).finally(run.finish)
}

// One optional-engine run: convert to WAV (skip incomplete MediaRecorder
// chunks) then transcribe. Shared by `audio:transcribe` (electron/audioIpc.ts) and its retry (E2).
function transcriptionRun(backend: TranscriptBackend, language: TranscriptLanguage, extension: string) {
  let incomplete = false
  return {
    convert: async (audioPath: string) => {
      if (extension === '.wav') return audioPath
      try {
        return await convertToWav(audioPath)
      } catch (error) {
        if (!isIncompleteMediaError(error)) throw error
        incomplete = true
        return audioPath
      }
    },
    transcribe: async (audioPath: string) => incomplete
      ? transcriptResult('', false, 0, 'incomplete-chunk')
      : runTranscriptCommand(audioPath, backend, language),
  }
}

registerAudioIpc(ipcMain, {
  run: transcriptionRun,
})
registerTranscriptionRetryIpc(ipcMain, {
  tempDir: tmpdir,
  run: ({ backend, language, extension }) => transcriptionRun(transcriptBackendOption(backend), transcriptLanguageOption(language), extension),
})
sweepTranscriptionAudio(tmpdir())
sweepAgentScratch({ tempDir: tmpdir() })

// dir-create and diagnostics-export-owner stay pinned in this file. The app handlers call these.
async function makeDirectory(directory: string) {
  await mkdir(directory, { recursive: true })
}

function saveDiagnosticBundle(diagnosticExportPath: string, text: string, options: { mode: number; preserveMode: boolean; createParents: boolean }) {
  return writeFileAtomic(diagnosticExportPath, text, options)
}

registerAppIpc(ipcMain, {
  globalShortcutStatus: () => globalShortcutStatus,
  showOpenDialogWithParent,
  showSaveDialogWithParent,
  importReadRoots,
  evalConfigDirectory,
  makeDirectory,
  grantWritableStandaloneFile,
  appSettingsStore,
  readAppSettings,
  windowFromEvent,
  windowSessionIdForWindow,
  updateAppSettings,
  withRecentVault,
  windowSessionStore,
  installApplicationMenu,
  approveNewConnectOrigins,
  browserExtensionStatusFromSettings,
  browserClipPairingCode,
  browserClipServerPort,
  openBrowserExtensionInstallFlow,
  browserExtensionBrowserFromValue,
  openBrowserExtensionTarget,
  macShareExtensionStatus,
  openMacShareExtensionInstaller,
  openMacShareExtensionSettings,
  readCurrentGitBranch,
  deviceIdentityId: () => deviceIdentityId,
  windowIsActivelyFocused,
  notificationPrivacy,
  showSystemNotification,
  sendAppCommand,
  appCommandReadyWebContents,
  flushPendingAppCommands,
  consumeQueuedMacShares,
  macShareInbox,
  captureSelectionToInbox,
  assertTrustedVaultRoot,
  externalOpener,
  assertSenderVaultRoot,
  assertSenderReadableFilePath,
  cancelVaultBackup,
  gitRepoBackupStore,
  securityPostureProbe,
  flushAllRendererUnsavedData,
  flushAllWorkspaceGitCommits,
  saveDiagnosticBundle,
  componentRunning: mainComponentRunning,
  vaultMounts,
  recentVaultsFromSettings,
  appendPowerEventLog,
  restartPoutineApp,
  createWindow,
  appIsQuitting: () => appIsQuitting,
  lanSyncConfigured: () => lanSyncConfigured,
  lanSyncHasIdentity: () => {
    const identity = readRawSetting(readAppSettingsSync(), 'bluetoothDeviceIdentity') as { deviceId?: unknown } | undefined
    return typeof identity?.deviceId === 'string' && identity.deviceId !== ''
  },
  restartOllamaApp,
  requestLanSyncResponse,
  broadcastToWindows,
  serializeLanHelperCommand,
  sendLanSyncCommand,
  lanSyncPendingCommands,
  assertRendererSettingsPatch,
  assertAllowedSettingsVaultPath,
})
