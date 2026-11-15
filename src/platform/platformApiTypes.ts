import type { CloudDeletionQuestion } from '../domain/appNotices'
import type { NetworkReachability } from '../domain/networkReachability'
import type { CapturedPage, CapturePagesResult } from '../domain/ocrTypes'
import type { CaptureRequest } from './captureIpcChannels'
import type { MainProcessError } from './mainProcessErrorTypes'
import type { IpcMethod, IpcSendMethod } from './ipcChannels'
/**
 * PlatformApi — the capability surface bridging the web layer to the host
 * platform (Electron on Mac, Capacitor plugins on iOS).
 *
 * All service files import `platformApi` from this module instead of reaching
 * for `window.poutine` directly. At boot, main.tsx calls `initPlatformApi`
 * with the Electron bridge; for Capacitor a CapacitorPlatformApi implementation
 * will be passed instead.
 *
 * One bridge type. CorePlatformApi is what every host implements. Each other
 * group is a platform-capabilities.yaml key: a host whose row has the
 * capability implements that group. Anything a host may omit stays optional
 * on PlatformApi (Partial), including desktop-only methods the table does not name.
 *
 * The types the methods take and return live in per-domain modules beside this
 * file (gitPlatformTypes, agentPlatformTypes, syncConflictTypes, ...); import them
 * from there. This contract imports nothing from src/app (.dependency-cruiser.cjs).
 */
import type { AppSettingsChange, AppSettingsEntriesChange } from './appSettingsChange'
import type { HomeArrivalState, LanBackgroundSyncStatus } from './lanBackgroundSyncTypes'
import type { PoutineLanSyncPairingInvitation, SyncErrorClass } from './nativeContracts.generated'
import type { SyncCommand as LanSyncCommand, SyncEvent as LanSyncEvent, SyncDeviceInfo } from './syncBridgeTypes'
import type { AgentRunLogEntry } from '../domain/agentRunLog'
import type { PeopleDirectoryLookupRequest, PeopleDirectoryLookupResponse } from '../domain/peopleDirectoryWire'
import type { VaultChangeEvent } from '../domain/types'
import type { ServicePortLike } from '../services/readModel/client/indexWireProtocol'
import type { VaultQueuedTextWriteCondition, VaultQueuedTextWriteResult, VaultWriteAttribution } from '../services/vaultWritePrecondition'
import type { OllamaModelPullProgressEvent } from './componentPlatformTypes'
import type { AgentBridgeRequest, AgentBridgeResponse, AgentEvent, AgentRunRevertResult, CodingAgentApproveWriteCancel, CodingAgentApproveWriteRequest, CodingAgentEvent, CodingAgentToolRequest, ProviderRelayEvent } from './agentPlatformTypes'
import type { BrowserPanelHostState } from './browserPanelTypes'
import type { DesktopSpeechHelperBridge } from './desktopSpeechTypes'
import type { VaultArchiveOperationEvent } from './gitPlatformTypes'
import type { SyncConflictEvent } from './syncConflictTypes'
import type { PeopleDirectoryTokenRequest, PrimaryVaultChangedEvent, VaultReplacedEvent } from './vaultPlatformTypes'
import type { PlatformWindowIdentity } from './windowSessionTypes'
import type { PoutineAppCommand } from './appCommandTypes'
import type { InvariantViolation } from './devInvariantTypes'

/** A destructive confirm: the button names the action (`confirmTitle`, default "Delete").
 *  `choices` are extra answers (a merge's titles). `defaultChoice` is the one Return keeps. */
import type { SpeechAvailabilityReasonCode } from './nativeContracts.generated'
export type ConfirmDestructiveOptions = {
  title: string
  message: string
  confirmTitle?: string
  cancelTitle?: string
  choices?: readonly string[]
  defaultChoice?: number
}

export type ConfirmDestructiveResult = { confirmed: boolean; choice?: number }

/** What Edit ▸ Undo should do: a focused text field, or the delete stack's label (SM12). */
export type EditUndoMenuState = {
  editableFocused: boolean
  undoLabel: string
  redoLabel: string
  canUndo: boolean
  canRedo: boolean
}

/** One relayed call to a paired Mac's Ollama (PoutineLanSync.ollamaRequest). */
export type PairedOllamaRelayRequest = { requestId: string; deviceId: string; method: string; path: string; body?: string }
/** A relayed reply's status, or its next body piece (base64 `data`, numbered from `index` 0). */
export type PairedOllamaReplyEvent = { requestId: string; status?: number; index?: number; data?: string }

/** Methods every host implements. Required. */
export interface CorePlatformApi {
  /** Returns app-level settings. On mobile, provides at minimum { vaultPath } to bootstrap vault selection. */
  readAppSettings: IpcMethod<'app:readSettings'>
  /** ST3: how the app settings files came through this launch (damaged and rebuilt, or not written this session). */
  appSettingsRecovery: IpcMethod<'app:settingsRecovery'>
  /** L1964: the system-wide shortcuts main registered and whether each took; iOS has none. */
  globalShortcutStatus: IpcMethod<'app:globalShortcutStatus'>
  writeAppSettings: (patch: Record<string, unknown>) => Promise<{ ok: true }>
  /** ST1: set and remove entries of one map setting on the current map, inside the settings write queue. */
  writeAppSettingsEntries: (key: string, change: AppSettingsEntriesChange) => Promise<{ ok: true }>
  /** ST1: the settings keys any window (or main) changed, with their new values. Returns the unsubscribe. */
  onAppSettingsChanged(listener: (change: AppSettingsChange) => void): () => void
  saveWindowTabLayout: IpcMethod<'window-session:save-tab-layout'>
  /** The window's mounted vault set, primary first (multi-vault M2). */
  saveWindowMountedVaults: IpcMethod<'window-session:save-mounted-vaults'>
  resetViewState: IpcMethod<'app:resetViewState'>
  requestNotificationPermission: IpcMethod<'app:requestNotificationPermission'>
  notify: IpcMethod<'app:notify'>
  chooseVault: IpcMethod<'vault:choose'>
  /** Pick a vault folder to mount beside the open one, without switching to it (multi-vault M2). */
  pickVaultFolder: IpcMethod<'vault:choose'>
  /** File picker for "Import file" as a source. Desktop: a file-open dialog that
   *  grants read access to the chosen file so `readBinaryFile` can load it.
   *  iOS: the Files picker (PoutineVault.pickSourceFile) copies the file
   *  into the vault's git-ignored `.poutine/picked/` staging area and returns
   *  that path with `stagedInVault` — the caller MOVES it into place, so the
   *  bytes never cross the JS bridge. Null when cancelled. */
  pickSourceFile: IpcMethod<'app:chooseSourceFile'>
  listFiles: IpcMethod<'vault:listFiles'>
  /** One vault directory's entries (names, no recursion); `path` is vault-relative. */
  listDirectory: IpcMethod<'vault:listDirectory'>
  listMarkdown: IpcMethod<'vault:listMarkdown'>
  listChatFiles: IpcMethod<'vault:listChatFiles'>
  readFile: IpcMethod<'vault:readFile'>
  /** A bounded read: the newest `maxBytes` of the file from its first whole line (shared/contracts/runtime-debug-log). A missing file rejects as missing. */
  readFileTail: IpcMethod<'vault:readFileTail'>
  readBinaryFile: IpcMethod<'vault:readBinaryFile'>
  /** Whether `path` is a regular file. False when it is absent. Rejects when that cannot be told, so the caller keeps the files (READ-2). Does not read the file (E5-4). */
  fileExists: IpcMethod<'vault:fileExists'>
  writeFile: IpcMethod<'vault:writeFile'>
  /** Conditional write for the vault save boundary: writes only when the file
   *  still has `expectedRevision` (contentRevision of its text), or — with null —
   *  does not exist yet. Atomic with respect to other vault writes on desktop. */
  writeFileIfUnchanged: IpcMethod<'vault:writeFileIfUnchanged'>
  appendFile: IpcMethod<'vault:appendFile'>
  /** Start owning a mounted vault: instance lock, the vault-open repair and auto-commit on
   *  desktop (electron/vaultMountRegistry.ts; no file watcher, STORE-9), the native
   *  mounted-vault registry on iOS. */
  watchVault: IpcMethod<'vault:watch'>
  unwatchVault: IpcMethod<'vault:unwatch'>
  writeBinaryFile: (path: string, bytes: Uint8Array, attribution?: VaultWriteAttribution) => Promise<{ ok: true }>
  deleteFile(path: string, attribution?: VaultWriteAttribution): Promise<{ ok: true }>
  moveFile: IpcMethod<'vault:moveFile'>
  fileBatch: IpcMethod<'vault:fileBatch'>
  pathExists: IpcMethod<'vault:pathExists'>
  /** Desktop only: keep `chat/` out of this vault's git on this device. */
  keepChatsLocal: IpcMethod<'vault:keepChatsLocal'>
  flushVaultGitCommits: IpcMethod<'vault:flushGitCommits'>
  /** Whether the vault's history is being saved (SD3; desktop: its write queue's commits). */
  vaultCommitHealth: IpcMethod<'vault:commitHealth'>
  /** The "History isn't being saved" notice's Retry: commits now with a fresh backoff. */
  retryVaultCommits: IpcMethod<'vault:retryCommits'>
  /** A source file's Open externally (SE5): the vault file in its default app (desktop), or the share sheet's Open in… (iOS). A file the OS would run is refused. */
  openVaultFileExternally: IpcMethod<'app:openVaultFileExternally'>
  /** This device's sync id: minted by main at boot (Mac) or the native device id (iOS). */
  deviceIdentity: IpcMethod<'app:deviceIdentity'>
  /** Each batch of the device index that added or cleared a vault file's read error, as it happens (SE4). */
  /** Waits until the device index owner has `root` built and caught up (or refused it as a copy). */
  indexServiceVaultReady: IpcMethod<'index-service:vaultReady'>
  /** Waits until every write the vault's queue reported so far is indexed (read-your-writes). */
  indexServiceIndexed: IpcMethod<'index-service:indexed'>
  /** The explicit "Rebuild index": the owner reads every file of the vault again. */
  rebuildVaultInIndexService: IpcMethod<'index-service:rebuildVault'>
  /**
   * The folder the device index already holds `vaultId` from, when `root` is a copy of it
   * (that folder still carries the id) — the copied-vault flow (`CopiedVaultError`).
   */
  indexedCopyOriginal: IpcMethod<'vault:indexedCopyOriginal'>
  onVaultChanged(callback: (root: string, change?: VaultChangeEvent | VaultChangeEvent[]) => void): () => void
  onVaultReplaced(callback: (event: VaultReplacedEvent) => void): () => void
  gitHistory: IpcMethod<'vault:gitHistory'>
  backupVaultGitRepo: IpcMethod<'app:backupVaultGitRepo'>
  gitRepoBackupStatus: IpcMethod<'app:gitRepoBackupStatus'>
  listVaultGitRepoArchives: IpcMethod<'app:listVaultGitRepoArchives'>
  extractVaultGitRepoArchive: IpcMethod<'app:extractVaultGitRepoArchive'>
  /** SY9: `password` encrypts the safety backup when the restored or the latest archive is encrypted (Mac). */
  restoreVaultGitRepoArchiveExtract: IpcMethod<'app:restoreVaultGitRepoArchiveExtract'>
  restoreVaultGitRepoArchiveExtractFresh: IpcMethod<'app:restoreVaultGitRepoArchiveExtractFresh'>
  deleteVaultGitRepoItem: IpcMethod<'app:deleteVaultGitRepoItem'>
  openVaultGitRepoArchive: IpcMethod<'app:openVaultGitRepoArchive'>
  pickBackupFolder: IpcMethod<'app:pickBackupFolder'>
  getBackupFolderInfo: IpcMethod<'app:getBackupFolderInfo'>
  clearCustomBackupFolder: IpcMethod<'app:clearCustomBackupFolder'>
  onBackupProgress(callback: (data: { message: string }) => void): () => void
  onExtractProgress(callback: (data: { message: string }) => void): () => void
  onRestoreProgress(callback: (data: { message: string }) => void): () => void
  cancelBackupOperation: IpcMethod<'app:cancelBackupOperation'>
  objectGitHistory: IpcMethod<'vault:objectGitHistory'>
  objectGitVersion: IpcMethod<'vault:objectGitVersion'>
  objectGitRestoreStatus: IpcMethod<'vault:objectGitRestoreStatus'>
  /** Restores a version: a text file's text, or a binary file's exact bytes. */
  restoreObjectGitVersion: IpcMethod<'vault:restoreObjectGitVersion'>
  /**
   * CW1: the one destructive confirm on every platform (Electron: a warning message box; iOS:
   * PoutineDialog). Required: there is no window.confirm or skip fallback.
   */
  confirmDestructive: IpcMethod<'app:confirmDestructive'>
  /**
   * Downloads a note's remote image outside the web view (SEC-2: Electron main / the iOS
   * PoutineRemoteImage plugin), only when it is inserted or the user asks to load it;
   * src/services/remoteImageCache.ts re-encodes and caches it.
   */
  fetchRemoteImage: IpcMethod<'remoteImage:fetch'>
  /** Opens where a denied permission is turned back on (Z13): iOS opens Poutine's page in Settings, macOS the System Settings pane. */
  openPermissionSettings: IpcMethod<'permissions:openSettings'>
}

/** YAML capability `lanSync`. Required on a host whose row enables it. */
interface LanSyncApi {
  listBluetoothPairedDevices: IpcMethod<'app:lanSyncListPairedDevices'>
  clearBluetoothPairedDevices: IpcMethod<'app:lanSyncClearPairedDevices'>
  getBluetoothDeviceInfo(): Promise<SyncDeviceInfo>
  getBluetoothDevicePublicKey: IpcMethod<'app:lanSyncGetIdentity'>
  // LAN (Wi-Fi / hotspot) sync — same command/event protocol as the shared sync core, on a
  // separate transport + IPC channel. Pairing trust and the conflict inbox are
  // shared, so no separate paired-device/identity methods are needed here.
  // `advertise` resolves with the QR pairing invitation (it carries the pairing code;
  // it reaches only the window that asked and is never broadcast as an event or logged).
  // R14: it resolves only when the transport accepted the command; a refused or failed one rejects
  // with its cause. iOS adds the sync's or pairing's own message and the wake and unpair-notice outcomes.
  lanSyncCommand(command: LanSyncCommand): Promise<{ ok: true; commandId: string; noticeSent?: boolean; message?: string; woke?: boolean; pairingInvitation?: PoutineLanSyncPairingInvitation } | { ok: false; errorClass?: SyncErrorClass; message: string }>
  /** Multi-vault runtime: give a vault mounted beside the open one its own sync context
   *  (Mac helper add_repo / remove_repo; iOS LAN plugin per-vault engine). */
  lanSyncMountRepo: IpcMethod<'app:lanSyncMountRepo'>
  lanSyncUnmountRepo: IpcMethod<'app:lanSyncUnmountRepo'>
  /** The vault was removed from this device's list: unmount it and remove its device-local `vault-id.yaml` (VaultIdentity.forget). */
  lanSyncForgetRepo: IpcMethod<'app:lanSyncForgetRepo'>
  onLanSyncEvent(callback: (event: LanSyncEvent) => void): () => void
}

/** YAML capability `localInference`. Required on a host whose row enables it. */
interface LocalInferenceApi {
  /**
   * A page image read on the device with Apple Vision: the Mac speech helper's `recognizePage`, the
   * iOS PoutineImage.recognizePage; one recognizer, PoutineTextRecognition. Callers that want only
   * the text (a chat attachment for a model that cannot see images, D9) take `.text`, empty when
   * the image has none.
   */
  recognizePage: IpcMethod<'speech:recognizePage'>
  /**
   * Document mode: finds the page in a photo and straightens it (the helper's `correctDocument`, iOS
   * PoutineImage.correctDocument). JPEG bytes (D4), or null when no page rectangle is found.
   */
  correctDocumentImage: IpcMethod<'speech:correctDocument'>
  // Settings -> Components -> Download sources (Mac: five rows, electron/components/sourceSettings.ts; iPhone/iPad: Hugging Face only, PoutineMLX).
  componentSourcesStatus: IpcMethod<'components:sources-status'>
  componentSourceSave: IpcMethod<'components:sources-save'>
  componentSourceTest: IpcMethod<'components:sources-test'>
}

/** YAML capability `secureKeyStorage`. Required on a host whose row enables it. */
interface SecureKeyStorageApi {
  /**
   * Encrypted app-local secrets (Electron safeStorage in main). Purpose-scoped:
   * the renderer can check, save and delete, but never read a secret back —
   * main uses them itself (provider relay, remote sync).
   */
  providerKeyStatus: IpcMethod<'secrets:providerKeyStatus'>
  setProviderKey: IpcMethod<'secrets:setProviderKey'>
  deleteProviderKey: IpcMethod<'secrets:deleteProviderKey'>
  /** One minimal request (list models) with the saved key, sent by Electron main or the iOS native provider transport. Never returns the key. */
  testProviderKey: IpcMethod<'ai:providerKeyTest'>
  remoteSyncTokenStatus: IpcMethod<'secrets:remoteSyncTokenStatus'>
  /** `remoteUrl`: the remote the token is for; main only ever sends it there. */
  setRemoteSyncToken: IpcMethod<'secrets:setRemoteSyncToken'>
  deleteRemoteSyncToken: IpcMethod<'secrets:deleteRemoteSyncToken'>
  /**
   * People directory (H2): the per-device token is saved bound to the vault's
   * configured origin and never read back; lookups run outside the web view
   * (Electron main / the iOS PoutinePeopleDirectory plugin).
   */
  peopleDirectoryTokenStatus: IpcMethod<'peopleDirectory:tokenStatus'>
  setPeopleDirectoryToken(request: PeopleDirectoryTokenRequest): Promise<{ ok: true; origin: string }>
  deletePeopleDirectoryToken: IpcMethod<'peopleDirectory:deleteToken'>
  peopleDirectoryLookup: (request: PeopleDirectoryLookupRequest) => Promise<PeopleDirectoryLookupResponse>
}

/** YAML capability `fileVault`. Required on a host whose row enables it. */
export interface FileVaultApi {
  securityPosture: IpcMethod<'app:securityPosture'>
  openFileVaultSettings: IpcMethod<'app:openFileVaultSettings'>
}

/** YAML capability `sleepProxy`. Required on a host whose row enables it. */
interface SleepProxyApi {
  checkSleepProxy: IpcMethod<'lanBackgroundSync:checkSleepProxy'>
}

/** YAML capability `sync`. Required on a host whose row enables it. */
interface SyncCapabilityApi {
  /** The conflict inbox of one vault: `root` is a vault this window mounted (its primary or one beside it). */
  listSyncConflicts: IpcMethod<'app:listSyncConflicts'>
  /** Y2: "Apply deletions" (removes the held files still as held, and commits) or "Keep mine". */
  resolveHeldSyncDeletion: IpcMethod<'app:resolveHeldSyncDeletion'>
  /** SY6: answers the question about a peer's unrelated (restored) history. */
  resolveUnrelatedSyncHistory: IpcMethod<'app:resolveUnrelatedSyncHistory'>
  resolveSyncConflict: IpcMethod<'app:resolveSyncConflict'>
  resolveSyncConflictGroup: IpcMethod<'app:resolveSyncConflictGroup'>
  promoteSyncConflictCopy: IpcMethod<'app:promoteSyncConflictCopy'>
  discardSyncConflictCopy: IpcMethod<'app:discardSyncConflictCopy'>
  onSyncConflictEvent(callback: (event: SyncConflictEvent) => void): () => void
}

/** YAML capability `codingAgentSandbox`. Required on a host whose row enables it. */
interface CodingAgentSandboxApi {
  // Coding agents (Claude Code, GitHub Copilot, OpenAI Codex; Electron/Mac only; absent on iOS).
  codingAgentStart: IpcMethod<'coding-agent:start'>
  codingAgentAbort: IpcMethod<'coding-agent:abort'>
  /** The models (and their thinking levels) an agent's CLI lists (electron/codingAgentModelCatalog.ts). */
  codingAgentListModels: IpcMethod<'coding-agent:list-models'>
  onCodingAgentEvent(callback: (event: CodingAgentEvent) => void): () => void
  /** Main asks the owning window to run one read-only chat tool. */
  onCodingAgentTool(callback: (request: CodingAgentToolRequest) => void): () => void
  codingAgentToolResult: IpcMethod<'coding-agent:tool-result'>
  /** Main asks the owning window to approve one write. The server still gates a call that skips this. */
  onCodingAgentApproveWrite(callback: (request: CodingAgentApproveWriteRequest) => void): () => void
  /** Main withdraws an approval whose call the agent gave up on; the window closes that dialog. */
  onCodingAgentApproveWriteCancel(callback: (cancel: CodingAgentApproveWriteCancel) => void): () => void
  codingAgentApproveWriteResult: IpcMethod<'coding-agent:approve-write-result'>
  /** Stores "MCP servers for Poutine runs" after main's native confirmation (src/domain/runMcpServers.ts). */
  setRunMcpServers: IpcMethod<'coding-agent:set-mcp-servers'>
  /** Which headers and sign-in an added address server has saved in main; never a value. */
  runMcpServerCredentials: IpcMethod<'coding-agent:mcp-server-credentials'>
  saveRunMcpServerHeader: IpcMethod<'coding-agent:save-mcp-server-header'>
  /**
   * Main asks natively, then opens the server's sign-in page in the browser and keeps the tokens. `clientId`: the one
   * the user registered for Poutine at a sign-in server that does not let apps register; blank uses the kept one.
   */
  signInRunMcpServer: IpcMethod<'coding-agent:sign-in-mcp-server'>
  forgetRunMcpServerCredentials: IpcMethod<'coding-agent:forget-mcp-server-credentials'>
  /** Settings → Coding agents (electron/codingAgentSignIn.ts): states and login names, never a token. */
  codingAgentSignInStatus: IpcMethod<'coding-agent:sign-in-status'>
  /** Claude Code: opens the sign-in page and waits for the code (`next: 'code'`). Codex: runs `codex login` to the end. */
  codingAgentSignIn: IpcMethod<'coding-agent:sign-in'>
  codingAgentSignInCode: IpcMethod<'coding-agent:sign-in-code'>
  codingAgentCancelSignIn: IpcMethod<'coding-agent:cancel-sign-in'>
  /** Saves a pasted Claude Code or GitHub token in main's secret store. Set-only. */
  codingAgentSaveSignInToken: IpcMethod<'coding-agent:save-sign-in-token'>
  codingAgentSignOut: IpcMethod<'coding-agent:sign-out'>
  // Sandboxed Python agent provider (Electron/Mac only; absent on iOS).
  agentStart: IpcMethod<'agent:start'>
  agentAbort: IpcMethod<'agent:abort'>
  onAgentEvent(callback: (event: AgentEvent) => void): () => void
  onAgentBridgeRequest(callback: (request: AgentBridgeRequest) => void): () => void
  agentBridgeRespond(response: AgentBridgeResponse): Promise<{ ok: boolean }>
  // A2: per-run commit scope, run log and revert (Electron/Mac only).
  agentClaimPaths: IpcMethod<'agent:claim-paths'>
  agentFinishRun: IpcMethod<'agent:finish-run'>
  agentRunLog: IpcMethod<'agent:run-log'>
  onAgentRunLogged(callback: (event: { root: string; entry: AgentRunLogEntry }) => void): () => void
  /** `dryRun`: only report what the revert would change (files, author), changing nothing. */
  agentRevertRun(root: string, revision: string, options?: { dryRun?: boolean }): Promise<AgentRunRevertResult>
  /** A run ended (no callId) or one bridge call was abandoned (callId). */
  onAgentBridgeCancel(callback: (event: { requestId: string; callId?: number }) => void): () => void
  agentRuntimeStatus: IpcMethod<'agent:runtime-status'>
}

/** Methods a host may omit. Not a YAML capability by themselves. */
interface HostBridgeExtras {

  getWindowIdentity(): Promise<PlatformWindowIdentity>
  /** OB1: an error main's process handlers logged, for this window's diagnostics tail. Returns the unsubscribe. */
  /** The notice channel: a code main raises or resolves, to show in this window's notice tray. The payload is untrusted until `parseNoticeEvent`. Returns the unsubscribe. */
  onNotice(listener: (event: unknown) => void): () => void
  onMainProcessError(listener: (error: MainProcessError) => void): () => void
  /** Desktop: allow mounting a registered vault folder without the chooser (it must still carry its durable id). */
  trustKnownVault: IpcMethod<'vault:trust-known'>
  /** Desktop: tells main whether this window is locked, so main's own notifications carry generic copy (C5). */
  reportLockState: IpcSendMethod<'app:lock-state'>
  isFocused: IpcMethod<'app:isFocused'>
  /** Desktop: the browser clipper's install status (no secret: every window reads it at boot). */
  browserExtensionStatus: IpcMethod<'app:browserExtensionStatus'>
  /** Desktop: the clipper's pairing code, '' when secure storage is unavailable (Settings ▸ Browser Clipper only: it reads the Keychain). */
  browserClipPairingCode: IpcMethod<'app:browserClipPairingCode'>
  /** Open shared vault: choose where, clone the remote's main there (Mac). A failed clone throws its reason. */
  openSharedVault: IpcMethod<'vault:openShared'>
  /** iOS: picked folders restored from app-local bookmarks at launch; `stale` ones must be picked again. */
  listMountedFolderGrants(): Promise<{ grants: Array<{ path: string; state: 'granted' | 'stale' }> }>
  forgetMountedFolderGrant(path: string): Promise<{ ok: true }>
  readFileIfPresent: IpcMethod<'vault:readFileIfPresent'>
  /**
   * Desktop: a text write as one job of the vault's write queue in Electron main
   * (electron/vaultWriteQueue.ts, STORE-9), with compare-before-write against the file
   * when the job runs. The one path for settings, config, chat, conflict-inbox,
   * tracker-mirror and eval files; main commits it, so the renderer never does.
   */
  /** `attribution`: set only by a sandboxed agent run's bridge for its own writes (FR87). */
  queueVaultTextWrite(path: string, content: string, condition?: VaultQueuedTextWriteCondition, attribution?: VaultWriteAttribution): Promise<VaultQueuedTextWriteResult>
  /** Run lease for a vault — the scheduler's, or with `purpose` the tracker mirror's (desktop main
   *  process; see electron/routineLeaseOwner.ts). */
  acquireRoutineLease: IpcMethod<'scheduler:acquireLease'>
  releaseRoutineLease: IpcMethod<'scheduler:releaseLease'>
  moveFileIfPresent: IpcMethod<'vault:moveFileIfPresent'>
  /** Desktop only: whether the vault's history holds any chat file. */
  vaultHistoryHasChats: IpcMethod<'vault:historyHasChats'>
  /** Shows the vault file at `relativePath` in the Finder (desktop; a read-error notice's action, SE4). */
  revealVaultFile: IpcMethod<'app:revealVaultFile'>
  /** IN8: whether version history's git is there (desktop; macOS checks the Command Line Tools first). */
  gitPrerequisite: IpcMethod<'app:gitPrerequisite'>
  /** IN8: Apple's Command Line Tools installer, started from the first-run check's button only. */
  installCommandLineTools: IpcMethod<'app:installCommandLineTools'>
  /** SD2 on iOS: each question about a shared-folder vault's missing files this window is asked, those already waiting first. */
  onCloudDeletionQuestion(callback: (question: CloudDeletionQuestion) => void): () => void
  /** SD2 on iOS: a cloud-deletion notice's answer (true saves the missing files as deleted). */
  answerCloudDeletionQuestion(id: string, save: boolean): Promise<{ ok: boolean }>
  /** SD2 on iOS: the user closed a cloud-deletion notice without answering; the question ends unanswered, so the next commit or another window asks again. */
  dismissCloudDeletionQuestion(id: string): Promise<{ ok: boolean }>
  /**
   * Desktop: asks for this window's MessagePort into the device index service (READ-6); the
   * port arrives as a `poutine:index-service-port` window message (src/services/deviceIndexService.ts).
   */
  connectIndexService(): Promise<{ ok: true; portId: string; secret: string }>
  /**
   * iOS (the `poutine-index:` scheme into the app's `DeviceIndexOwner`) and the test harnesses:
   * this page's port into the device index owner (src/services/readModel/client/schemeFetchTransport.ts).
   */
  openIndexServicePort(): ServicePortLike
  appendVaultLog: IpcMethod<'vault:appendLog'>
  /**
   * Desktop: send one renderer diagnostic to main.log (electron/logger.ts).
   * Absent on mobile, which has no main.log and keeps the vault debug log.
   */
  appendMainLog: IpcMethod<'app:appendMainLog'>
  onMemoryWarning(callback: (event: { at?: string; level?: string; message?: string }) => void): () => void
  /** iOS: the native path monitor's online/offline/unknown, now and on each change (D2). Elsewhere absent: the web view's own online flag is the signal (networkReachabilityFeed). */
  onNetworkReachability(callback: (state: NetworkReachability) => void): () => void
  /** iOS: another window chose another primary vault (APP-5); the app switches this window to it. */
  onPrimaryVaultChanged(callback: (event: PrimaryVaultChangedEvent) => void): () => void
  /** Desktop: the vault's write queue committed writes of `root` (git history is stale). */
  onVaultCommitted(callback: (root: string) => void): () => void
  /** Desktop: the vault-open repair settled an interrupted restore after `watchVault` resolved. */
  /** iOS: hands text to the share sheet. A file URL is not included, so the sheet sends one item. */
  shareText(text: string): Promise<{ ok: true } | { ok: false; reason?: string }>
  /** iOS: the process's one backup or extract, from any window (APP-5); `thisWindow` when this window started it. */
  onArchiveOperation(callback: (operation: VaultArchiveOperationEvent) => void): () => void
  /**
   * Desktop relay for keyed model-provider HTTP calls: main validates the URL,
   * injects the stored API key and streams the response back as events.
   */
  providerRequestStart: IpcMethod<'ai:providerRequestStart'>
  providerRequestAbort: IpcMethod<'ai:providerRequestAbort'>
  onProviderEvent(callback: (event: ProviderRelayEvent) => void): () => void
  /** Desktop relay for keyless model-server calls (Ollama, the bundled MLX server): main validates the target and streams the answer back. */
  localModelRequestStart: IpcMethod<'ai:localModelRequestStart'>
  localModelRequestAbort: IpcMethod<'ai:localModelRequestAbort'>
  onLocalModelEvent(callback: (event: ProviderRelayEvent) => void): () => void
  /**
   * iOS reinstall only. Lists leftover provider-key accounts (`apiKey_<provider>`),
   * never a key and never the Hugging Face token. Omit `removing` to list; pass it,
   * empty to keep, to settle. Absent on desktop.
   */
  reinstallProviderKeys(options?: { removing?: string[] }): Promise<{ prompt: boolean; accounts: string[] }>
  /** Tracker mirror (desktop): per-device tracker tokens — status/save/delete
   *  only — and site-relative requests main signs (electron/trackerRelay.ts). */
  trackerCredentialStatus: IpcMethod<'tracker:credentialStatus'>
  setTrackerCredential: IpcMethod<'tracker:setCredential'>
  deleteTrackerCredential: IpcMethod<'tracker:deleteCredential'>
  trackerRequest: IpcMethod<'tracker:request'>
  speechHelper: DesktopSpeechHelperBridge
  /** Desktop: Learn listening mode holds powerSaveBlocker('prevent-app-suspension') while a walk plays (electron/listeningKeepAwake.ts). */
  setListeningKeepAwake: IpcMethod<'learn:listening-keep-awake'>
  /** macOS: Apple Foundation Models over the same long-running helper (E3). */
  appleFoundationModels: import('../services/engines/appleFoundationModelsLlmEngine').AppleFoundationModelsBridge
  transcribeAudio: IpcMethod<'audio:transcribe'>
  /** Desktop (E2): failed transcript chunks of `ownerId` whose audio is kept (temp, ≤ 7 days) for a retry. */
  failedTranscriptions: IpcMethod<'audio:failedTranscriptions'>
  /** Desktop (E2): re-runs one failed chunk; its audio stays kept until discarded. */
  retryTranscription: IpcMethod<'audio:retryTranscription'>
  /** Desktop (E2): deletes a failed chunk's kept audio once its recovered text is saved. */
  discardFailedTranscription: IpcMethod<'audio:discardFailedTranscription'>
  startAudioTranscriptionRecording(options?: { language?: string; requireOnDevice?: boolean }): Promise<{ ok: true }>
  /** `retryId` + `retryOwnerId` (iOS): a failed clip is kept in temp under that id for "Retry transcription"; without them it is deleted. */
  stopAudioTranscriptionRecording(options?: { language?: string; requireOnDevice?: boolean; retryId?: string; retryOwnerId?: string }): Promise<{ text: string; accepted?: boolean; confidence?: number; reason?: string }>
  onSpeechAudioLevel(callback: (data: { level: number; averagePower?: number; peakPower?: number }) => void): () => void
  /** `retryId` + `retryOwnerId` (iOS): the recording's audio is kept in temp under that id if its transcription fails. */
  startSpeechRecognition(options?: { language?: string; requireOnDevice?: boolean; recordingId?: string; ownerId?: string; retryId?: string; retryOwnerId?: string }): Promise<{ ok: true }>
  stopSpeechRecognition(): Promise<{ ok: true }>
  onSpeechRecognitionResult(callback: (data: { text: string; isFinal: boolean; confidence?: number; recordingId?: string; segmentIndex?: number }) => void): () => void
  // fatal: native recognition stopped for good (permission, disabled dictation,
  // repeated failures); the live session must stop and surface the message.
  onSpeechRecognitionError(callback: (data: { message: string; fatal?: boolean; code?: string }) => void): () => void
  /** Default speech engine (Apple SpeechAnalyzer) availability for the On-device models screen (E2). */
  speechEngineAvailability(options?: { language?: string }): Promise<{ engine: string; state: string; languages: string[]; managedBySystem: boolean; reasonCode?: SpeechAvailabilityReasonCode }>
  /** Install OS-managed speech assets; callers must have the user's consent. */
  prepareSpeechEngine(options: { language?: string; consentToSystemDownload?: boolean }, onProgress?: (progress: { phase: string; fraction: number | null }) => void): Promise<{ ok: true }>
  /** iOS (E2): streaming finals journaled natively (text only) and not yet acknowledged. */
  pendingSpeechJournal(): Promise<Array<{ recordingId: string; ownerId: string; index: number; text: string; recordedAt: number }>>
  /** iOS (E2): the transcript holding segments 0…throughIndex of a recording is saved. */
  acknowledgeSpeechJournal(recordingId: string, throughIndex: number): Promise<unknown>
  // Background recording (E2): native capture paused by an interruption
  // (call, Siri, alarm) or resumed; the session stays alive while paused.
  onSpeechRecordingState(callback: (data: { state: string; message?: string }) => void): () => void
  /** iPhone/iPad: scan another device's pairing QR code with the camera (absent on the Mac,
   *  which shows the QR instead). Resolves the raw payload, or cancelled. */
  scanPairingCode(): Promise<{ cancelled: boolean; payload?: string }>
  // Desktop only: the helper is a separate process that takes the app-level device/repo
  // id as launch arguments (it owns its private keys). No-op where a native plugin owns
  // its own identity (iOS).
  lanSyncConfigure: IpcMethod<'app:lanSyncConfigure'>
  // L2 "Syncing while devices sleep" (Electron/Mac only; electron/lanBackgroundSync.ts).
  lanBackgroundSyncStatus: IpcMethod<'lanBackgroundSync:status'>
  /** The Settings section's read: it also reads a saved APNs key, which `lanBackgroundSyncStatus` never does. */
  lanBackgroundSyncSettingsStatus: IpcMethod<'lanBackgroundSync:settingsStatus'>
  setLanStayAwakeOnPower: IpcMethod<'lanBackgroundSync:setStayAwakeOnPower'>
  setLanOpenAtLogin: IpcMethod<'lanBackgroundSync:setOpenAtLogin'>
  importApnsKey: IpcMethod<'lanBackgroundSync:importApnsKey'>
  removeApnsKey: IpcMethod<'lanBackgroundSync:removeApnsKey'>
  testApnsPush: IpcMethod<'lanBackgroundSync:testPush'>
  onLanBackgroundSyncStatus(callback: (status: LanBackgroundSyncStatus) => void): () => void
  // L2 iPhone/iPad "Sync when I get home" (PoutineLanSync plugin; device-local).
  homeArrivalState(): Promise<HomeArrivalState>
  setHomeArrivalEnabled(enabled: boolean): Promise<HomeArrivalState>
  setHomeToCurrentLocation(): Promise<HomeArrivalState>
  // Secured LAN Ollama (iPhone/iPad, decision 8): one Ollama API call to a PAIRED Mac's
  // local Ollama over the encrypted LAN sync link (PoutineLanSync.ollamaRequest). The reply
  // streams to `onReply` (status, then numbered pieces); the call resolves once it ended.
  // cancelPairedOllamaRequest stops it (the Mac stops its local request).
  pairedOllamaRequest(request: PairedOllamaRelayRequest, onReply: (event: PairedOllamaReplyEvent) => void): Promise<{ status: number; pieces: number }>
  cancelPairedOllamaRequest(requestId: string): Promise<void>
  // Ollama model downloads through the component owner in main (Electron/Mac only; electron/components/ollamaModels.ts).
  ollamaModelPull: IpcMethod<'components:ollama-pull'>
  ollamaModelPullCancel: IpcMethod<'components:ollama-pull-cancel'>
  onOllamaModelPullProgress(callback: (event: OllamaModelPullProgressEvent) => void): () => void
  ollamaModelHuggingFaceSource: IpcMethod<'components:ollama-huggingface-source'>
  // Settings -> Components (Electron/Mac: electron/components/componentsHost.ts; the features' state for their Install…).
  componentFeatureStatus: IpcMethod<'components:feature-status'>
  componentsPaneStatus: IpcMethod<'components:pane-status'>
  componentsInstall: IpcMethod<'components:install'>
  componentsCancel: IpcMethod<'components:cancel'>
  componentsCancelAll: IpcMethod<'components:cancel-all'>
  componentsRemove: IpcMethod<'components:remove'>
  componentsVerify: IpcMethod<'components:verify'>
  componentsCheckAgain: IpcMethod<'components:check-again'>
  componentsShowInFinder: IpcMethod<'components:show-in-finder'>
  onComponentsChanged(callback: () => void): () => void
  // In-app browser panels (Electron/Mac only; docs/in-app-browser-design.md).
  // The page is a main-process WebContentsView positioned over the panel body;
  // browsing history is device-local and never written to the vault.
  browserEnsure: IpcMethod<'browser:ensure'>
  browserNavigate: IpcMethod<'browser:navigate'>
  browserGoBack: IpcMethod<'browser:go-back'>
  browserGoForward: IpcMethod<'browser:go-forward'>
  browserReload: IpcMethod<'browser:reload'>
  browserStop: IpcMethod<'browser:stop'>
  /** Find in the browser panel's page; ok false when the panel has no page view (then the caller finds in the app window). */
  browserFind: IpcMethod<'browser:find'>
  browserStopFind: IpcMethod<'browser:stop-find'>
  browserSetBounds: IpcMethod<'browser:set-bounds'>
  browserSetVisible: IpcMethod<'browser:set-visible'>
  browserDestroy: IpcMethod<'browser:destroy'>
  /** `vaultId`: the destination vault (M2) — must be mounted in the sending window; default = the window's primary. */
  browserClip: IpcMethod<'browser:clip'>
  /** A page clipped from outside this window (the browser extension) was already in the vault: its note's id. */
  onBrowserReclipped(callback: (event: { noteId: string }) => void): () => void
  browserHistorySearch: IpcMethod<'browser:history-search'>
  /** Erases every browsing-history row on this device (the History view's Clear action). */
  browserHistoryClear: IpcMethod<'browser:history-clear'>
  onBrowserPageEvent(callback: (state: BrowserPanelHostState) => void): () => void
  /** ⌘L typed in a browser panel's page: the panel with this id focuses its address field. */
  onBrowserFocusAddress(callback: (panelId: string) => void): () => void
  /** Edit ▸ Undo's label and whether a text field is focused (SM12). Desktop only. */
  setEditUndoMenu: IpcSendMethod<'edit-undo-menu'>

  /** Installed physical RAM in bytes (desktop host), used to pick a default model that fits. */
  systemMemoryBytes: () => number | null
  /** macOS: drag an object's file out to Finder or Mail (SM15). Sync; absent off the Mac. */
  dragObjectFile: (request: { root: string; kind: string; id: string }) => void
  /** macOS: Share, Print, Save as PDF or Export as Markdown for the open note (NF13). Absent off the Mac. */
  exportNote: (request: { action: 'share' | 'print' | 'pdf' | 'markdown'; text: string; fileName: string }) => Promise<{ ok: true } | { ok: false; reason: 'cancelled' }>
  /** macOS: Learn runs in the no-network sandbox helper. Absent on iOS and Windows. */
  learnKernel: {
    start: () => Promise<{ ok: true }>
    send: (message: unknown) => void
    stop: () => Promise<{ ok: true }>
    onMessage: (callback: (message: unknown) => void) => () => void
  }
  /** Desktop only: where "Create vault" would put a new vault (Documents/Poutine). */
  defaultNewVaultLocation: IpcMethod<'vault:defaultNewVaultLocation'>
  /** Desktop only: creates a vault folder at the default location or inside a user-picked folder. */
  createVault: IpcMethod<'vault:create'>
  chooseEvalFile: IpcMethod<'vault:chooseEvalFile'>
  chooseEvalConfigFile: IpcMethod<'app:chooseEvalConfigFile'>
  chooseEvalConfigSaveFile: IpcMethod<'app:chooseEvalConfigSaveFile'>
  listEvalFiles: IpcMethod<'vault:listEvalFiles'>
  onPowerEvent: (callback: (event: { type: 'suspend' | 'resume'; at: string; suspendedAt?: string | null }) => void) => () => void
  checkBiometricAvailability: IpcMethod<'biometric:check'>
  authenticateWithBiometrics: IpcMethod<'biometric:authenticate'>
  /** Photographs pages and returns them (docs/camera-capture-ocr-design.md). Mac: the docked capture window (electron/captureWindow.ts); iOS: the PoutineImage plugin. */
  capturePages?: (request: CaptureRequest) => Promise<CapturePagesResult>
  /** Any image taken in (a drop, an import, a share) as a page image (D4). Mac: main's nativeImage (electron/pageImageNormalizer.ts); iOS: the web view's canvas (src/services/pageImageNormalize.ts). */
  normalizePageImage?: (bytes: Uint8Array, mimeType: string) => Promise<CapturedPage>
  /** Mac: re-reads a page in main, where both Vision and the Ollama pass run (electron/pageOcrIpc.ts). iOS has none: src/services/pageOcrRerun.ts reads with Vision in the web view. */
  rerunPageOcr?: IpcMethod<'capture:rerunPageOcr'>
  /** Capture window only (electron/captureWindow.ts accepts these from that window alone). */
  finishCapture?: IpcMethod<'capture:finish'>
  cancelCapture?: IpcMethod<'capture:cancel'>
  dockCaptureWindow?: IpcMethod<'capture:dock'>
  /** The OS locale settings (electron/systemLocale.ts); src/domain/appLocale.ts validates and builds the tag. */
  systemLocale: unknown
  /** Debug-only invariant monitors in Electron main (electron/devInvariants.ts); absent or disabled in production. */
  invariantMonitors?: {
    enabled: boolean
    settle: () => Promise<InvariantViolation[]>
    onViolation: (callback: (violation: InvariantViolation) => void) => () => void
  }
  readDocs: IpcMethod<'app:readDocs'>
  readGitBranch: IpcMethod<'app:readGitBranch'>
  openBrowserExtensionInstaller: IpcMethod<'app:openBrowserExtensionInstaller'>
  openBrowserExtensionTarget: IpcMethod<'app:openBrowserExtensionTarget'>
  macShareExtensionStatus: IpcMethod<'app:macShareExtensionStatus'>
  openMacShareExtensionInstaller: IpcMethod<'app:openMacShareExtensionInstaller'>
  openMacShareExtensionTarget: IpcMethod<'app:openMacShareExtensionTarget'>
  captureSelectionToInbox: IpcMethod<'app:captureSelectionToInbox'>
  /** A Mac share was saved or discarded: main deletes its file from the share folder. */
  acknowledgeShare: IpcMethod<'app:acknowledgeShare'>
  revealVault: IpcMethod<'app:revealVault'>
  /** Plain folder copy into a new folder (File → Back Up Vault). Not a git-repo archive. */
  backupVault: IpcMethod<'app:backupVault'>
  /** Cancels the running Back Up Vault copy (PF14); ok is false when none runs. */
  cancelBackupVault: IpcMethod<'app:cancelBackupVault'>
  /** The running Back Up Vault copy's files and bytes so far, at most every 250 ms. */
  onBackupVaultProgress: (callback: (progress: { files: number; bytes: number }) => void) => () => void
  exportDiagnosticBundle: IpcMethod<'app:exportDiagnosticBundle'>
  onAppCommand: (callback: (command: PoutineAppCommand) => void) => () => void
  /** Sees app commands without telling main the page is ready for them (dev invariant monitors). */
  observeAppCommands: (callback: (command: PoutineAppCommand) => void) => () => void
  appendPowerLog: IpcMethod<'app:appendPowerLog'>
  reopenApp: IpcMethod<'app:reopen'>
  newWindow: IpcMethod<'app:newWindow'>
  isAlwaysOnTop: IpcMethod<'app:isAlwaysOnTop'>
  setAlwaysOnTop: IpcMethod<'app:setAlwaysOnTop'>
  isWindowFullScreen: IpcMethod<'app:isWindowFullScreen'>
  onWindowFullScreenChanged: (callback: (fullScreen: boolean) => void) => () => void
  restartOllama: IpcMethod<'app:restartOllama'>
  mlx: {
    /**
     * Starts (or reuses) mlx_lm.server on the owner-installed runtime with this model's pinned
     * weights, held for this request (it is not stopped for another model) until releaseServer.
     */
    ensureServer: IpcMethod<'mlx:ensureServer'>
    releaseServer?: (leaseId: string) => Promise<void>
    /** Whether the owner installed mlx-lm, and which catalog models have their weights. Never rejects. */
    probe?: () => Promise<{ installed: boolean; detail?: string; models?: string[] }>
  }
}

export interface PlatformCapabilityApis {
  lanSync: LanSyncApi
  localInference: LocalInferenceApi
  secureKeyStorage: SecureKeyStorageApi
  fileVault: FileVaultApi
  sleepProxy: SleepProxyApi
  sync: SyncCapabilityApi
  codingAgentSandbox: CodingAgentSandboxApi
}

export type PlatformApiCapability = keyof PlatformCapabilityApis

/** The one bridge. Capability groups are optional because not every host's YAML row enables them. */
export type PlatformApi = CorePlatformApi & Partial<
  LanSyncApi &
  LocalInferenceApi &
  SecureKeyStorageApi &
  FileVaultApi &
  SleepProxyApi &
  SyncCapabilityApi &
  CodingAgentSandboxApi &
  HostBridgeExtras
>
