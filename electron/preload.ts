import { contextBridge, ipcRenderer } from 'electron'
import { followAbort, withTimeout } from '../src/domain/errors'
import { installUnsavedFlushBridge } from '../src/platform/unsavedFlushBridge'
import type { VaultQueuedTextWriteCondition, VaultWriteAttribution } from '../src/services/vaultWritePrecondition'
import type { TrackerCredentialInput, TrackerRelayRequest } from '../src/services/trackerMirror/trackerRelayTypes'
import type { AppSettingsChange, AppSettingsEntriesChange } from '../src/platform/appSettingsChange'
import type { WindowComponentStates } from '../src/domain/componentStatus'
import type { NoticeEvent } from '../src/platform/noticeChannel'
import type { MainProcessError } from '../src/platform/mainProcessErrorTypes'
import type { TranscriptBackend, TranscriptLanguage, VaultChangeEvent } from '../src/domain/types'
import type { RunLeasePurpose } from '../src/domain/routineLease'
import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import type { NotificationKind } from '../src/domain/notificationContent'
import type { CapturedPage, CapturePagesRequest } from '../src/domain/ocrTypes'
import type { CaptureDockSide } from '../src/platform/captureIpcChannels'
import type { ConfirmDestructiveOptions } from '../src/platform/platformApiTypes'
import { backupVaultChannel, type IpcArgs, type IpcInvokeChannel, type IpcMessageChannel, type IpcResult, type VaultBatchIpcOp } from '../src/platform/ipcComposition'
import type { IpcEventArgs, IpcEventChannel } from '../src/platform/ipcEvents'
import type { GitHistoryPageRequest } from '../src/platform/gitPlatformTypes'
import type { BrowserExtensionBrowser } from '../src/platform/hostIntegrationTypes'
import type { InvariantViolation } from '../src/platform/devInvariantTypes'
import type { SyncCommand, SyncEvent } from '../src/app/syncBridge'
import type { HeldSyncDeletionDecision, SyncConflictDecision, SyncConflictEvent, UnrelatedSyncHistoryDecision } from '../src/platform/syncConflictTypes'
import type { ResetViewStateRequest, SaveWindowMountedVaultsRequest, SaveWindowTabLayoutRequest } from '../src/platform/windowSessionTypes'
import type { PermissionKind } from '../src/domain/permissions'
import type { SpeechHelperEventWire } from '../src/platform/nativeContracts.generated'
import type { AgentBridgeRequest, AgentBridgeResponse, AgentClaimPathsRequest, AgentEvent, AgentStartRequest, LocalModelRequest, CodingAgentApproveWriteCancel, CodingAgentApproveWriteRequest, CodingAgentApproveWriteResult, CodingAgentEvent, CodingAgentProviderId, CodingAgentStartRequest, CodingAgentToolRequest, CodingAgentToolResult, ProviderRelayEvent, ProviderRelayRequest } from '../src/platform/agentPlatformTypes'
import type { RunMcpServer } from '../src/domain/runMcpServers'
import type { LanBackgroundSyncStatus } from '../src/platform/lanBackgroundSyncTypes'
import type { ComponentFeature, ComponentSourceEcosystem, ComponentSourceSaveRequest, OllamaModelPullProgressEvent, OllamaModelPullRequest } from '../src/platform/componentPlatformTypes'
import type { AgentRunLogEntry } from '../src/domain/agentRunLog'
import type { BrowserPanelHostState } from '../src/platform/browserPanelTypes'
import { hostPlatform } from './platform/host'

const rendererFlushTimeoutMs = 10_000

/**
 * The one invoke path (R14, D#3). A rejection passes through untouched: contextBridge would strip
 * any field set on it here, so main encodes code, name and channel into the message and the page
 * decodes them (src/platform/ipcErrorTransport.ts, src/platform/ipcBridgeInstall.ts).
 */
// Electron's invoke is untyped. One cast gives it the channel table's arguments and result (W10b).
// The leading `{ op }` is not a channel argument: validateIpcArgs peels it. One id per invoke, decided here.
const invokeChannel = ipcRenderer.invoke as <C extends IpcInvokeChannel>(channel: C, envelope: { readonly op: string }, ...args: IpcArgs<C>) => Promise<IpcResult<C>>
const invokeIpc = <C extends IpcInvokeChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResult<C>> =>
  invokeChannel(channel, { op: crypto.randomUUID() }, ...args)
// X#8: the table's message channels; these and invokeIpc are the only ipcRenderer.invoke/send/sendSync calls.
const sendIpc = <C extends IpcMessageChannel>(channel: C, ...args: IpcArgs<C>): void => ipcRenderer.send(channel, ...args)
const sendSyncIpc = <C extends IpcMessageChannel>(channel: C, ...args: IpcArgs<C>): IpcResult<C> => ipcRenderer.sendSync(channel, ...args) as IpcResult<C>
// X#8 gap 3: the one way to listen for main's events (src/platform/ipcEvents.ts). A listener
// whose parameters disagree with the row's payload does not type-check; the answer unsubscribes.
const onIpcEvent = <C extends IpcEventChannel>(channel: C, listener: (event: Electron.IpcRendererEvent, ...args: IpcEventArgs<C>) => void): (() => void) => {
  const received = (event: Electron.IpcRendererEvent, ...args: unknown[]) => listener(event, ...(args as IpcEventArgs<C>))
  ipcRenderer.on(channel, received)
  return () => { ipcRenderer.removeListener(channel, received) }
}

// The index service's port for this window (main: connectWindowToIndexService). A MessagePort
// can't cross contextBridge, so it is handed to the page as a transferred port of a window
// message to this same window, on the app's own origin only. SEC-1: any frame in the page could
// post a look-alike message, so each one carries this load's secret, which the page gets only
// through contextBridge (`connectIndexService`'s answer) and checks with the message's source
// and origin (src/services/readModel/client/servicePortTransport.ts).
const indexServicePortSecret = crypto.randomUUID()
onIpcEvent('index-service:port', (event, info: { portId?: string; reconnect?: boolean } | undefined) => {
  window.postMessage({ type: 'poutine:index-service-port', portId: info?.portId ?? '', reconnect: info?.reconnect === true, secret: indexServicePortSecret }, '/', event.ports)
})

const rendererFlushBridge = installUnsavedFlushBridge({
  target: window,
  complete: (requestId, ok) => sendIpc('app:flush-unsaved-data-complete', requestId, ok),
  timeoutMs: rendererFlushTimeoutMs,
})
onIpcEvent('app:flush-unsaved-data', (_event, requestId: string, reason?: string) => rendererFlushBridge.request(requestId, reason))
onIpcEvent('app:quit-cancelled', () => rendererFlushBridge.quitCancelled())
// A document that starts during a quit (a reload) never got main's quit flush request.
void rendererFlushBridge.askQuitStarted(() => invokeIpc('app:quitStarted')) // askQuitStarted already absorbs a failed ask; nothing else here can fail

type VaultReplacedEvent = {
  root: string
  reason: 'backup-restore'
  backupPath?: string
}
const api = {
  // D4: the OS locale settings for the app locale (src/domain/appLocale.ts), read once at window creation.
  systemLocale: sendSyncIpc('app:system-locale'),
  systemMemoryBytes: (): number | null => {
    try {
      // getSystemMemoryInfo() reports KiB and is available in sandboxed preloads.
      const totalKiB = process.getSystemMemoryInfo().total
      return Number.isFinite(totalKiB) && totalKiB > 0 ? totalKiB * 1024 : null
    } catch {
      // best-effort: a memory reading that throws is unknown
      return null
    }
  },
  chooseVault: (options?: { initialPath?: string }) => invokeIpc('vault:choose', options),
  // Desktop: the chooser only picks a folder (and trusts it); mounting it is the renderer's call.
  pickVaultFolder: () => invokeIpc('vault:choose'),
  defaultNewVaultLocation: () => invokeIpc('vault:defaultNewVaultLocation'),
  createVault: (request: { location: 'default' | 'choose' }) =>
    invokeIpc('vault:create', request),
  openSharedVault: (request: { remoteUrl: string; username?: string; token?: string }) => invokeIpc('vault:openShared', request),
  pickSourceFile: () => invokeIpc('app:chooseSourceFile'),
  chooseEvalFile: (root: string, kind?: 'test-gen' | 'pairs' | 'eval' | 'model-comparison') =>
    invokeIpc('vault:chooseEvalFile', root, kind),
  chooseEvalConfigFile: (kind: 'test-gen' | 'eval') =>
    invokeIpc('app:chooseEvalConfigFile', kind),
  chooseEvalConfigSaveFile: (kind: 'test-gen' | 'eval', defaultName?: string) =>
    invokeIpc('app:chooseEvalConfigSaveFile', kind, defaultName),
  listFiles: (root: string) =>
    invokeIpc('vault:listFiles', root),
  listDirectory: (root: string, path: string) =>
    invokeIpc('vault:listDirectory', root, path),
  listMarkdown: (root: string) =>
    invokeIpc('vault:listMarkdown', root),
  listChatFiles: (root: string) =>
    invokeIpc('vault:listChatFiles', root),
  listEvalFiles: (root: string) =>
    invokeIpc('vault:listEvalFiles', root),
  readFile: (path: string) => invokeIpc('vault:readFile', path),
  readFileIfPresent: (path: string) => invokeIpc('vault:readFileIfPresent', path),
  readFileTail: (path: string, maxBytes: number) =>
    invokeIpc('vault:readFileTail', path, maxBytes),
  readBinaryFile: (path: string) => invokeIpc('vault:readBinaryFile', path),
  fileExists: (path: string) => invokeIpc('vault:fileExists', path),
  writeFile: (path: string, content: string) =>
    invokeIpc('vault:writeFile', path, content),
  writeFileIfUnchanged: (path: string, content: string, expectedRevision: string | null) =>
    invokeIpc('vault:writeFileIfUnchanged', path, content, expectedRevision),
  // One job of the vault's write queue in main (STORE-9).
  queueVaultTextWrite: (path: string, content: string, condition?: VaultQueuedTextWriteCondition, attribution?: VaultWriteAttribution) =>
    invokeIpc('vault:queueTextWrite', path, content, condition ?? {}, attribution ?? {}),
  appendFile: (path: string, content: string) =>
    invokeIpc('vault:appendFile', path, content),
  acquireRoutineLease: (root: string, vaultId?: string, purpose?: RunLeasePurpose) => invokeIpc('scheduler:acquireLease', root, vaultId, purpose),
  releaseRoutineLease: (root: string, vaultId?: string, purpose?: RunLeasePurpose) => invokeIpc('scheduler:releaseLease', root, vaultId, purpose),
  writeBinaryFile: (path: string, bytes: Uint8Array, attribution?: VaultWriteAttribution) =>
    invokeIpc('vault:writeBinaryFile', path, bytes, attribution ?? {}),
  deleteFile: (path: string, attribution?: VaultWriteAttribution) => invokeIpc('vault:deleteFile', path, attribution ?? {}),
  fileBatch: (root: string, ops: VaultBatchIpcOp[]) => invokeIpc('vault:fileBatch', root, ops),
  pathExists: (path: string) => invokeIpc('vault:pathExists', path),
  moveFile: (fromPath: string, toPath: string) =>
    invokeIpc('vault:moveFile', fromPath, toPath),
  moveFileIfPresent: (fromPath: string, toPath: string) => invokeIpc('vault:moveFileIfPresent', fromPath, toPath),
  keepChatsLocal: (root: string) => invokeIpc('vault:keepChatsLocal', root),
  vaultHistoryHasChats: (root: string) => invokeIpc('vault:historyHasChats', root),
  flushVaultGitCommits: (root: string) =>
    invokeIpc('vault:flushGitCommits', root),
  vaultCommitHealth: (root: string) => invokeIpc('vault:commitHealth', root),
  retryVaultCommits: (root: string) => invokeIpc('vault:retryCommits', root),
  gitHistory: (root: string, request?: GitHistoryPageRequest) =>
    invokeIpc('vault:gitHistory', root, request),
  objectGitHistory: (root: string, path: string, request?: GitHistoryPageRequest) =>
    invokeIpc('vault:objectGitHistory', root, path, request),
  objectGitVersion: (root: string, path: string, revision: string) =>
    invokeIpc('vault:objectGitVersion', root, path, revision),
  /** CW1: a warning message box in main; true only when the user chose the action's own button. */
  confirmDestructive: (options: ConfirmDestructiveOptions) =>
    invokeIpc('app:confirmDestructive', options),
  objectGitRestoreStatus: (root: string, path: string) =>
    invokeIpc('vault:objectGitRestoreStatus', root, path),
  restoreObjectGitVersion: (root: string, path: string, revision: string) =>
    invokeIpc('vault:restoreObjectGitVersion', root, path, revision),
  // The device index service (READ-6), the desktop's only index: this window's MessagePort
  // into it arrives as a `poutine:index-service-port` window message (above); a vault's
  // readiness (built and caught up, or refused as a copy), read-your-writes, the explicit
  // rebuild, and the copied-vault answer.
  connectIndexService: async () => ({
    ...(await invokeIpc('index-service:connect')),
    secret: indexServicePortSecret,
  }),
  indexServiceVaultReady: (root: string) =>
    invokeIpc('index-service:vaultReady', root),
  indexServiceIndexed: (root: string) =>
    invokeIpc('index-service:indexed', root),
  rebuildVaultInIndexService: (root: string) =>
    invokeIpc('index-service:rebuildVault', root),
  indexedCopyOriginal: (vaultId: string, root: string) =>
    invokeIpc('vault:indexedCopyOriginal', vaultId, root),
  appendVaultLog: (root: string, entries: Array<Record<string, unknown>>) =>
    invokeIpc('vault:appendLog', root, entries),
  trustKnownVault: (root: string) => invokeIpc('vault:trust-known', root),
  watchVault: (root: string) => invokeIpc('vault:watch', root),
  unwatchVault: (root: string) => invokeIpc('vault:unwatch', root),
  onVaultChanged: (callback: (root: string, change?: VaultChangeEvent | VaultChangeEvent[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, root: string, change?: VaultChangeEvent | VaultChangeEvent[]) => callback(root, change)
    return onIpcEvent('vault:changed', listener)
  },
  onVaultReplaced: (callback: (event: VaultReplacedEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: VaultReplacedEvent) => callback(event)
    return onIpcEvent('vault:replaced', listener)
  },
  onVaultCommitted: (callback: (root: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, root: string) => callback(root)
    return onIpcEvent('vault:committed', listener)
  },
  onPowerEvent: (callback: (event: { type: 'suspend' | 'resume'; at: string; suspendedAt?: string | null }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: { type: 'suspend' | 'resume'; at: string; suspendedAt?: string | null }) => callback(value)
    return onIpcEvent('app:power-event', listener)
  },
  openPermissionSettings: (permission: PermissionKind) =>
    invokeIpc('permissions:openSettings', permission),
  capturePages: (request: CapturePagesRequest) =>
    invokeIpc('capture:pages', request),
  normalizePageImage: (bytes: Uint8Array, mimeType: string) =>
    invokeIpc('capture:normalizePage', bytes, mimeType),
  rerunPageOcr: (root: string, sourceId: string, pageId: string, engine: 'apple-vision' | 'ollama') =>
    invokeIpc('capture:rerunPageOcr', root, sourceId, pageId, engine),
  finishCapture: (pages: CapturedPage[]) =>
    invokeIpc('capture:finish', pages),
  cancelCapture: () =>
    invokeIpc('capture:cancel'),
  dockCaptureWindow: (side: CaptureDockSide) =>
    invokeIpc('capture:dock', side),
  checkBiometricAvailability: () =>
    invokeIpc('biometric:check'),
  authenticateWithBiometrics: (options?: { prompt?: string }) =>
    invokeIpc('biometric:authenticate', options),
  // Purpose-scoped secret channels: status/save/delete only, never a read.
  providerKeyStatus: () =>
    invokeIpc('secrets:providerKeyStatus'),
  setProviderKey: (provider: string, value: string) =>
    invokeIpc('secrets:setProviderKey', provider, value),
  deleteProviderKey: (provider: string) =>
    invokeIpc('secrets:deleteProviderKey', provider),
  testProviderKey: (provider: string) =>
    invokeIpc('ai:providerKeyTest', provider),
  remoteSyncTokenStatus: (vaultKey: string) =>
    invokeIpc('secrets:remoteSyncTokenStatus', vaultKey),
  setRemoteSyncToken: (vaultKey: string, token: string, remoteUrl?: string) =>
    invokeIpc('secrets:setRemoteSyncToken', vaultKey, token, remoteUrl),
  deleteRemoteSyncToken: (vaultKey: string) =>
    invokeIpc('secrets:deleteRemoteSyncToken', vaultKey),
  // People directory (H2): token status/save/delete (never a read) + lookups run in main.
  peopleDirectoryTokenStatus: (vaultKey: string) =>
    invokeIpc('peopleDirectory:tokenStatus', vaultKey),
  setPeopleDirectoryToken: (request: { vaultKey: string; vaultRoot: string; origin: string; token: string }) =>
    invokeIpc('peopleDirectory:setToken', { vaultKey: request.vaultKey, vaultRoot: request.vaultRoot, token: request.token }),
  deletePeopleDirectoryToken: (vaultKey: string) =>
    invokeIpc('peopleDirectory:deleteToken', vaultKey),
  fetchRemoteImage: (url: string) => invokeIpc('remoteImage:fetch', url),
  peopleDirectoryLookup: (request: { vaultKey: string; vaultRoot: string; email: string }) =>
    invokeIpc('peopleDirectory:lookup', { vaultKey: request.vaultKey, vaultRoot: request.vaultRoot, email: request.email }),
  // Tracker mirror (J1): per-device tracker tokens (status/save/delete only)
  // and site-relative requests that main signs (electron/trackerRelay.ts).
  trackerCredentialStatus: (connectionId: string) =>
    invokeIpc('tracker:credentialStatus', connectionId),
  setTrackerCredential: (connectionId: string, input: TrackerCredentialInput) =>
    invokeIpc('tracker:setCredential', connectionId, input),
  deleteTrackerCredential: (connectionId: string) =>
    invokeIpc('tracker:deleteCredential', connectionId),
  trackerRequest: (connectionId: string, request: TrackerRelayRequest) =>
    invokeIpc('tracker:request', connectionId, request),
  // Learn listening mode: hold powerSaveBlocker('prevent-app-suspension') while a walk plays.
  setListeningKeepAwake: (active: boolean) =>
    invokeIpc('learn:listening-keep-awake', active),
  // A page image read by Apple Vision, and a photographed page straightened, in the same helper.
  recognizePage: (bytes: Uint8Array) => invokeIpc('speech:recognizePage', bytes),
  correctDocumentImage: (bytes: Uint8Array) => invokeIpc('speech:correctDocument', bytes),
  // E2: long-running Mac speech helper (SpeechAnalyzer), fed 16 kHz PCM.
  speechHelper: {
    start: (options: { id: string; language?: string; partials?: boolean }) =>
      invokeIpc('speech:start', options),
    pushPcm: (id: string, bytes: Uint8Array) => sendIpc('speech:pcm', id, bytes),
    stop: (id: string) => invokeIpc('speech:stop', id),
    cancel: (id: string) => invokeIpc('speech:cancel', id),
    availability: (language?: string) =>
      invokeIpc('speech:availability', language),
    prepare: (options: { language?: string; consentToSystemDownload?: boolean; progressId?: string }) =>
      invokeIpc('speech:prepare', options),
    onEvent: (callback: (event: SpeechHelperEventWire) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: SpeechHelperEventWire) => callback(payload)
      return onIpcEvent('speech:event', listener)
    },
  },
  // Debug-only invariant monitors in main (electron/devInvariants.ts); disabled in packaged apps.
  invariantMonitors: {
    enabled: sendSyncIpc('invariants:enabled') === true,
    settle: () => invokeIpc('invariants:settle'),
    onViolation: (callback: (violation: InvariantViolation) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, violation: InvariantViolation) => callback(violation)
      return onIpcEvent('invariants:violation', listener)
    },
  },
  // E3: Apple Foundation Models over the same long-running helper (macOS 26).
  appleFoundationModels: {
    availability: () => invokeIpc('appleFm:availability'),
    respond: (options: { prompt: string }) =>
      invokeIpc('appleFm:generate', { id: `apple-fm-respond-${globalThis.crypto.randomUUID()}`, prompt: options.prompt }),
    generate: async (
      options: { id: string; prompt: string; instructions?: string; temperature?: number; maxTokens?: number },
      onToken: (text: string) => void,
    ) => {
      // Tokens and `end` share one event channel; the invoke reply can
      // overtake them, so resolve only after `end` (or a short grace period).
      let endReceived: () => void = () => undefined
      const ended = new Promise<void>((resolve) => { endReceived = resolve })
      const listener = (_event: Electron.IpcRendererEvent, payload: { id?: string; kind?: string; text?: string }) => {
        if (payload?.id !== options.id) return
        if (payload.kind === 'token' && typeof payload.text === 'string') onToken(payload.text)
        if (payload.kind === 'end') endReceived()
      }
      const off = onIpcEvent('appleFm:event', listener)
      try {
        const settled = (invokeIpc('appleFm:generate', options))
        const grace = withTimeout(undefined, 2_000)
        const afterSettle = () => new Promise<void>((resolve) => {
          const followed = followAbort(grace, () => resolve())
          void (async () => {
            await ended
            followed.stop()
            resolve()
          })()
        })
        await Promise.allSettled([settled])
        await afterSettle()
        return await settled
      } finally {
        off()
      }
    },
    cancel: (id: string) => invokeIpc('appleFm:cancel', id),
  },
  transcribeAudio: (bytes: Uint8Array, mimeType: string, options?: { backend?: TranscriptBackend; language?: TranscriptLanguage; requireOnDevice?: boolean; retryOwnerId?: string; retryId?: string }) =>
    invokeIpc('audio:transcribe', bytes, mimeType, options),
  // E2: "Retry transcription" for failed transcript chunks (audio kept in temp ≤ 7 days).
  failedTranscriptions: (ownerId: string) =>
    invokeIpc('audio:failedTranscriptions', ownerId),
  retryTranscription: (retryId: string) =>
    invokeIpc('audio:retryTranscription', retryId),
  discardFailedTranscription: (retryId: string) =>
    invokeIpc('audio:discardFailedTranscription', retryId),
  readDocs: () => invokeIpc('app:readDocs'),
  readGitBranch: () => invokeIpc('app:readGitBranch'),
  deviceIdentity: () => invokeIpc('app:deviceIdentity'),
  gitPrerequisite: () => invokeIpc('app:gitPrerequisite'),
  installCommandLineTools: () => invokeIpc('app:installCommandLineTools'),
  readAppSettings: () => invokeIpc('app:readSettings'),
  appSettingsRecovery: () => invokeIpc('app:settingsRecovery'),
  onNotice: (callback: (event: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: NoticeEvent) => callback(event)
    return onIpcEvent('app:notice', listener)
  },
  onMainProcessError: (callback: (error: MainProcessError) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, error: MainProcessError) => callback(error)
    return onIpcEvent('diagnostics:mainProcessError', listener)
  },
  writeAppSettings: (patch: Record<string, unknown>) =>
    invokeIpc('app:writeSettings', patch, {
      keys: Object.keys(patch ?? {}),
      stack: new Error('writeAppSettings caller').stack,
    }),
  writeAppSettingsEntries: (key: string, change: AppSettingsEntriesChange) =>
    invokeIpc('app:writeSettingsEntries', key, change, {
      keys: [key],
      stack: new Error('writeAppSettingsEntries caller').stack,
    }),
  onAppSettingsChanged: (callback: (change: AppSettingsChange) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: AppSettingsChange) => callback(change)
    return onIpcEvent('app:settingsChanged', listener)
  },
  saveWindowTabLayout: (request: SaveWindowTabLayoutRequest) =>
    invokeIpc('window-session:save-tab-layout', request),
  saveWindowMountedVaults: (request: SaveWindowMountedVaultsRequest) =>
    invokeIpc('window-session:save-mounted-vaults', request),
  resetViewState: (options: ResetViewStateRequest) =>
    invokeIpc('app:resetViewState', options),
  browserExtensionStatus: () =>
    invokeIpc('app:browserExtensionStatus'),
  browserClipPairingCode: () =>
    invokeIpc('app:browserClipPairingCode'),
  openBrowserExtensionInstaller: (browser: BrowserExtensionBrowser) =>
    invokeIpc('app:openBrowserExtensionInstaller', browser),
  openBrowserExtensionTarget: (browser: BrowserExtensionBrowser) =>
    invokeIpc('app:openBrowserExtensionTarget', browser),
  macShareExtensionStatus: () =>
    invokeIpc('app:macShareExtensionStatus'),
  openMacShareExtensionInstaller: () =>
    invokeIpc('app:openMacShareExtensionInstaller'),
  openMacShareExtensionTarget: () =>
    invokeIpc('app:openMacShareExtensionTarget'),
  requestNotificationPermission: () =>
    invokeIpc('app:requestNotificationPermission'),
  isFocused: () => invokeIpc('app:isFocused'),
  notify: (payload: { kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }) =>
    invokeIpc('app:notify', payload),
  reportLockState: (locked: boolean) => sendIpc('app:lock-state', locked),
  captureSelectionToInbox: () =>
    invokeIpc('app:captureSelectionToInbox'),
  acknowledgeShare: (shareId: string) =>
    invokeIpc('app:acknowledgeShare', shareId),
  revealVault: (root: string) => invokeIpc('app:revealVault', root),
  openVaultFileExternally: (root: string, relativePath: string) => invokeIpc('app:openVaultFileExternally', root, relativePath),
  revealVaultFile: (root: string, relativePath: string) => invokeIpc('app:revealVaultFile', root, relativePath),
  backupVault: (root: string) =>
    invokeIpc(backupVaultChannel, root),
  cancelBackupVault: () => invokeIpc('app:cancelBackupVault'),
  onBackupVaultProgress: (callback: (progress: { files: number; bytes: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: { files: number; bytes: number }) => callback(progress)
    return onIpcEvent('app:backupVaultProgress', listener)
  },
  backupVaultGitRepo: (root: string, options?: { password?: string }) =>
    invokeIpc('app:backupVaultGitRepo', root, options),
  gitRepoBackupStatus: (root: string, options?: { sinceHours?: number }) =>
    invokeIpc('app:gitRepoBackupStatus', root, options),
  listVaultGitRepoArchives: (root: string) =>
    invokeIpc('app:listVaultGitRepoArchives', root),
  extractVaultGitRepoArchive: (root: string, archivePath: string, options?: { password?: string }) =>
    invokeIpc('app:extractVaultGitRepoArchive', root, archivePath, options),
  restoreVaultGitRepoArchiveExtract: (root: string, extractPath: string, options?: { password?: string }) =>
    invokeIpc('app:restoreVaultGitRepoArchiveExtract', root, extractPath, options),
  restoreVaultGitRepoArchiveExtractFresh: (root: string, extractPath: string, options?: { password?: string }) =>
    invokeIpc('app:restoreVaultGitRepoArchiveExtractFresh', root, extractPath, options),
  deleteVaultGitRepoItem: (root: string, itemPath: string) =>
    invokeIpc('app:deleteVaultGitRepoItem', root, itemPath),
  openVaultGitRepoArchive: (root: string, archivePath: string) =>
    invokeIpc('app:openVaultGitRepoArchive', root, archivePath),
  globalShortcutStatus: () => invokeIpc('app:globalShortcutStatus'),
  securityPosture: () =>
    invokeIpc('app:securityPosture'),
  openFileVaultSettings: () =>
    invokeIpc('app:openFileVaultSettings'),
  pickBackupFolder: () =>
    invokeIpc('app:pickBackupFolder'),
  getBackupFolderInfo: () =>
    invokeIpc('app:getBackupFolderInfo'),
  clearCustomBackupFolder: () =>
    invokeIpc('app:clearCustomBackupFolder'),
  onBackupProgress: (callback: (data: { message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { message: string }) => callback(data)
    return onIpcEvent('backupProgress', listener)
  },
  onExtractProgress: (callback: (data: { message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { message: string }) => callback(data)
    return onIpcEvent('extractProgress', listener)
  },
  onRestoreProgress: (callback: (data: { message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { message: string }) => callback(data)
    return onIpcEvent('restoreProgress', listener)
  },
  cancelBackupOperation: () =>
    invokeIpc('app:cancelBackupOperation'),
  exportDiagnosticBundle: (root: string, windowStates?: WindowComponentStates) =>
    invokeIpc('app:exportDiagnosticBundle', root, windowStates),
  onAppCommand: (callback: (command: PoutineAppCommand) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, command: PoutineAppCommand) => callback(command)
    const off = onIpcEvent('app:command', listener)
    sendIpc('app:command-listener-ready')
    return off
  },
  /**
   * Sees app commands without claiming them: main delivers commands (a Mac share among them,
   * which the page then owns until it acknowledges it) once a page's `onAppCommand` listener
   * says it is ready, so an observer (the dev invariant monitors) must never send that signal.
   */
  observeAppCommands: (callback: (command: PoutineAppCommand) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, command: PoutineAppCommand) => callback(command)
    return onIpcEvent('app:command', listener)
  },
  setEditUndoMenu: (state: { editableFocused: boolean; undoLabel: string; redoLabel: string; canUndo: boolean; canRedo: boolean }) => {
    sendIpc('edit-undo-menu', state)
  },
  appendPowerLog: (entry: Record<string, unknown>) =>
    invokeIpc('app:appendPowerLog', entry),
  appendMainLog: (entry: { category: string; event: string; details?: Record<string, unknown> }) =>
    invokeIpc('app:appendMainLog', entry),
  reopenApp: () => invokeIpc('app:reopen'),
  newWindow: () => invokeIpc('app:newWindow'),
  isAlwaysOnTop: () => invokeIpc('app:isAlwaysOnTop'),
  setAlwaysOnTop: (pinned: boolean) => invokeIpc('app:setAlwaysOnTop', pinned),
  isWindowFullScreen: () => invokeIpc('app:isWindowFullScreen'),
  onWindowFullScreenChanged: (callback: (fullScreen: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, fullScreen: boolean) => callback(fullScreen)
    return onIpcEvent('app:window-fullscreen-changed', listener)
  },
  restartOllama: () => invokeIpc('app:restartOllama'),
  mlx: {
    ensureServer: (model: string) => invokeIpc('mlx:ensureServer', model),
    releaseServer: (leaseId: string) => invokeIpc('mlx:releaseServer', leaseId),
    probe: () => invokeIpc('mlx:probe'),
  },
  // LAN (Wi-Fi / hotspot) sync — command/event protocol over a TCP transport + IPC channel.
  // Desktop device info for the sync identity (real machine name, not generic "Mac").
  getBluetoothDeviceInfo: () =>
    invokeIpc('app:getDeviceInfo'),
  // Configure the helper's launch identity (device/repo id) before sync; the helper
  // owns its private keys but takes these app-level values as launch arguments.
  // Coding agents — the main process drives the official SDK with the vault
  // as cwd and streams lines back per request id. Tool calls come back here.
  providerRequestStart: (request: ProviderRelayRequest) =>
    invokeIpc('ai:providerRequestStart', request),
  providerRequestAbort: (requestId: string) =>
    invokeIpc('ai:providerRequestAbort', requestId),
  onProviderEvent: (callback: (event: ProviderRelayEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, relayEvent: ProviderRelayEvent) => callback(relayEvent)
    return onIpcEvent('ai:providerEvent', listener)
  },
  localModelRequestStart: (request: LocalModelRequest) =>
    invokeIpc('ai:localModelRequestStart', request),
  localModelRequestAbort: (requestId: string) =>
    invokeIpc('ai:localModelRequestAbort', requestId),
  onLocalModelEvent: (callback: (event: ProviderRelayEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, relayEvent: ProviderRelayEvent) => callback(relayEvent)
    return onIpcEvent('ai:localModelEvent', listener)
  },
  codingAgentStart: (request: CodingAgentStartRequest) =>
    invokeIpc('coding-agent:start', request),
  codingAgentAbort: (requestId: string) =>
    invokeIpc('coding-agent:abort', requestId),
  codingAgentListModels: (provider: CodingAgentProviderId) =>
    invokeIpc('coding-agent:list-models', provider),
  onCodingAgentEvent: (callback: (event: CodingAgentEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: CodingAgentEvent) => callback(value)
    return onIpcEvent('coding-agent:event', listener)
  },
  onCodingAgentTool: (callback: (request: CodingAgentToolRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: CodingAgentToolRequest) => callback(value)
    return onIpcEvent('coding-agent:tool', listener)
  },
  codingAgentToolResult: (result: CodingAgentToolResult) =>
    invokeIpc('coding-agent:tool-result', result),
  onCodingAgentApproveWrite: (callback: (request: CodingAgentApproveWriteRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: CodingAgentApproveWriteRequest) => callback(value)
    return onIpcEvent('coding-agent:approve-write', listener)
  },
  onCodingAgentApproveWriteCancel: (callback: (cancel: CodingAgentApproveWriteCancel) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: CodingAgentApproveWriteCancel) => callback(value)
    return onIpcEvent('coding-agent:approve-write-cancel', listener)
  },
  codingAgentApproveWriteResult: (result: CodingAgentApproveWriteResult) =>
    invokeIpc('coding-agent:approve-write-result', result),
  setRunMcpServers: (servers: RunMcpServer[]) =>
    invokeIpc('coding-agent:set-mcp-servers', servers),
  runMcpServerCredentials: (name: string) =>
    invokeIpc('coding-agent:mcp-server-credentials', name),
  saveRunMcpServerHeader: (name: string, header: string, value: string) =>
    invokeIpc('coding-agent:save-mcp-server-header', name, header, value),
  signInRunMcpServer: (name: string, clientId?: string) =>
    invokeIpc('coding-agent:sign-in-mcp-server', name, clientId),
  forgetRunMcpServerCredentials: (name: string) =>
    invokeIpc('coding-agent:forget-mcp-server-credentials', name),
  codingAgentSignInStatus: () =>
    invokeIpc('coding-agent:sign-in-status'),
  codingAgentSignIn: (agent: 'claude-code' | 'copilot' | 'codex') =>
    invokeIpc('coding-agent:sign-in', agent),
  codingAgentSignInCode: (code: string) =>
    invokeIpc('coding-agent:sign-in-code', code),
  codingAgentCancelSignIn: () =>
    invokeIpc('coding-agent:cancel-sign-in'),
  codingAgentSaveSignInToken: (agent: 'claude-code' | 'copilot', token: string) =>
    invokeIpc('coding-agent:save-sign-in-token', agent, token),
  codingAgentSignOut: (agent: 'claude-code' | 'copilot' | 'codex') =>
    invokeIpc('coding-agent:sign-out', agent),
  // Sandboxed Python agent provider — the main process runs the sidecar in the
  // Seatbelt sandbox (electron/sandboxAgentHost.ts); workspace access and model
  // calls are bridged back to the renderer.
  agentStart: (request: AgentStartRequest) =>
    invokeIpc('agent:start', request),
  agentAbort: (requestId: string) =>
    invokeIpc('agent:abort', requestId),
  // L2 "Syncing while devices sleep" (electron/lanBackgroundSync.ts): power policy,
  // silent-push setup (the .p8 is picked and read in main; no key or token comes back),
  // sleep-proxy check and open-at-login.
  lanBackgroundSyncStatus: () =>
    invokeIpc('lanBackgroundSync:status'),
  lanBackgroundSyncSettingsStatus: () =>
    invokeIpc('lanBackgroundSync:settingsStatus'),
  setLanStayAwakeOnPower: (enabled: boolean) =>
    invokeIpc('lanBackgroundSync:setStayAwakeOnPower', enabled),
  setLanOpenAtLogin: (enabled: boolean) =>
    invokeIpc('lanBackgroundSync:setOpenAtLogin', enabled),
  importApnsKey: (ids: { keyId: string; teamId: string }) =>
    invokeIpc('lanBackgroundSync:importApnsKey', ids),
  removeApnsKey: () =>
    invokeIpc('lanBackgroundSync:removeApnsKey'),
  testApnsPush: (deviceId: string) =>
    invokeIpc('lanBackgroundSync:testPush', deviceId),
  checkSleepProxy: () =>
    invokeIpc('lanBackgroundSync:checkSleepProxy'),
  onLanBackgroundSyncStatus: (callback: (status: LanBackgroundSyncStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: LanBackgroundSyncStatus) => callback(value)
    return onIpcEvent('lanBackgroundSync:status-changed', listener)
  },
  agentRuntimeStatus: () =>
    invokeIpc('agent:runtime-status'),
  ollamaModelPull: (request: OllamaModelPullRequest) =>
    invokeIpc('components:ollama-pull', request),
  ollamaModelPullCancel: (requestId: string) => invokeIpc('components:ollama-pull-cancel', requestId),
  ollamaModelHuggingFaceSource: () =>
    invokeIpc('components:ollama-huggingface-source'),
  componentFeatureStatus: (feature: ComponentFeature) =>
    invokeIpc('components:feature-status', feature),
  componentsPaneStatus: () => invokeIpc('components:pane-status'),
  componentsInstall: (ids: string[]) => invokeIpc('components:install', ids),
  componentsCancel: (id: string) => invokeIpc('components:cancel', id),
  componentsCancelAll: () => invokeIpc('components:cancel-all'),
  componentsRemove: (id: string) => invokeIpc('components:remove', id),
  componentsVerify: (id: string) => invokeIpc('components:verify', id),
  componentsCheckAgain: () => invokeIpc('components:check-again'),
  componentsShowInFinder: (id: string) => invokeIpc('components:show-in-finder', id),
  componentSourcesStatus: () => invokeIpc('components:sources-status'),
  componentSourceSave: (request: ComponentSourceSaveRequest) =>
    invokeIpc('components:sources-save', request),
  componentSourceTest: (ecosystem: ComponentSourceEcosystem) =>
    invokeIpc('components:sources-test', ecosystem),
  onComponentsChanged: (callback: () => void) => {
    const listener = () => callback()
    return onIpcEvent('components:changed', listener)
  },
  onOllamaModelPullProgress: (callback: (event: OllamaModelPullProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: OllamaModelPullProgressEvent) => callback(value)
    return onIpcEvent('components:ollama-pull-progress', listener)
  },
  onAgentBridgeCancel: (callback: (event: { requestId: string; callId?: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: { requestId: string; callId?: number }) => callback(value)
    return onIpcEvent('agent:bridge-cancel', listener)
  },
  onAgentEvent: (callback: (event: AgentEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: AgentEvent) => callback(value)
    return onIpcEvent('agent:event', listener)
  },
  onAgentBridgeRequest: (callback: (request: AgentBridgeRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: AgentBridgeRequest) => callback(value)
    return onIpcEvent('agent:bridge-request', listener)
  },
  agentBridgeRespond: (response: AgentBridgeResponse) => {
    sendIpc('agent:bridge-response', response)
    return Promise.resolve({ ok: true })
  },
  // A2: per-run commit scope, run log and revert (electron/agentRunServices.ts).
  agentClaimPaths: (request: AgentClaimPathsRequest) =>
    invokeIpc('agent:claim-paths', request),
  agentFinishRun: (requestId: string) =>
    invokeIpc('agent:finish-run', requestId),
  agentRunLog: (root: string) =>
    invokeIpc('agent:run-log', root),
  onBrowserReclipped: (callback: (event: { noteId: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: { noteId: string }) => callback(value)
    return onIpcEvent('browser:reclipped', listener)
  },
  onAgentRunLogged: (callback: (event: { root: string; entry: AgentRunLogEntry }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: { root: string; entry: AgentRunLogEntry }) => callback(value)
    return onIpcEvent('agent:run-logged', listener)
  },
  agentRevertRun: (root: string, revision: string, options?: { dryRun?: boolean }) =>
    invokeIpc('agent:revert-run', root, revision, { dryRun: options?.dryRun === true }),
  // In-app browser panels (docs/in-app-browser-design.md). The page itself is
  // a main-process WebContentsView; these calls manage it per panel id.
  browserEnsure: (panelId: string, initialUrl?: string) =>
    invokeIpc('browser:ensure', panelId, initialUrl),
  browserNavigate: (panelId: string, url: string) =>
    invokeIpc('browser:navigate', panelId, url),
  browserGoBack: (panelId: string) => invokeIpc('browser:go-back', panelId),
  browserGoForward: (panelId: string) => invokeIpc('browser:go-forward', panelId),
  browserReload: (panelId: string) => invokeIpc('browser:reload', panelId),
  browserFind: (panelId: string, query: string, backwards: boolean) => invokeIpc('browser:find', panelId, query, backwards),
  browserStopFind: (panelId: string) => invokeIpc('browser:stop-find', panelId),
  browserStop: (panelId: string) => invokeIpc('browser:stop', panelId),
  browserSetBounds: (panelId: string, rect: { x: number; y: number; width: number; height: number }) =>
    invokeIpc('browser:set-bounds', panelId, rect),
  browserSetVisible: (panelId: string, visible: boolean) =>
    invokeIpc('browser:set-visible', panelId, visible),
  browserDestroy: (panelId: string) => invokeIpc('browser:destroy', panelId),
  browserClip: (panelId: string, options?: { vaultId?: string }) =>
    invokeIpc('browser:clip', panelId, options),
  browserHistorySearch: (query: string, limit?: number) =>
    invokeIpc('browser:history-search', query, limit),
  browserHistoryClear: () => invokeIpc('browser:history-clear'),
  onBrowserPageEvent: (callback: (state: BrowserPanelHostState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: BrowserPanelHostState) => callback(value)
    return onIpcEvent('browser:event', listener)
  },
  /** ⌘L typed in a browser panel's page (SM2): that panel focuses its address field. */
  onBrowserFocusAddress: (callback: (panelId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, panelId: string) => callback(panelId)
    return onIpcEvent('browser:focus-address', listener)
  },
  lanSyncConfigure: (config: { deviceId?: string; deviceName?: string; repoPath?: string }) =>
    invokeIpc('app:lanSyncConfigure', config),
  lanSyncMountRepo: (root: string) =>
    invokeIpc('app:lanSyncMountRepo', root),
  lanSyncUnmountRepo: (root: string) =>
    invokeIpc('app:lanSyncUnmountRepo', root),
  lanSyncForgetRepo: (root: string) =>
    invokeIpc('app:lanSyncForgetRepo', root),
  lanSyncCommand: (command: SyncCommand) =>
    // `advertise` resolves with the QR pairing invitation (main hands it only to this window).
    invokeIpc('app:lanSyncCommand', command),
  // The helper owns the private keys; this returns the PUBLIC identity so the renderer
  // can populate/repair its device identity (used by deviceIdentityStore().getPublicKey).
  getBluetoothDevicePublicKey: () =>
    invokeIpc('app:lanSyncGetIdentity'),
  // Paired devices from the helper's persisted trust store, so the desktop shows paired
  // devices (and their connection state) — parity with iOS. Returns the same shape as
  // CapacitorPlatformApi.listBluetoothPairedDevices (an array).
  listBluetoothPairedDevices: () =>
    invokeIpc('app:lanSyncListPairedDevices'),
  // "Clear LAN data" — drop the helper's trust store (parity with iOS).
  clearBluetoothPairedDevices: () =>
    invokeIpc('app:lanSyncClearPairedDevices'),
  onLanSyncEvent: (callback: (event: SyncEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: SyncEvent) => callback(value)
    return onIpcEvent('lan-sync:event', listener)
  },
  // Sync-conflict inbox surface — parity with iOS (CapacitorPlatformApi). The shared
  // syncConflictStore() reads these straight off window.poutine; the helper does the
  // actual work via the shared ConflictResolutionService. Every call names its vault
  // (`root`: one this window mounted).
  listSyncConflicts: (options: { root: string }) =>
    invokeIpc('app:listSyncConflicts', options),
  resolveHeldSyncDeletion: (options: { root: string; id: string; decision: HeldSyncDeletionDecision }) =>
    invokeIpc('app:resolveHeldSyncDeletion', options),
  resolveUnrelatedSyncHistory: (options: { root: string; id: string; decision: UnrelatedSyncHistoryDecision }) =>
    invokeIpc('app:resolveUnrelatedSyncHistory', options),
  resolveSyncConflict: (options: { root: string; id: string; decision: SyncConflictDecision }) =>
    invokeIpc('app:resolveSyncConflict', options),
  resolveSyncConflictGroup: (options: { root: string; resolutions: Array<{ id: string; decision: SyncConflictDecision; value?: string }> }) =>
    invokeIpc('app:resolveSyncConflictGroup', options),
  promoteSyncConflictCopy: (options: { root: string; id: string }) =>
    invokeIpc('app:promoteSyncConflictCopy', options),
  discardSyncConflictCopy: (options: { root: string; id: string }) =>
    invokeIpc('app:discardSyncConflictCopy', options),
  onSyncConflictEvent: (callback: (event: SyncConflictEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: SyncEvent) => {
      if (value.kind !== 'sync_conflict_resolved' && value.kind !== 'sync_conflict_updated') return
      if (!value.conflictId) return
      callback({
        id: value.conflictId,
        ...(value.conflictDecision ? { decision: value.conflictDecision as SyncConflictDecision } : {}),
        ...(value.objectPath ? { objectPath: value.objectPath } : {}),
        ...(value.repoPath ? { root: value.repoPath } : {}),
      })
    }
    return onIpcEvent('lan-sync:event', listener)
  },
  // macOS only (SEC-3): the Learn kernel is CPython in the no-network sandbox helper.
  // iOS keeps the in-renderer worker. Desktop Electron does not fall back to Pyodide.
  // This bridge is how the Mac client finds the helper.
  ...(hostPlatform() === 'darwin' ? {
    /** SM15: set the current object drag's file. Sync so startDrag runs inside dragstart. */
    dragObjectFile: (request: { root: string; kind: string; id: string }) => {
      sendSyncIpc('object:drag-out', request)
    },
    /** NF13: Share, Print, Save as PDF or Export as Markdown. The path is chosen in main. */
    exportNote: (request: { action: 'share' | 'print' | 'pdf' | 'markdown'; text: string; fileName: string }) =>
      invokeIpc('note:export', request),
    learnKernel: {
      start: () => invokeIpc('learn-kernel:start'),
      send: (message: unknown) => { sendIpc('learn-kernel:send', message) },
      stop: () => invokeIpc('learn-kernel:stop'),
      onMessage: (callback: (message: unknown) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, value: unknown) => callback(value)
        return onIpcEvent('learn-kernel:message', listener)
      },
    },
  } : {}),
}

// The page reads it as window.poutine, with rejections decoded (src/platform/ipcBridgeInstall.ts).
contextBridge.exposeInMainWorld('poutineBridge', api)
