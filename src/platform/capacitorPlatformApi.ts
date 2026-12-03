import { registerPlugin } from '@capacitor/core'
import { dispatchTypedEvent } from './dispatchTypedEvent'
import { providerKeyTestRequest, providerKeyTestResultForStatus, type ProviderKeyTestResult } from '../domain/providerApiKeys'
import type { ProviderKind } from '../domain/types'
import { isUnimplementedPluginError, nativePluginErrorCode } from './nativePluginErrors'
import { withMapEntries, type AppSettingsChange, type AppSettingsEntriesChange } from './appSettingsChange'
import { emitInvariantProbe } from './invariantProbe'
import { lanPairingInvitationFrom } from './lanPairingInvitation'
import { parseSpeechAvailabilityReasonCode } from '../domain/speechModelDownload'
import { componentsActionFailure, type ComponentsActionResult, type ComponentSourceEcosystem, type ComponentSourceSaveRequest, type ComponentSourceTestResult } from './componentPlatformTypes'
import { mobileComponentSourceTest, mobileComponentSourcesStatus, mobileSourceSaveRequest } from './mobileComponentSources'
import type { HomeArrivalState } from './lanBackgroundSyncTypes'
import { base64ToBytes, bytesToBase64 } from './base64Bytes'
import { permissionDeniedError, type PermissionKind } from '../domain/permissions'
import { isNativePluginAvailable } from './nativePluginAvailability'
import type { NativePluginListenerHandle, PoutineDiagnosticsPluginContract, PoutineDialogPluginContract, PoutineFoundationModelsPluginContract, PoutineGitCloudDeletionQuestion, PoutineGitPluginContract, PoutineImagePluginContract, PoutineLanSyncPluginContract, PoutineMLXPluginContract, PoutineNavBarPluginContract, PoutineNotifyPluginContract, PoutinePaperEditorPluginContract, PoutinePeopleDirectoryPluginContract, PoutinePowerDimPluginContract, PoutineProviderPluginContract, PoutineSecurityPluginContract, PoutineSharePluginContract, PoutineSpeechEventMap, PoutineSpeechPluginContract, PoutineSyncPluginContract, PoutineVaultPluginContract } from './nativeContracts.generated'
import { nativePeopleDirectoryLookupRequest, peopleDirectoryResponseFromNative } from './peopleDirectoryNative'
import type { CapturedPage, CapturePagesRequest, CapturePagesResult, RecognizedPage } from '../domain/ocrTypes'
import type { RemoteImageFetchResult } from '../domain/remoteImageFetch'
import type { PeopleDirectoryLookupRequest } from '../domain/peopleDirectoryWire'
import { isGitRepoArchiveName } from '../domain/backupNames'
import { defaultGitHistoryPageLimit, type BackupFolderInfo, type BackupFolderPickResult, type GitHistoryPageRequest, type GitRepoArchiveSaved, type GitRepoRestoreResult, type VaultArchiveOperationEvent } from './gitPlatformTypes'
import type {
  DeviceIndexIndexed,
  DeviceIndexVaultReady,
  PeopleDirectoryTokenRequest,
  VaultReplacedEvent,
  PrimaryVaultChangedEvent,
} from './vaultPlatformTypes'
import { commitHealthNoticeEvent, readErrorNoticeEvents } from './noticeChannel'
import type { ConfirmDestructiveOptions, PairedOllamaRelayRequest, PairedOllamaReplyEvent, PlatformApi } from './platformApiTypes'
import type { VaultBatchIpcOp } from './ipcChannels'
import type {
  PlatformWindowIdentity,
  ResetViewStateRequest,
  SaveWindowMountedVaultsRequest,
  SaveWindowTabLayoutRequest,
  SaveWindowTabLayoutResult,
} from './windowSessionTypes'
import type { HeldSyncDeletionDecision, SyncConflictDecision, SyncConflictEvent, UnrelatedSyncHistoryDecision } from './syncConflictTypes'
import { isPersistedTabLayout, mergeSavedWindowSessions, normalizeAppSettingsWithVaultIdentity, savedWindowSessionFromTabLayout, savedWindowSidebarFromValue, vaultRecordForPath, vaultRecordsFromRequest, windowMountedVaultIds } from './vaultIdentity'
import { stableHash, joinVaultPath } from '../domain/vaultPathIdentity'
import { vaultSettingsRelativePath } from '../domain/vaultConfigPaths'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { vaultIdFromSettingsYaml } from '../services/vaultSettingsRead'
import { errorMessageOr } from '../domain/errors'
import type { AppSettingsRecovery } from '../domain/appSettingsRecovery'
import type { GlobalShortcutStatus } from './hostIntegrationTypes'
import type { NetworkReachability } from '../domain/networkReachability'
import { firstSettingsRecovery, readMobileSettingsFile } from './mobileSettingsFiles'
import {
  isVolatileAppSettingKey,
  mergeAppSettingsWithSessionState,
  sanitizeDurableAppSettings,
  sanitizeSessionState,
  splitAppSettingsByDurability,
} from './appSettingsStorage'
import type { SyncCommand, SyncEvent } from './syncBridgeTypes'
import type { VaultChangeEvent, VaultChangeSource } from '../domain/types'
import { isRecord, stringValue } from '../domain/unknownText'
import { vaultChangeEvent } from '../domain/vaultChangeEvents'
import { vaultMountFailureReason, type RestoreLeftovers, type VaultWatchResult } from '../domain/vaultWatch'
import { canonicalVaultRoot, sameVaultRoot } from '../domain/vaultEventRouting'
import { unpairNoticeRefusedErrorCode, unpairNoticeRefusedNotice, type CloudDeletionQuestion } from '../domain/appNotices'
import { vaultCommitHealthFromNative } from '../domain/vaultCommitHealth'
import { isRuntimeDiagnosticPath, isRuntimeInternalVaultPath, vaultRootRelativePath } from '../domain/runtimeInternalPaths'
import { logRuntimeError, poutineRuntimeLogger } from '../services/logger'
import { normalizePageImageInWebView } from '../services/pageImageNormalize'
import { stableJsonValue } from '../domain/stableJson'
import { iosPlainHttpProblem } from '../domain/baseUrl'
import { configuredModelHostOrigins } from '../domain/contentSecurityPolicy'
import { mayWriteSetting, SettingWriteRefused, withoutNonRendererKeys } from '../domain/settings/settingPatch'
import { settingsTable } from '../domain/settings/settingsTable'
import { carryAdoptedVaultSettings, vaultIdAdoptionFrom, vaultKeyedSettingKeys } from '../domain/vaultIdAdoption'
import { installMobileConnectPolicy } from './mobileConnectPolicy'
import type { VaultConditionalWriteResult, VaultWriteExpectedRevision } from '../services/vaultWritePrecondition'
import type { IndexChangedEvent } from '../services/readModel/client/indexWireProtocol'
import { createSchemeFetchPort } from '../services/readModel/client/schemeFetchTransport'
import { historyRestoreRefusal } from '../domain/objectHistoryRestore'
import { asError } from '../domain/errors.ts'
import { setSystemLocale } from '../domain/appLocale'
import { trimTrailingAny, trimLeadingAny } from '../domain/trailingTrim.ts'
import { serialChain } from '../domain/keyedSerial.ts'
import { boundedCache } from '../domain/boundedCache'

// Shared bootstrap promise — resolved once across all callers.
let _bootstrapPromise: Promise<BootstrapResult> | null = null
/** The primary's first watch answers the bootstrap's restore leftovers; a later one does not repeat the notice. */
let _bootstrapLeftoversAnswered = false

const PoutineVault = registerPlugin<PoutineVaultPluginContract>('PoutineVault')
/** The device index owner's scheme (`PoutineIndexSchemeHandler`, registered on every scene's web view). */
const poutineIndexSchemeBase = 'poutine-index://index'
const vaultChangeSources = new Set<VaultChangeSource>([
  'local-ui',
  'local-native',
  'sync',
  'conflict-resolution',
  'restore',
  'import',
  'git',
  'external',
  'unknown',
])

/** A vault root and its iOS `/private` alias (file-browser paths use either spelling). */
function vaultRootAliases(root: string): string[] {
  const normalizedRoot = trimTrailingAny(root, '/')
  return normalizedRoot.startsWith('/private/')
    ? [normalizedRoot, normalizedRoot.slice('/private'.length)]
    : normalizedRoot.startsWith('/')
      ? [normalizedRoot, `/private${normalizedRoot}`]
      : [normalizedRoot]
}

/** Repo tags (multi-vault runtime) a native LAN event carries, if any. */
function lanRepoTags(data: Record<string, unknown>): { repoPath?: string; vaultId?: string } {
  return {
    ...(typeof data.repoPath === 'string' && data.repoPath ? { repoPath: data.repoPath } : {}),
    ...(typeof data.vaultId === 'string' && data.vaultId ? { vaultId: data.vaultId } : {}),
  }
}

function normalizeVaultChangeSource(source: string | undefined): VaultChangeSource {
  if (source && vaultChangeSources.has(source as VaultChangeSource)) return source as VaultChangeSource
  return 'unknown'
}

export const PoutineDiagnostics = registerPlugin<PoutineDiagnosticsPluginContract>('PoutineDiagnostics')

export type IPadPowerDimState = 'active' | 'dimmed'
export type IPadPowerDimAvailabilityReason = 'not-ipad' | 'external-display' | 'multi-scene' | 'stage-manager' | 'mac-shell'
export type IPadPowerDimAvailability = {
  available: boolean
  reason?: IPadPowerDimAvailabilityReason
}
export type IPadPowerDimEvent = {
  state: IPadPowerDimState
  lowPowerMode: boolean
  dimAfterMs: number
  suppressionReasons: string[]
  brightnessManaged: boolean
  availability: IPadPowerDimAvailability
}
export type IPadPowerDimSettings = {
  enabled: boolean
  pauseWhileDrawingOrRecording: boolean
}

export const PoutinePowerDim = registerPlugin<PoutinePowerDimPluginContract>('PoutinePowerDim')
// H2: People directory token (Keychain) + native lookups.
const PoutinePeopleDirectory = registerPlugin<PoutinePeopleDirectoryPluginContract>('PoutinePeopleDirectory')

const PoutineGit = registerPlugin<PoutineGitPluginContract>('PoutineGit')

export const PoutineSync = registerPlugin<PoutineSyncPluginContract>('PoutineSync')

export const PoutineLanSync = registerPlugin<PoutineLanSyncPluginContract>('PoutineLanSync')

export const PoutineSecurity = registerPlugin<PoutineSecurityPluginContract>('PoutineSecurity')

/** iOS provider keys (SEC-4). Chat does not call send until R24. */
export const PoutineProvider = registerPlugin<PoutineProviderPluginContract>('PoutineProvider')

export const PoutinePaperEditor = registerPlugin<PoutinePaperEditorPluginContract>('PoutinePaperEditor')

export const PoutineMLX = registerPlugin<PoutineMLXPluginContract>('PoutineMLX')

export const PoutineFoundationModels = registerPlugin<PoutineFoundationModelsPluginContract>('PoutineFoundationModels')

export const PoutineSpeech = registerPlugin<PoutineSpeechPluginContract>('PoutineSpeech')

export const PoutineNotify = registerPlugin<PoutineNotifyPluginContract>('PoutineNotify')

export const PoutineShare = registerPlugin<PoutineSharePluginContract>('PoutineShare')

/** The backup calls send a password only when one was entered (SY9). */
function backupPasswordOption(options: { password?: string } | undefined): { password?: string } {
  return options?.password ? { password: options.password } : {}
}

/** R14: the plugin's archive answers carry `ok: false` with free text; a cancel stays `cancelled`, any other failure throws. */
function nativeArchiveSaved(result: { ok: boolean; reason?: string; path?: string }, fallback: string): GitRepoArchiveSaved {
  if (result.ok && result.path) return { ok: true, path: result.path }
  if (!result.ok && result.reason === 'cancelled') return { ok: false, reason: 'cancelled' }
  throw new Error(result.reason || fallback)
}

function nativeRestoreAnswer(result: GitRepoRestoreResult | { ok: false; reason?: string }, fallback: string): GitRepoRestoreResult {
  if (result.ok) return result
  if (result.reason === 'cancelled') return { ok: false, reason: 'cancelled' }
  throw new Error(result.reason || fallback)
}

/** A plugin read answers `ok: false` with free text; that failure throws its cause. */
function nativeReadOrThrow<T extends { ok: true }>(result: T | { ok: false; reason: string }, fallback: string): T {
  if (!result.ok) throw new Error(result.reason || fallback)
  return result
}

function nativeArchiveDone(result: { ok: boolean; reason?: string }, fallback: string): { ok: true } {
  if (!result.ok) throw new Error(result.reason || fallback)
  return { ok: true }
}

function fileUrlFromAbsolutePath(path: string): string {
  const absolutePath = path.startsWith('/') ? path : `/${path}`
  return `file://${absolutePath.split('/').map((part) => encodeURIComponent(part)).join('/')}`
}

export const PoutineNavBar = registerPlugin<PoutineNavBarPluginContract>('PoutineNavBar')

const PoutineDialog = registerPlugin<PoutineDialogPluginContract>('PoutineDialog')

/** Hosts the user allowed, stored by the dialog plugin. A missing plugin allows none. */
async function nativeApprovedConnectOrigins(): Promise<string[]> {
  try {
    const result = await PoutineDialog.approvedConnectOrigins()
    return Array.isArray(result?.origins) ? result.origins.filter((item) => typeof item === 'string') : []
  } catch (error) {
    logRuntimeError('settings.connect_origins_read_failed', error)
    return []
  }
}

const connectOriginPrompts = boundedCache<string, true>(200)

/** Ask once per host before a saved private-network model address can be connected to (SEC-1). */
async function promptForNewConnectOrigins(_before: unknown, after: unknown) {
  const approved = new Set(await nativeApprovedConnectOrigins())
  for (const origin of configuredModelHostOrigins(after)) {
    // iOS loads https only: a plain-http host is never connectable, so it is never asked about.
    if (iosPlainHttpProblem(origin)) continue
    if (approved.has(origin) || connectOriginPrompts.get(origin) === true) continue
    connectOriginPrompts.set(origin, true)
    try {
      await PoutineDialog.approveConnectOrigin({ origin })
    } catch {
      // best-effort: no native prompt, so the host stays out of connect-src
    }
  }
}

export const PoutineImage = registerPlugin<PoutineImagePluginContract>('PoutineImage')

export type BootstrapResult = {
  status: 'ready' | 'created' | 'createdWithoutGit'
  repoPath: string
  gitBackendAvailable: boolean
  /** What settling a restore a kill interrupted left in its leftovers folder (the vault-open notice). */
  restoreLeftovers?: RestoreLeftovers
}

const fallbackMobileWindowId = 'mobile_window'

function normalizeMobileWindowIdentity(value: unknown): PlatformWindowIdentity {
  const record = isRecord(value) ? value : {}
  const rawWindowId = typeof record.windowId === 'string' ? record.windowId.trim() : ''
  const rawSceneId = typeof record.sceneId === 'string' ? record.sceneId.trim() : ''
  const windowId = rawWindowId || (rawSceneId ? `ios_${stableHash(rawSceneId)}` : fallbackMobileWindowId)
  return {
    windowId,
    ...(rawSceneId ? { sceneId: rawSceneId } : {}),
    platform: 'ios',
  }
}

/**
 * The app settings of the one vault this device holds. The vault is registered under its stamped
 * `vaultId` (settings/settings.yaml), as desktop registers it: the app container's path changes on
 * an app update or reinstall, so a path-derived id would name another vault after every move. The
 * path-derived id stands only while the vault is unstamped.
 */
export function mobileAppSettingsForVaultPath(repoPath: string, windowId = fallbackMobileWindowId, stampedVaultId?: string): Record<string, unknown> {
  const normalizedPath = repoPath.trim()
  const vaultRecord = { ...vaultRecordForPath(normalizedPath), ...(stampedVaultId ? { id: stampedVaultId } : {}) }
  const vaultId = vaultRecord.id
  return {
    vaultPath: normalizedPath,
    windowId,
    vaultId,
    lastActiveVaultId: vaultId,
    lastFocusedWindowId: windowId,
    vaults: {
      [vaultId]: vaultRecord,
    },
    windows: {
      [windowId]: {
        id: windowId,
        vaultId,
        groups: [],
      },
    },
    vaultRecord,
  }
}

export const mobileAppSettingsPath = 'settings/app-settings.json'
const mobileSessionStatePath = 'settings/session-state.json'

// Renderer-initiated trust ops (revoke/forget/rotate_key/cancel) resolve the
// command promise but, unlike the desktop helper, emit no native LAN event. Mirror
// the helper by locally broadcasting the equivalent SyncEvent to all onLanSyncEvent
// subscribers so the shared renderer (auto-sync engine, event log) reacts the same
// on iOS as on desktop.
const lanSyncEventSinks = new Set<(event: SyncEvent) => void>()
function emitLocalLanSyncEvent(event: SyncEvent) {
  for (const sink of lanSyncEventSinks) {
    try { sink(event) } catch {
      // best-effort: one bad subscriber must not block the rest
    }
  }
}

/** Nothing is paired on this device yet, so there is no trust store to list. */
function isMissingTrustStoreError(error: unknown) {
  return nativePluginErrorCode('PoutineSecurity', error) === 'trust-store-missing'
}

function conflictObjectPathFromEvent(value: { id?: unknown; objectPath?: unknown }) {
  const objectPath = trimLeadingAny(stringValue(value.objectPath), '/')
  if (objectPath) return objectPath
  const id = stringValue(value.id)
  const separator = id.indexOf(':')
  return separator >= 0 ? trimLeadingAny(id.slice(separator + 1), '/') : ''
}

function conflictDecisionMayChangeVaultObject(decision: string) {
  return decision === 'keepRemote' || decision === 'keepLocal' || decision === 'applyManualMerge'
}

/** A conflict resolution commits just like a normal object edit, so fire the same
 *  event so LAN auto-sync pushes the resolution to peers immediately. */
function notifyVaultObjectCommitted() {
  try { dispatchTypedEvent('poutine:vault-object-committed', window) } catch {
    // best-effort: a missing window does not block the commit notice
  }
}

export function mobileSettingsForVaultPath(repoPath: string, persisted: Record<string, unknown> = {}, windowId = fallbackMobileWindowId, stampedVaultId?: string) {
  const normalizedPath = repoPath.trim()
  const currentVault = mobileAppSettingsForVaultPath(normalizedPath, windowId, stampedVaultId)
  const currentVaultId = String(currentVault.vaultId)
  const currentVaultRecord = currentVault.vaultRecord as { id: string; name: string; path: string; lastOpenedAt?: string }
  const seed = {
    ...persisted,
    vaultPath: normalizedPath,
    vaultId: currentVaultId,
    lastActiveVaultId: currentVaultId,
    windowId,
    lastFocusedWindowId: windowId,
  }
  const normalized = normalizeAppSettingsWithVaultIdentity(seed, { windowId })
  const existingMobileWindow = normalized.windows[windowId]
  const groups = existingMobileWindow?.groups ?? []
  const mountedIds = windowMountedVaultIds({ vaultId: currentVaultId, vaultIds: existingMobileWindow?.vaultIds })
    .filter((id) => id === currentVaultId || normalized.vaults[id])
  const { vaultIds: _staleMountedIds, ...existingWindowFields } = existingMobileWindow ?? { id: windowId, groups }
  void _staleMountedIds
  const mobileWindow = {
    ...existingWindowFields,
    id: windowId,
    vaultId: currentVaultId,
    groups,
    ...(mountedIds.length > 1 ? { vaultIds: mountedIds } : {}),
  }
  // The registry keeps the current vault plus the vaults this window has mounted beside
  // it (multi-vault M2); any other record is a stale container path and is dropped.
  const mountedRecords = Object.fromEntries(mountedIds
    .filter((id) => id !== currentVaultId)
    .map((id) => [id, normalized.vaults[id]]))
  return {
    ...normalized,
    windowId,
    vaultId: currentVaultId,
    lastActiveVaultId: currentVaultId,
    vaults: {
      ...mountedRecords,
      [currentVaultId]: currentVaultRecord,
    },
    windows: {
      ...normalized.windows,
      [windowId]: mobileWindow,
    },
    vaultRecord: currentVaultRecord,
    vaultPath: normalizedPath,
  }
}

/** Whether this web view's window is the focused one (a window without a document counts as focused). */
function windowHasFocus() {
  return typeof document === 'undefined' || typeof document.hasFocus !== 'function' || document.hasFocus()
}

function persistedMobileSettingsPatch(value: Record<string, unknown>) {
  const patch = { ...value }
  delete patch.vaultPath
  return patch
}

/**
 * Bootstrap the iOS vault. Idempotent — safe to call multiple times.
 *
 * Retries up to 4 times (50 → 150 → 350 → 750 ms) when the Capacitor bridge
 * reports the plugin as not yet registered. On iPad the native bridge can finish
 * loading the WebView slightly after the JS execution starts, so the first call
 * to PoutineVaultPlugin may arrive before capacitorDidLoad() has registered it.
 */
export function bootstrapMobileVault(): Promise<BootstrapResult> {
  if (!_bootstrapPromise) {
    const delays = [50, 150, 350, 750]
    async function attempt(remainingDelays: number[]): Promise<BootstrapResult> {
      try {
        poutineRuntimeLogger.debug('mobile_vault.bootstrap_started')
        const r = await PoutineVault.bootstrap()
        poutineRuntimeLogger.debug('mobile_vault.bootstrap_succeeded', { status: r.status, gitBackendAvailable: r.gitBackendAvailable })
        return r
      } catch (e) {
        if (remainingDelays.length > 0 && isUnimplementedPluginError(e)) {
          const [delay, ...rest] = remainingDelays
          poutineRuntimeLogger.warn('mobile_vault.bootstrap_retrying', { delayMs: delay })
          await new Promise<void>(resolve => setTimeout(resolve, delay))
          return attempt(rest)
        }
        poutineRuntimeLogger.exception('mobile_vault.bootstrap_failed', e)
        throw e
      }
    }
    _bootstrapPromise = attempt(delays)
  }
  return _bootstrapPromise
}

/** D4: hands the device locale settings (hour cycle, first weekday, region) to the app locale. */
export async function loadMobileSystemLocale(): Promise<void> {
  setSystemLocale(await PoutineVault.getLocalePreferences())
}

/** Returns 'ipad' or 'iphone'. */
export async function getMobileDeviceKind(): Promise<'ipad' | 'iphone'> {
  const { kind } = await PoutineVault.getDeviceKind()
  return kind
}

/**
 * A native event listener a synchronous caller can stop at once, even before the plugin answered.
 * `afterListen` runs once the listener is on (to read the state now). A failed listen is ignored.
 */
function activeNativeListener(
  listen: (active: () => boolean) => Promise<NativePluginListenerHandle>,
  afterListen?: (active: () => boolean) => Promise<void>,
): () => void {
  let active = true
  let remove: (() => void) | undefined
  void (async () => {
    try {
      const handle = await listen(() => active)
      remove = () => { void handle.remove() }
      if (!active) return remove()
      await afterListen?.(() => active)
    } catch {
      // best-effort: no native listener, so the caller hears nothing
    }
  })()
  return () => {
    active = false
    remove?.()
  }
}

/** A native speech event forwarded to `callback` until the returned function is called. */
function speechEventListener<E extends keyof PoutineSpeechEventMap>(eventName: E, callback: (data: PoutineSpeechEventMap[E]) => void): () => void {
  return activeNativeListener((active) => PoutineSpeech.addListener(eventName, (data) => {
    if (active()) callback(data)
  }))
}

/**
 * PlatformApi implementation for iOS (Capacitor).
 * The `root` parameter is accepted but ignored — iOS has a single fixed vault location.
 *
 * The Swift plugin expects paths RELATIVE to the vault root.
 * TS service code often passes absolute paths (e.g. root + "/" + relativePath).
 * `_rel()` strips the vault root prefix so the plugin always receives a relative path.
 */
export class CapacitorPlatformApi implements PlatformApi {
  /** Absolute vault root path — set once readAppSettings() resolves. */
  private _vaultRoot = ''
  /** Vaults mounted beside the primary one (multi-vault runtime; PoutineVault.mountVault). */
  private _mountedRoots = new Set<string>()
  private _settingsWriteQueue = serialChain()
  private _vaultChangeListeners = new Set<Parameters<Required<PlatformApi>['onVaultChanged']>[0]>()
  private _vaultReplacedListeners = new Set<(event: VaultReplacedEvent) => void>()
  private _primaryVaultListeners = new Set<(event: PrimaryVaultChangedEvent) => void>()
  private _vaultRestoredListenerRegistered = false

  private _commitTimer: ReturnType<typeof setTimeout> | null = null

  /** Serial queue for commit operations so concurrent writes don't race. */
  private _commitQueue = serialChain()
  private _lastAutoCommitError: Error | null = null
  private _windowIdentity: PlatformWindowIdentity | null = null

  /** Commit after a write to the vault at `root` (the primary or a mounted vault). */
  private _scheduleAutoCommit(root: string) {
    if (this._commitTimer !== null) clearTimeout(this._commitTimer)
    this._commitTimer = null
    void this._commitQueue.run(async () => {
      try {
        await PoutineGit.commitVault({ reason: 'save', root })
        this._lastAutoCommitError = null
        emitInvariantProbe({ type: 'commit', root: root || this._vaultRoot, ok: true })
      } catch (err) {
        this._lastAutoCommitError = asError(err)
        poutineRuntimeLogger.exception('mobile_git.auto_commit_failed', err)
        emitInvariantProbe({ type: 'commit', root: root || this._vaultRoot, ok: false })
      }
    })
  }

  private async _flushAutoCommitQueue() {
    await this._commitQueue.settled()
  }

  async keepChatsLocal(root: string) {
    return PoutineVault.keepChatsLocal({ root })
  }

  async flushVaultGitCommits(root: string) {
    void root
    await this._flushAutoCommitQueue()
    // R14: a failed autocommit stays pending for the next commit; the caller learns it failed.
    if (this._lastAutoCommitError) throw this._lastAutoCommitError
    return { ok: true as const }
  }

  async getWindowIdentity(): Promise<PlatformWindowIdentity> {
    if (this._windowIdentity) return this._windowIdentity
    if (typeof PoutineVault.getWindowIdentity === 'function') {
      try {
        this._windowIdentity = normalizeMobileWindowIdentity(await PoutineVault.getWindowIdentity())
        return this._windowIdentity
      } catch (error) {
        poutineRuntimeLogger.exception('mobile_window.identity_unavailable', error)
      }
    }
    this._windowIdentity = normalizeMobileWindowIdentity({})
    return this._windowIdentity
  }

  /**
   * Convert an absolute vault path to a relative one for the Swift plugin.
   * If the path is already relative (does not start with the vault root), it is returned as-is.
   */
  private _rel(path: string): string {
    if (this._vaultRoot) {
      for (const rootAlias of vaultRootAliases(this._vaultRoot)) {
        const prefix = trimTrailingAny(rootAlias, '/') + '/'
        if (path.startsWith(prefix)) return path.slice(prefix.length)
      }
      // Already relative (no vault root prefix and no leading slash)
      if (!path.startsWith('/')) return path
      // Absolute path that doesn't match vault root — guard against writing outside vault
      poutineRuntimeLogger.error('mobile_path.outside_vault_root', { path, vaultRoot: this._vaultRoot })
      throw new Error(`Path "${path}" is outside vault root "${this._vaultRoot}"`)
    }
    // _vaultRoot not yet set (bootstrap not complete). Safe only for relative paths.
    if (path.startsWith('/')) {
      poutineRuntimeLogger.error('mobile_path.vault_root_missing', { path })
      throw new Error('Vault root not initialised — call readAppSettings() before any file operation')
    }
    return path
  }

  /** The mounted (non-primary) vault containing `path`, or ''. */
  private _mountedRootFor(path: string): string {
    for (const root of this._mountedRoots) {
      if (vaultRootAliases(root).some((alias) => path === alias || path.startsWith(`${alias}/`))) return root
    }
    return ''
  }

  /** The primary vault's root as this window knows it. Every native vault call names its vault:
   *  native never resolves a relative path against whatever vault is primary now (another
   *  window may have switched it; this window's root stays mounted for it until it follows). */
  private _primaryRoot(): string {
    if (!this._vaultRoot) throw new Error('Vault root not initialised — call readAppSettings() before any file operation')
    return this._vaultRoot
  }

  /** A native file call's target: the path relative to its vault and that vault's `root`. */
  private _target(path: string): { path: string; root: string } {
    const root = this._mountedRootFor(path)
    if (!root) return { path: this._rel(path), root: this._primaryRoot() }
    const alias = vaultRootAliases(root).find((candidate) => path.startsWith(`${candidate}/`))
    return { path: alias ? path.slice(alias.length + 1) : '', root }
  }

  /**
   * This window's spelling of the vault whose root is `root` in any spelling (`/private/var/…`
   * for `/var/…`): the primary's or a mounted vault's own root, or '' when this window has no
   * vault there (a path inside a vault is not its root).
   */
  private _openVaultRoot(root: string): string {
    const aliases = vaultRootAliases(canonicalVaultRoot(root))
    const isRoot = (open: string) => vaultRootAliases(canonicalVaultRoot(open)).some((alias) => aliases.includes(alias))
    if (this._vaultRoot && isRoot(this._vaultRoot)) return this._vaultRoot
    return [...this._mountedRoots].find(isRoot) ?? ''
  }

  /** `{ root }` of the vault at `root`: a mounted vault's own spelling, else the primary. */
  private _rootArg(root: string): { root: string } {
    const mounted = this._mountedRootFor(canonicalVaultRoot(root))
    return mounted && sameVaultRoot(mounted, root) ? { root: mounted } : { root: this._primaryRoot() }
  }

  /**
   * The vault a git-archive call names. A root this window has open keeps that
   * spelling. Any other path is passed unchanged so native can refuse it: this
   * window's vault must not stand in for a root that is not mounted.
   */
  private _archiveRoot(root: string): string {
    const canonical = canonicalVaultRoot(root)
    if (this._vaultRoot && vaultRootAliases(this._vaultRoot).includes(canonical)) return this._vaultRoot
    const mounted = this._mountedRootFor(canonical)
    if (mounted) return mounted
    return canonical || root
  }

  /** Archive plugin requests carry `root`. The generated contract does not list it on these methods. */
  private _callVaultArchive<R>(
    method: (options: never) => Promise<R>,
    options: { root: string; path?: string },
  ): Promise<R> {
    const payload = options.path === undefined ? { root: options.root } : { path: options.path, root: options.root }
    return (method as (options: { root: string; path?: string }) => Promise<R>)(payload)
  }

  /** Multi-vault runtime: mount a vault beside the primary one (native registry + its git repo). */
  async watchVault(root: string): Promise<VaultWatchResult> {
    const canonical = canonicalVaultRoot(root)
    if (!canonical) return { ok: true }
    // The primary is mounted natively already; the call still runs its format gate (IN10).
    const primary = Boolean(this._vaultRoot && sameVaultRoot(canonical, this._vaultRoot))
    let mounted: { readOnly?: string }
    try {
      mounted = await PoutineVault.mountVault({ root: canonical })
    } catch (error) {
      // The plugin rejects with a typed reason code (SE3): an expired bookmark never reads as
      // "open in another instance", which iOS cannot have.
      return { ok: false, reason: vaultMountFailureReason(nativePluginErrorCode('PoutineVault', error)) }
    }
    if (!primary) this._mountedRoots.add(canonical)
    if (mounted.readOnly) return { ok: true, readOnly: mounted.readOnly }
    const restoreLeftovers = primary && !_bootstrapLeftoversAnswered ? (await _bootstrapPromise?.catch((error: unknown) => { logRuntimeError('vault.bootstrap_leftovers_failed', error); return null }))?.restoreLeftovers : undefined
    if (primary) _bootstrapLeftoversAnswered = true
    return restoreLeftovers ? { ok: true, restoreLeftovers } : { ok: true }
  }

  async unwatchVault(root: string) {
    const canonical = canonicalVaultRoot(root)
    if (!canonical || !this._mountedRoots.has(canonical)) return { ok: true as const }
    try {
      await PoutineVault.unmountVault({ root: canonical })
      this._mountedRoots.delete(canonical)
    } catch (error) {
      // vault:unwatch's result is only `{ ok: true }`. The log is the failure; the root stays mounted so a later unwatch retries.
      poutineRuntimeLogger.exception('mobile_vault.unmount_failed', error)
    }
    return { ok: true as const }
  }

  /** Multi-vault runtime: the mounted vault's own LAN engine (per-vault sync context). */
  async lanSyncMountRepo(root: string) {
    await PoutineLanSync.addRepo({ repoPath: canonicalVaultRoot(root) })
    return { ok: true as const }
  }

  async lanSyncUnmountRepo(root: string) {
    await PoutineLanSync.removeRepo({ repoPath: canonicalVaultRoot(root) })
    return { ok: true as const }
  }

  async lanSyncForgetRepo(root: string) {
    await PoutineLanSync.forgetRepo({ repoPath: canonicalVaultRoot(root) })
    return { ok: true as const }
  }

  /** `root`: the vault that changed (default: the primary). */
  private _notifyVaultChanged(relativePath: string, event: VaultChangeEvent['event'], source: VaultChangeSource, root = this._vaultRoot) {
    if (!root || this._vaultChangeListeners.size === 0) return
    const change = vaultChangeEvent(root, relativePath, event, source)
    for (const listener of this._vaultChangeListeners) listener(change.root, change)
  }

  private _notifyVaultReplaced(event: VaultReplacedEvent) {
    if (this._vaultReplacedListeners.size === 0) return
    for (const listener of this._vaultReplacedListeners) listener({ ...event, root: trimTrailingAny(event.root, '/') })
  }

  /** Another window chose another primary vault (APP-5: the process has one). This window's
   *  primary is the new one from now on; the old one stays mounted for it (native keeps it
   *  mounted for every window), so writes of what this window still shows land there, until
   *  the app's switch unmounts it (`unwatchVault`). */
  private _followPrimaryVault(event: { root?: unknown; previousRoot?: unknown; thisWindow?: unknown }) {
    if (event.thisWindow === true || typeof event.root !== 'string' || !event.root) return
    const root = trimTrailingAny(event.root, '/')
    if (this._vaultRoot && sameVaultRoot(root, this._vaultRoot)) return
    const previous = typeof event.previousRoot === 'string' && event.previousRoot ? event.previousRoot : this._vaultRoot
    if (previous && !sameVaultRoot(previous, root)) this._mountedRoots.add(canonicalVaultRoot(previous))
    this._vaultRoot = root
    for (const listener of this._primaryVaultListeners) listener({ root, previousRoot: previous })
  }

  private _registerVaultListeners() {
    if (this._vaultRestoredListenerRegistered) return
    this._vaultRestoredListenerRegistered = true
    if (!('addListener' in PoutineVault) || typeof PoutineVault.addListener !== 'function') return
    // A restore in any window fires 'vaultRestored' in every window (APP-5), naming the vault it
    // replaced: the platform-neutral vault replacement signal.
    void PoutineVault.addListener('vaultRestored', (data) => {
      const root = typeof data?.root === 'string' && data.root ? data.root : this._vaultRoot
      if (!root) return
      this._notifyVaultReplaced({ root, reason: 'backup-restore', backupPath: typeof data?.backupPath === 'string' ? data.backupPath : undefined })
    })
    void PoutineVault.addListener('primaryVaultChanged', (data) => this._followPrimaryVault(data ?? {}))
    // A vault that took a peer's id through LAN sync: its device-local settings move to that id
    // now, inside this window's settings queue (src/domain/vaultIdAdoption.ts; Electron main does
    // the same for the desktop). Every window runs it; a second run finds nothing to move.
    if (isNativePluginAvailable('PoutineLanSync')) {
      void PoutineLanSync.addListener('lanSyncEvent', (data) => {
        const event = data as unknown as SyncEvent
        carryAdoptedVaultSettings(event, (patchFor) => this._writeSettingsPatch([...vaultKeyedSettingKeys], patchFor))
          ?.catch((error: unknown) => logRuntimeError('lan_sync.vault_settings_carry_failed', error))
        // The relay refuses the adopted id: the old id's remote sync token goes with its dropped settings (idempotent).
        const adoption = vaultIdAdoptionFrom(event)
        if (adoption) this.deleteRemoteSyncToken(adoption.previousVaultId).catch((error: unknown) => logRuntimeError('lan_sync.remote_token_delete_failed', error))
      })
    }
  }

  /** The process's primary vault changed in another window: the app switches this window to it. */
  onPrimaryVaultChanged(callback: (event: PrimaryVaultChangedEvent) => void) {
    this._primaryVaultListeners.add(callback)
    return () => { this._primaryVaultListeners.delete(callback) }
  }

  async readAppSettings() {
    this._registerVaultListeners()
    const { repoPath } = await bootstrapMobileVault()
    this._vaultRoot = trimTrailingAny(repoPath, '/')
    const { windowId } = await this.getWindowIdentity()
    const persisted = mergeAppSettingsWithSessionState(
      await this._readPersistedAppSettings(),
      await this._readPersistedSessionState(),
    )
    const settings = mobileSettingsForVaultPath(repoPath, persisted, windowId, await this._stampedVaultId())
    // The renderer CSP's connect policy (SEC-1): installed once, from hosts the
    // user allowed in the native store, before any vault content renders.
    if (typeof document !== 'undefined') installMobileConnectPolicy(settings, document, import.meta.env.DEV ? 'development' : 'production', await nativeApprovedConnectOrigins())
    return settings
  }

  // Remote Sync (docs/shared-vaults-design.md, decision 5): the iPhone and iPad sync the vault's
  // git remote themselves; the token is kept in the Keychain by vault key, never read back.
  async remoteSyncTokenStatus(vaultKey: string) {
    if (!isNativePluginAvailable('PoutineLanSync')) return { saved: false }
    return PoutineLanSync.remoteTokenStatus({ vaultKey })
  }

  async setRemoteSyncToken(vaultKey: string, token: string) {
    await PoutineLanSync.setRemoteToken({ vaultKey, token })
    return { ok: true as const }
  }

  async deleteRemoteSyncToken(vaultKey: string) {
    await PoutineLanSync.deleteRemoteToken({ vaultKey })
    return { ok: true as const }
  }

  // People directory (H2): the token is saved in the Keychain bound to
  // `origin` and never read back; lookups run natively.
  async peopleDirectoryTokenStatus(vaultKey: string) {
    return PoutinePeopleDirectory.tokenStatus({ vaultKey })
  }

  async setPeopleDirectoryToken(request: PeopleDirectoryTokenRequest) {
    return PoutinePeopleDirectory.setToken({ vaultKey: request.vaultKey, origin: request.origin, token: request.token })
  }

  async deletePeopleDirectoryToken(vaultKey: string) {
    return PoutinePeopleDirectory.deleteToken({ vaultKey })
  }

  async peopleDirectoryLookup(request: PeopleDirectoryLookupRequest) {
    return peopleDirectoryResponseFromNative(await PoutinePeopleDirectory.lookup(nativePeopleDirectoryLookupRequest(request)))
  }

  /** A note's remote image, downloaded natively when it is inserted (SEC-2; PoutineImage.fetchRemote). */
  async fetchRemoteImage(url: string): Promise<RemoteImageFetchResult> {
    const result = await PoutineImage.fetchRemote({ url })
    if (result.ok && result.data && result.mimeType) return { ok: true, bytes: base64ToBytes(result.data), mimeType: result.mimeType }
    return { ok: false, reason: result.reason ?? 'network', ...(result.status ? { status: result.status } : {}) }
  }

  /** A page image read with Apple Vision (PoutineImage.recognizePage): text, Markdown and positioned blocks. */
  async recognizePage(bytes: Uint8Array): Promise<RecognizedPage> {
    const { text, markdown, blocks } = await PoutineImage.recognizePage({ data: bytesToBase64(bytes) })
    return { engine: 'apple-vision', text, markdown, blocks }
  }

  /** A photographed page found and straightened (PoutineImage.correctDocument): JPEG bytes, null when no page is found. */
  async correctDocumentImage(bytes: Uint8Array): Promise<Uint8Array | null> {
    const { data } = await PoutineImage.correctDocument({ data: bytesToBase64(bytes) })
    return data ? base64ToBytes(data) : null
  }

  /** Any image taken in as a D4 page, drawn in the web view (src/services/pageImageNormalize.ts). */
  async normalizePageImage(bytes: Uint8Array, mimeType: string): Promise<CapturedPage> {
    return normalizePageImageInWebView(bytes, mimeType)
  }

  /** Pages from the camera (PoutineImage.capturePages): the document scanner or one photo. Rejects with code `camera-unavailable` without a camera. */
  async capturePages(request: CapturePagesRequest): Promise<CapturePagesResult> {
    const result = await PoutineImage.capturePages({ mode: request.mode })
    if (!result.pages?.length) return { cancelled: true }
    return { pages: result.pages.map((page) => ({ bytes: base64ToBytes(page.data), width: page.width, height: page.height, mimeType: 'image/jpeg' as const })) }
  }

  async deviceIdentity() {
    const { deviceId } = await PoutineVault.getDeviceInfo()
    if (!deviceId) throw new Error('The device id is unavailable.')
    return { deviceId }
  }

  async getBluetoothDeviceInfo() {
    return PoutineVault.getDeviceInfo()
  }

  async getBluetoothDevicePublicKey() {
    const normalize = (value: { publicKey: string; keyAgreementPublicKey: string }) => ({
      publicKey: value.publicKey,
      syncKeyAgreementPublicKey: value.keyAgreementPublicKey,
    })
    try {
      return normalize(await PoutineSecurity.getDevicePublicKey())
    } catch {
      return normalize(await PoutineSecurity.generateDeviceKeyPair())
    }
  }

  /** ST3: a damaged settings file is kept aside once and reported; a blocked one is never written this session. */
  private _settingsRecovery: AppSettingsRecovery = { state: 'none' }
  private _settingsRecoveryReported = false
  private readonly _blockedSettingsFiles = new Map<string, string>()

  /** The primary vault's stamped `vaultId`, or undefined while unstamped or unreadable (desktop's `stampedVaultId`). */
  private async _stampedVaultId(): Promise<string | undefined> {
    try {
      const { content } = await PoutineVault.readFile({ path: vaultSettingsRelativePath, root: this._primaryRoot() })
      return vaultIdFromSettingsYaml(content)
    } catch (error) {
      if (!isMissingFileError(error)) logRuntimeError('vault.stamped_id_unreadable', error)
      return undefined
    }
  }

  private async _readSettingsFile(path: string) {
    const root = this._primaryRoot()
    const { values, recovery } = await readMobileSettingsFile(path, {
      read: async (file) => (await PoutineVault.readFile({ path: file, root })).content,
      write: async (file, content) => { await PoutineVault.writeFile({ path: file, root, content }) },
    })
    if (recovery.state === 'blocked') this._blockedSettingsFiles.set(path, recovery.reason)
    this._settingsRecovery = firstSettingsRecovery(this._settingsRecovery, recovery)
    return values
  }

  private async _writeSettingsFile(path: string, content: string) {
    const blocked = this._blockedSettingsFiles.get(path)
    if (blocked) throw new Error(blocked)
    await PoutineVault.writeFile({ path, root: this._primaryRoot(), content })
  }

  globalShortcutStatus(): Promise<GlobalShortcutStatus[]> {
    return Promise.resolve([])
  }

  /** A repair of the settings files is reported once (this web view's first ask); a blocked file every time. */
  async appSettingsRecovery(): Promise<AppSettingsRecovery> {
    await this._readPersistedAppSettings()
    await this._readPersistedSessionState()
    const recovery = this._settingsRecovery
    if (recovery.state === 'none' || recovery.state === 'blocked') return recovery
    if (this._settingsRecoveryReported) return { state: 'none' }
    this._settingsRecoveryReported = true
    return recovery
  }

  private async _readPersistedAppSettings() {
    return sanitizeDurableAppSettings(await this._readSettingsFile(mobileAppSettingsPath))
  }

  /** Device-local session state (git-excluded, app-local — PROD-2: no migration out of app-settings.json). */
  private async _readPersistedSessionState() {
    return sanitizeSessionState(await this._readSettingsFile(mobileSessionStatePath))
  }

  private async _writePersistedSettingsState(rawNext: Record<string, unknown>, currentDurable: Record<string, unknown>, currentSession: Record<string, unknown>) {
    const { durable: durablePatch, session: sessionPatch } = splitAppSettingsByDurability(rawNext)
    // Every iPad window shares these files (APP-5): what one window stamps per call must not flip
    // them back and forth. Its own scene id (`windowId`) is derived at read time, never stored;
    // `lastFocusedWindowId` moves only when the window writing is the focused one.
    const { windowId: _sceneWindowId, ...durableShared } = durablePatch
    void _sceneWindowId
    const persistableNext = withoutNonRendererKeys(sanitizeDurableAppSettings(durableShared))
    const sessionNext = sanitizeSessionState(sessionPatch)
    if (typeof currentSession.lastFocusedWindowId === 'string' && currentSession.lastFocusedWindowId && !windowHasFocus()) {
      sessionNext.lastFocusedWindowId = currentSession.lastFocusedWindowId
    }
    const { windowId: _storedWindowId, ...currentShared } = currentDurable
    void _storedWindowId
    const currentPersistable = sanitizeDurableAppSettings(currentShared)
    const currentSessionState = sanitizeSessionState(currentSession)
    if (stableJsonValue(persistableNext) !== stableJsonValue(currentPersistable)) {
      await this._writeSettingsFile(mobileAppSettingsPath, `${JSON.stringify(persistableNext, null, 2)}\n`)
    }
    if (stableJsonValue(sessionNext) !== stableJsonValue(currentSessionState)) {
      await this._writeSettingsFile(mobileSessionStatePath, `${JSON.stringify(sessionNext, null, 2)}\n`)
    }
  }

  private _enqueueSettingsWrite<T>(operation: () => Promise<T>): Promise<T> {
    return this._settingsWriteQueue.run(operation)
  }

  private async _readSettingsWriteContext(sessionId?: string) {
    const repoPath = this._vaultRoot || (await bootstrapMobileVault()).repoPath
    this._vaultRoot = trimTrailingAny(repoPath, '/')
    const windowId = sessionId ?? (await this.getWindowIdentity()).windowId
    const currentDurable = await this._readPersistedAppSettings()
    const currentSession = await this._readPersistedSessionState()
    const stampedVaultId = await this._stampedVaultId()
    // A write normalizes under the vault identity its read did.
    const settingsFor = (persisted: Record<string, unknown>, id: string) => mobileSettingsForVaultPath(repoPath, persisted, id, stampedVaultId)
    const current: Record<string, unknown> = settingsFor(mergeAppSettingsWithSessionState(currentDurable, currentSession), windowId)
    return { windowId, settingsFor, currentDurable, currentSession, current }
  }

  async writeAppSettings(patch: Record<string, unknown>) {
    return this._writeSettingsPatch(Object.keys(patch ?? {}), () => patch)
  }

  /** ST1: one map setting's entries changed on the current map, inside the settings write queue. */
  async writeAppSettingsEntries(key: string, change: AppSettingsEntriesChange) {
    return this._writeSettingsPatch([key], (current) => ({ [key]: withMapEntries(current[key], change) }))
  }

  private async _writeSettingsPatch(keys: string[], patchFor: (current: Record<string, unknown>) => Record<string, unknown>) {
    const volatileKeys = keys.filter(isVolatileAppSettingKey)
    if (volatileKeys.length > 0) {
      throw new Error(`Volatile window session keys must be written through window session APIs: ${volatileKeys.join(', ')}`)
    }
    for (const key of keys) if (!mayWriteSetting(key, 'renderer') && settingsTable.settings[key]) throw new SettingWriteRefused(`"${key}" is not written by the renderer.`)
    return this._enqueueSettingsWrite(async () => {
      const { settingsFor, windowId, currentDurable, currentSession, current } = await this._readSettingsWriteContext()
      const next = settingsFor({ ...current, ...patchFor(current) }, windowId)
      await this._writePersistedSettingsState(persistedMobileSettingsPatch(next), currentDurable, currentSession)
      await promptForNewConnectOrigins(current, next)
      return { ok: true as const }
    })
  }

  async saveWindowTabLayout(request: SaveWindowTabLayoutRequest): Promise<SaveWindowTabLayoutResult> {
    const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
    const vaultId = typeof request.vaultId === 'string' ? request.vaultId.trim() : ''
    if (!sessionId) throw new Error('Missing window session id.')
    if (!vaultId) throw new Error('Missing vault id.')
    if (!isPersistedTabLayout(request.layout)) throw new Error('Invalid tab layout.')
    return this._enqueueSettingsWrite(async () => {
      const { settingsFor, currentDurable, currentSession, current } = await this._readSettingsWriteContext(sessionId)
      const normalized = normalizeAppSettingsWithVaultIdentity(current, { windowId: sessionId })
      const existingSession = normalized.windows[sessionId]
      const session = savedWindowSessionFromTabLayout({
        id: sessionId,
        vaultId,
        tabLayout: request.layout,
        existing: existingSession,
        sidebar: savedWindowSidebarFromValue(request.sidebar),
      })
      const next = settingsFor({
        ...current,
        lastFocusedWindowId: sessionId,
        lastActiveVaultId: vaultId,
        windows: mergeSavedWindowSessions(normalized.windows, { [sessionId]: session }),
      }, sessionId)
      await this._writePersistedSettingsState(persistedMobileSettingsPatch(next), currentDurable, currentSession)
      return { ok: true as const }
    })
  }

  /** The window's mounted vault set, primary first (multi-vault M2). */
  async saveWindowMountedVaults(request: SaveWindowMountedVaultsRequest): Promise<SaveWindowTabLayoutResult> {
    const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
    if (!sessionId) throw new Error('Missing window session id.')
    const vaultIds = Array.isArray(request.vaultIds) ? request.vaultIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim())) : []
    return this._enqueueSettingsWrite(async () => {
      const { settingsFor, currentDurable, currentSession, current } = await this._readSettingsWriteContext(sessionId)
      const records = vaultRecordsFromRequest(request.vaults)
      const registered = { ...current, vaults: { ...normalizeAppSettingsWithVaultIdentity(current).vaults, ...records } }
      const normalized = normalizeAppSettingsWithVaultIdentity(registered, { windowId: sessionId })
      const next = settingsFor({
        ...registered,
        windows: mergeSavedWindowSessions(normalized.windows, { [sessionId]: { id: sessionId, vaultIds } }),
      }, sessionId)
      await this._writePersistedSettingsState(persistedMobileSettingsPatch(next), currentDurable, currentSession)
      return { ok: true as const }
    })
  }

  async resetViewState(options: ResetViewStateRequest): Promise<SaveWindowTabLayoutResult> {
    if (!isPersistedTabLayout(options.layout)) throw new Error('Invalid tab layout.')
    return this._enqueueSettingsWrite(async () => {
      const { settingsFor, windowId, currentDurable, currentSession, current } = await this._readSettingsWriteContext()
      const normalized = normalizeAppSettingsWithVaultIdentity(current, { windowId })
      const existingSession = normalized.windows[windowId]
      // The reset layout keeps the Settings tab, so it is restored on the next launch.
      const nextWindows = mergeSavedWindowSessions(normalized.windows, {
        [windowId]: savedWindowSessionFromTabLayout({
          id: windowId,
          vaultId: existingSession?.vaultId || normalized.lastActiveVaultId || '',
          tabLayout: options.layout,
          existing: existingSession,
        }),
      })
      const next = settingsFor({
        ...current,
        layoutDensity: options.layoutDensity,
        fontScalePercent: Number.isFinite(options.fontScalePercent) ? options.fontScalePercent : 0,
        lastFocusedWindowId: windowId,
        windows: nextWindows,
      }, windowId)
      await this._writePersistedSettingsState(persistedMobileSettingsPatch(next), currentDurable, currentSession)
      return { ok: true as const }
    })
  }

  async requestNotificationPermission() {
    const permission = await PoutineNotify.requestPermission()
    return permission.granted ? { granted: true as const } : { granted: false as const, reason: 'denied' as const }
  }

  /** C5: the native notification owner (NotificationPrivacyOwner) decides what a local notification shows from this. */
  reportLockState(locked: boolean) {
    void PoutineNotify.setLockState({ locked }).catch((error: unknown) => logRuntimeError('notify.lock_state_failed', error))
  }

  async notify(payload: { title?: string; body?: string; command?: unknown }) {
    const permission = await PoutineNotify.getPermissionState()
    if (!permission.granted) return { ok: false as const, reason: 'not-permitted' as const }
    const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : 'Poutine'
    const body = typeof payload.body === 'string' ? payload.body.trim() : ''
    const extra = payload.command && typeof payload.command === 'object' ? { command: payload.command as Record<string, unknown> } : undefined
    await PoutineNotify.schedule(extra ? { title, body, extra } : { title, body })
    return { ok: true as const }
  }

  async chooseVault(options?: { initialPath?: string }) {
    const initialPath = options?.initialPath?.trim() || this._vaultRoot || undefined
    const { path, previousRoot } = await PoutineVault.chooseVault(initialPath ? { initialPath } : undefined)
    if (!path) return null
    // The old primary stays mounted for this window (native keeps it so) until the switch's
    // unwatchVault: the edits the switch flushes first still land in it.
    const previous = previousRoot || this._vaultRoot
    if (previous && !sameVaultRoot(previous, path)) this._mountedRoots.add(canonicalVaultRoot(previous))
    this._vaultRoot = trimTrailingAny(path, '/')
    return path
  }

  /** Multi-vault M2: pick a folder to mount beside the primary vault (the primary is not switched). */
  async pickVaultFolder() {
    if (typeof PoutineVault.pickVaultFolder !== 'function') return null
    const { path } = await PoutineVault.pickVaultFolder()
    return path ? trimTrailingAny(path, '/') : null
  }

  async listMountedFolderGrants() {
    if (typeof PoutineVault.listMountedFolderGrants !== 'function') return { grants: [] }
    return PoutineVault.listMountedFolderGrants()
  }

  async forgetMountedFolderGrant(path: string) {
    if (typeof PoutineVault.forgetMountedFolderGrant === 'function') await PoutineVault.forgetMountedFolderGrant({ path })
    return { ok: true as const }
  }

  /** Native lists answer vault-relative paths, and a relative path reads from the primary:
   *  a mounted vault's listed paths are made absolute so they read back from that vault. */
  private _listedPaths<T extends { path: string }>(rootArg: { root: string }, files: T[]): T[] {
    const mounted = rootArg.root
    if (!this._mountedRootFor(canonicalVaultRoot(mounted))) return files
    return files.map((file) => (file.path.startsWith('/') ? file : { ...file, path: `${mounted}/${file.path}` }))
  }

  async listDirectory(root: string, path: string) {
    const { entries } = await PoutineVault.listDirectory({ ...this._rootArg(root), path })
    return entries
  }

  async listMarkdown(root: string) {
    const rootArg = this._rootArg(root)
    const { files } = await PoutineVault.listMarkdown(rootArg)
    return this._listedPaths(rootArg, files)
  }

  async listFiles(root: string) {
    const rootArg = this._rootArg(root)
    const { files } = await PoutineVault.listFiles(rootArg)
    return this._listedPaths(rootArg, files)
  }

  async listChatFiles(root: string) {
    const rootArg = this._rootArg(root)
    const { files } = await PoutineVault.listChatFiles(rootArg)
    return this._listedPaths(rootArg, files)
  }

  async readFile(path: string) {
    const { content } = await PoutineVault.readFile(this._target(path))
    return content
  }

  async readFileTail(path: string, maxBytes: number) {
    const { content, truncated } = await PoutineVault.readFileTail({ ...this._target(path), maxBytes })
    return { content, truncated }
  }

  async readBinaryFile(path: string) {
    const { data } = await PoutineVault.readBinaryFile(this._target(path))
    // A Uint8Array, not Array.from(...): a plain number[] costs roughly 8
    // bytes or more per byte through structured clone, ballooning memory for
    // large attachments (reports/data-views.md finding 14).
    return base64ToBytes(data)
  }

  async fileExists(path: string) {
    const { exists } = await PoutineVault.fileExists(this._target(path))
    return exists
  }

  async writeFile(path: string, content: string) {
    const { path: relativePath, root } = this._target(path)
    await PoutineVault.writeFile({ path: relativePath, content, root })
    if (!isRuntimeDiagnosticPath(relativePath)) {
      this._scheduleAutoCommit(root)
    }
    return { ok: true as const }
  }

  /** Compare-before-write (vault save boundary): the native write job compares the file on
   *  disk with `expectedRevision` (or create-only for `null`) inside the vault's write queue,
   *  so no native writer can change it between the check and the write (STORE-9). */
  async writeFileIfUnchanged(path: string, content: string, expectedRevision: VaultWriteExpectedRevision): Promise<VaultConditionalWriteResult> {
    const { path: relativePath, root } = this._target(path)
    const result = await PoutineVault.writeFile({
      path: relativePath,
      content,
      root,
      ...(expectedRevision === null ? { createOnly: true } : { expectedRevision }),
    })
    if (!result.ok) return { ok: false, reason: result.reason, currentRevision: result.currentRevision }
    if (!isRuntimeDiagnosticPath(relativePath)) this._scheduleAutoCommit(root)
    return { ok: true }
  }

  async appendFile(path: string, content: string) {
    const { path: relativePath, root } = this._target(path)
    await PoutineVault.appendFile({ path: relativePath, content, root })
    if (!isRuntimeDiagnosticPath(relativePath)) {
      this._scheduleAutoCommit(root)
    }
    return { ok: true as const }
  }

  onMemoryWarning(callback: (event: { at?: string; level?: string; message?: string }) => void): () => void {
    return activeNativeListener((active) => PoutineDiagnostics.addListener('memoryWarning', (data) => {
      if (!active()) return
      callback({
        at: typeof data.at === 'string' ? data.at : undefined,
        level: typeof data.level === 'string' ? data.level : undefined,
        message: typeof data.message === 'string' ? data.message : undefined,
      })
    }))
  }

  /** NWPathMonitor through PoutineDiagnostics (D2): every change, then the state now. No plugin: nothing, so the state stays unknown. */
  onNetworkReachability(callback: (state: NetworkReachability) => void): () => void {
    return activeNativeListener(
      (active) => PoutineDiagnostics.addListener('networkReachabilityChanged', (data) => {
        if (active()) callback(data.state)
      }),
      async (active) => {
        const now = await PoutineDiagnostics.networkReachability()
        if (active()) callback(now.state)
      },
    )
  }

  async writeBinaryFile(path: string, bytes: Uint8Array) {
    const { path: relativePath, root } = this._target(path)
    await PoutineVault.writeBinaryFile({ path: relativePath, data: bytesToBase64(bytes), root })
    this._scheduleAutoCommit(root)
    return { ok: true as const }
  }

  async deleteFile(path: string) {
    const { path: relativePath, root } = this._target(path)
    await PoutineVault.deleteFile({ path: relativePath, root })
    this._scheduleAutoCommit(root)
    return { ok: true as const }
  }

  async moveFile(fromPath: string, toPath: string) {
    const from = this._target(fromPath)
    const to = this._target(toPath)
    if (from.root !== to.root) throw new Error('A file cannot be moved between vaults.')
    await PoutineVault.moveFile({ fromPath: from.path, toPath: to.path, root: from.root })
    this._scheduleAutoCommit(from.root)
    return { ok: true as const }
  }

  async fileBatch(root: string, ops: VaultBatchIpcOp[]) {
    return PoutineVault.fileBatch({ ...this._rootArg(root), ops: ops.map(({ agentRunId: _ignored, ...op }) => op) })
  }

  async pathExists(path: string) {
    const { exists } = await PoutineVault.pathExists(this._target(path))
    return exists
  }

  // ─── The device index (READ-6): the app's DeviceIndexOwner, read over `poutine-index:` ───

  /** This page's port into the native index owner: reads over the `poutine-index:` scheme, broadcasts as `indexChanged`. */
  openIndexServicePort() {
    return createSchemeFetchPort({
      baseUrl: poutineIndexSchemeBase,
      subscribe: (listener) => {
        let active = true
        let remove: (() => void) | undefined
        void (async () => {
          try {
            const handle = await PoutineVault.addListener('indexChanged', (event) => {
              if (active) listener(event as IndexChangedEvent)
            })
            remove = () => { void handle.remove() }
            if (!active) remove()
          } catch {
            // best-effort: no native listener, so the caller hears nothing
            return
          }
          if (active) await this._seedOpenIndexVersions(listener, () => active)
        })()
        return () => {
          active = false
          remove?.()
        }
      },
    })
  }

  /**
   * The owner may already hold a version this page never heard (READ-2, READ-6): the launch
   * build broadcasts before `indexChanged` has a listener, and a subscribe does not replay it.
   * A delete then waits for that version and stays blocked while list reads already work.
   * Deliver each open vault's current version once the listener is attached. A batch that
   * changed nothing is not delivered: the delete gate does not wait for one. A later
   * broadcast still arrives on `listener`.
   */
  private async _seedOpenIndexVersions(listener: (event: IndexChangedEvent) => void, active: () => boolean): Promise<void> {
    let roots = [this._vaultRoot, ...this._mountedRoots].filter((root) => root.length > 0)
    if (roots.length === 0) {
      try {
        const path = trimTrailingAny((await PoutineVault.getVaultRoot()).path, '/')
        if (path) roots = [path]
      } catch {
        // best-effort: this page has no vault root yet, so the next broadcast still delivers the version
        return
      }
    }
    for (const root of roots) {
      if (!active()) return
      try {
        const indexed = (await PoutineVault.indexVaultIndexed({ root })).indexed
        if (!active() || !indexed || indexed.changed <= 0) continue
        if (typeof indexed.vaultId !== 'string' || typeof indexed.indexVersion !== 'number') continue
        listener({ vaultId: indexed.vaultId, indexVersion: indexed.indexVersion, changed: [{ kind: '*' }], source: 'catch-up' })
      } catch {
        // best-effort: the next broadcast still delivers this vault
      }
    }
  }

  async indexServiceVaultReady(root: string): Promise<DeviceIndexVaultReady> {
    return await PoutineVault.indexVaultReady(this._rootArg(root))
  }

  async indexServiceIndexed(root: string): Promise<DeviceIndexIndexed | null> {
    return (await PoutineVault.indexVaultIndexed(this._rootArg(root))).indexed ?? null
  }

  async rebuildVaultInIndexService(root: string): Promise<DeviceIndexIndexed | null> {
    return (await PoutineVault.rebuildVaultIndex(this._rootArg(root))).indexed ?? null
  }

  async indexedCopyOriginal(vaultId: string, root: string): Promise<string | null> {
    return (await PoutineVault.indexedCopyOriginal({ vaultId, ...this._rootArg(root) })).root ?? null
  }

  /** Whether the vault's history is being saved (SD3): its native write queue's commit health. */
  async vaultCommitHealth(root: string) {
    return vaultCommitHealthFromNative(await PoutineGit.vaultCommitHealth(this._rootArg(root)))
  }

  async retryVaultCommits(root: string) {
    return vaultCommitHealthFromNative(await PoutineGit.retryVaultCommits(this._rootArg(root)))
  }

  /**
   * The notice channel on iOS (the desktop's `app:notice`): native events as the notice events main
   * would send. A vault this window has not opened is left out, as the desktop sends a vault's event
   * only to its own windows: this window has no spelling for it (its notice would never resolve once
   * the vault is opened here under the window's spelling) and its Retry would name the primary vault.
   * A window reads a vault's commit health when it opens it (`useVaultCommitHealthNotices`).
   * - SD3: the commit health changes of every vault open here, each named by this window's one spelling
   *   of its root (native names the queue's resolved root).
   * - SE4: each batch of the device index that added or cleared a vault file's read error. `readPaths`
   *   absent: the batch read every file, so every read-error notice of the vault the batch did not
   *   fail resolves (a sweep event).
   */
  onNotice(callback: (event: unknown) => void) {
    let active = true
    const health = PoutineGit.addListener('vaultCommitHealth', (data) => {
      if (!active) return
      const root = this._openVaultRoot(data.root)
      if (root) callback(commitHealthNoticeEvent(root, vaultCommitHealthFromNative(data.health)))
    })
    const readErrors = PoutineVault.addListener('vaultReadErrors', (data) => {
      if (!active) return
      const root = this._openVaultRoot(data.root)
      if (!root) return
      for (const event of readErrorNoticeEvents(root, data.readPaths ?? null, data.errors)) callback(event)
    })
    return () => {
      active = false
      void (async () => {
        for (const listener of [health, readErrors]) {
          try {
            const handle = await listener
            await handle.remove()
          } catch {
            // best-effort: removing a listener that is already gone
          }
        }
      })()
    }
  }

  /**
   * SD2: the cloud-deletion questions of the vaults open in this window, those already waiting
   * (a reloaded web view) first, each named by this window's spelling of its root, as
   * `onVaultCommitHealth` names them.
   */
  onCloudDeletionQuestion(callback: (question: CloudDeletionQuestion) => void) {
    let active = true
    const deliver = (question: PoutineGitCloudDeletionQuestion) => {
      const root = active ? this._openVaultRoot(question.root) : ''
      if (root) callback({ ...question, root })
    }
    const listener = PoutineGit.addListener('cloudDeletionQuestion', deliver)
    void (async () => {
      try {
        const { questions } = await PoutineGit.pendingCloudDeletionQuestions()
        return questions.forEach(deliver)
      } catch {
        // best-effort: without the git plugin, pending questions are not listed and a live listener still delivers new ones
      }
    })()
    return () => {
      active = false
      void (async () => {
        try {
          const handle = await listener
          return await handle.remove()
        } catch {
          // best-effort: removing a listener that is already gone
        }
      })()
    }
  }

  answerCloudDeletionQuestion(id: string, save: boolean) {
    return PoutineGit.answerCloudDeletionQuestion({ id, save })
  }

  dismissCloudDeletionQuestion(id: string) {
    return PoutineGit.dismissCloudDeletionQuestion({ id })
  }

  async gitHistory(_root: string, request: GitHistoryPageRequest = {}) {
    try {
      await this._flushAutoCommitQueue()
      const limit = request.limit ?? defaultGitHistoryPageLimit
      const page = await PoutineGit.vaultHistory({ ...this._rootArg(_root), maxCount: limit + 1, ...(request.cursor ? { cursor: request.cursor } : {}) })
      return { ok: true as const, ...page }
    } catch {
      return { ok: false as const, reason: 'history-failed' as const }
    }
  }

  async backupVaultGitRepo(root: string, options?: { password?: string }) {
    const archiveRoot = this._archiveRoot(root)
    await this._flushAutoCommitQueue()
    await PoutineGit.commitVault({ reason: 'archive git repo', root: archiveRoot }).catch((error: unknown) => { logRuntimeError('vault.backup_commit_failed', error) })
    return nativeArchiveSaved(await this._callVaultArchive(PoutineVault.backupVaultGitRepo, { root: archiveRoot, ...backupPasswordOption(options) }), 'Unable to create the backup.')
  }

  async gitRepoBackupStatus(root: string, options?: { sinceHours?: number }) {
    const archiveRoot = this._archiveRoot(root)
    await this._flushAutoCommitQueue()
    await PoutineGit.commitVault({ reason: 'check git repo backup status', root: archiveRoot }).catch((error: unknown) => { logRuntimeError('vault.backup_status_commit_failed', error) })
    const request = { root: archiveRoot, ...(options?.sinceHours === undefined ? {} : { sinceHours: options.sinceHours }) }
    const status = PoutineVault.gitRepoBackupStatus
    return nativeReadOrThrow(await status(request), 'Unable to check git repo archive status.')
  }

  async listVaultGitRepoArchives(root: string) {
    return nativeReadOrThrow(await this._callVaultArchive(PoutineVault.listVaultGitRepoArchives, { root: this._archiveRoot(root) }), 'Unable to list git repo archives.')
  }

  async extractVaultGitRepoArchive(root: string, archivePath: string, options?: { password?: string }) {
    const extracted = await this._callVaultArchive(PoutineVault.extractVaultGitRepoArchive, { path: archivePath, root: this._archiveRoot(root), ...backupPasswordOption(options) })
    return nativeArchiveSaved(extracted, 'Unable to unpack the backup.')
  }

  restoreVaultGitRepoArchiveExtractFresh(root: string, extractPath: string, options?: { password?: string }) {
    return this._restoreArchiveExtract('fresh', root, extractPath, options)
  }

  restoreVaultGitRepoArchiveExtract(root: string, extractPath: string, options?: { password?: string }) {
    return this._restoreArchiveExtract('inPlace', root, extractPath, options)
  }

  /** Both restores commit the vault first, then run in the plugin with the entered password (SY9). */
  private async _restoreArchiveExtract(mode: 'fresh' | 'inPlace', root: string, extractPath: string, options?: { password?: string }): Promise<GitRepoRestoreResult> {
    const archiveRoot = this._archiveRoot(root)
    const fresh = mode === 'fresh'
    const restore = fresh ? PoutineVault.restoreVaultGitRepoArchiveExtractFresh : PoutineVault.restoreVaultGitRepoArchiveExtract
    if (!restore) throw new Error(fresh ? 'Fresh git repo restore is not available in this app build.' : 'Git repo restore is not available in this app build.')
    await this._flushAutoCommitQueue()
    await PoutineGit.commitVault({ reason: fresh ? 'before fresh git repo restore' : 'before git repo restore', root: archiveRoot })
    const restored = await this._callVaultArchive(restore, { path: extractPath, root: archiveRoot, ...backupPasswordOption(options) })
    return nativeRestoreAnswer(restored, fresh ? 'Unable to restore a fresh copy of the vault history.' : 'Unable to restore the vault history.')
  }

  async deleteVaultGitRepoItem(root: string, itemPath: string) {
    return nativeArchiveDone(await this._callVaultArchive(PoutineVault.deleteVaultGitRepoItem, { path: itemPath, root: this._archiveRoot(root) }), 'Unable to delete the backup.')
  }

  async openVaultGitRepoArchive(root: string, archivePath: string) {
    const list = await this.listVaultGitRepoArchives(root)
    const archive = list.archives.find((item) => item.path === archivePath)
    if (!archive || !isGitRepoArchiveName(archive.name)) throw new Error('Selected item is not a valid git repo archive in the backup directory.')
    await PoutineShare.share({ title: archive.name, url: fileUrlFromAbsolutePath(archive.path) })
    return { ok: true as const }
  }

  /** Text only: a title would be a second activity item beside the bundle. */
  async shareText(text: string) {
    try {
      const result = await PoutineShare.share({ text })
      if (!result.completed) return { ok: false as const, reason: 'cancelled' }
      return { ok: true as const }
    } catch (e) {
      return { ok: false as const, reason: String(e) }
    }
  }

  /** A source file's Open externally (SE5): a QuickLook preview, which has its own share button for the apps that open the file, or the share sheet for a file QuickLook cannot show. */
  async openVaultFileExternally(root: string, relativePath: string) {
    const path = joinVaultPath(root, relativePath)
    const { previewable } = await PoutineShare.canPreviewFile({ path })
    if (previewable) await PoutineShare.previewFile({ path })
    else await PoutineShare.shareFile({ path })
    return { ok: true as const }
  }

  /** iOS Files picker for "Import file" as a source: the plugin copies the chosen file
   *  into the vault's git-ignored `.poutine/picked/` staging area; the caller
   *  moves it into place, so the bytes never cross the bridge. */
  async pickSourceFile() {
    const result = await PoutineVault.pickSourceFile({})
    if (result.cancelled || !result.path || !result.fileName) return null
    const root = trimTrailingAny(this._vaultRoot, '/')
    return {
      path: root ? joinVaultPath(root, result.path) : result.path,
      fileName: result.fileName,
      ...(typeof result.byteSize === 'number' ? { byteSize: result.byteSize } : {}),
      stagedInVault: true,
    }
  }

  async pickBackupFolder(): Promise<BackupFolderPickResult> {
    const picked = await PoutineVault.pickBackupFolder({})
    if (!picked.ok && picked.cancelled) return { ok: false, reason: 'cancelled' }
    if (!picked.ok || !picked.path) throw new Error(picked.reason || 'Unable to choose the backup location.')
    return { ok: true, path: picked.path, type: picked.type as BackupFolderInfo['type'] }
  }

  async getBackupFolderInfo() {
    const result = await PoutineVault.getBackupFolderInfo({})
    return result as BackupFolderInfo
  }

  async clearCustomBackupFolder(): Promise<BackupFolderInfo> {
    const result = await PoutineVault.clearCustomBackupFolder({})
    if (!result.ok) throw new Error('Unable to reset the backup location.')
    return { path: result.path, type: result.type as BackupFolderInfo['type'] }
  }

  onBackupProgress(callback: (data: { message: string }) => void): () => void {
    let handle: { remove(): void } | null = null
    void (async () => {
      const h = await PoutineVault.addListener('backupProgress', callback)
      handle = h
    })()
    return () => { handle?.remove() }
  }

  onExtractProgress(callback: (data: { message: string }) => void): () => void {
    let handle: { remove(): void } | null = null
    void (async () => {
      const h = await PoutineVault.addListener('extractProgress', callback)
      handle = h
    })()
    return () => { handle?.remove() }
  }

  onRestoreProgress(callback: (data: { message: string }) => void): () => void {
    let handle: { remove(): void } | null = null
    void (async () => {
      const h = await PoutineVault.addListener('restoreProgress', callback)
      handle = h
    })()
    return () => { handle?.remove() }
  }

  onArchiveOperation(callback: (operation: VaultArchiveOperationEvent) => void): () => void {
    let handle: { remove(): void } | null = null
    void (async () => {
      const h = await PoutineVault.addListener('archiveOperation', callback)
      handle = h
    })()
    return () => { handle?.remove() }
  }

  async cancelBackupOperation() {
    await PoutineVault.cancelBackupOperation({})
    return { ok: true as const }
  }

  async objectGitHistory(_root: string, path: string, request: GitHistoryPageRequest = {}) {
    try {
      await this._flushAutoCommitQueue()
      const limit = request.limit ?? defaultGitHistoryPageLimit
      const page = await PoutineGit.fileHistory({ ...this._target(path), maxCount: limit + 1, ...(request.cursor ? { cursor: request.cursor } : {}) })
      return { ok: true as const, ...page }
    } catch {
      return { ok: false as const, reason: 'history-failed' as const }
    }
  }

  async objectGitVersion(_root: string, path: string, revision: string) {
    try {
      const version = await PoutineGit.fileAtRevision({ ...this._target(path), revision })
      return 'binary' in version ? { ok: true as const, binary: { byteCount: version.byteCount } } : { ok: true as const, content: version.content }
    } catch {
      return { ok: false as const, reason: 'history-failed' as const }
    }
  }

  objectGitRestoreStatus(root: string, path: string) {
    void root
    void path
    return Promise.resolve({ ok: true as const, clean: true, dirtyPaths: [] })
  }

  async restoreObjectGitVersion(_root: string, path: string, revision: string) {
    try {
      // Never an empty version over the current object (FR83); a missing path already rejects.
      // A binary file's version is restored as its exact bytes.
      const version = await PoutineGit.fileAtRevision({ ...this._target(path), revision })
      if (!('binary' in version)) {
        const refusal = historyRestoreRefusal(version.content)
        if (refusal) return { ok: false as const, reason: refusal }
      }
      const restored = await PoutineGit.restoreFileVersion({ ...this._target(path), revision })
      return 'binary' in restored ? { ok: true as const, binary: { byteCount: restored.byteCount } } : { ok: true as const, content: restored.content }
    } catch {
      return { ok: false as const, reason: 'history-failed' as const }
    }
  }

  // Settings → API keys (iOS): presence, save, remove and test through PoutineProvider; no call returns a key.
  async providerKeyStatus() {
    const { saved, unreadable } = await PoutineProvider.providerKeyStatus()
    if (unreadable.length > 0) throw new Error('A saved key could not be read. Enter it again.')
    return { anthropic: Boolean(saved.anthropic), openai: Boolean(saved.openai), azure: Boolean(saved.azure), openaiCompatible: Boolean(saved.openaiCompatible) }
  }
  async setProviderKey(provider: string, value: string, destination?: string) {
    await PoutineProvider.setProviderKey({ provider, value, ...(destination ? { destination } : {}) })
    return { ok: true as const }
  }
  async deleteProviderKey(provider: string) {
    await PoutineProvider.deleteProviderKey({ provider })
    return { ok: true as const }
  }
  async testProviderKey(provider: string): Promise<ProviderKeyTestResult> {
    const request = providerKeyTestRequest(provider as ProviderKind)
    try {
      const answer = await PoutineProvider.send({ provider, path: request.path, method: 'GET', ...(request.anthropicVersion ? { anthropicVersion: request.anthropicVersion } : {}) })
      return providerKeyTestResultForStatus(answer.status)
    } catch (error) {
      return { kind: 'unreachable', reason: errorMessageOr(error, 'The provider request failed.') }
    }
  }

  // IN12: leftover provider keys after an iOS reinstall. One method lists or settles.
  async reinstallProviderKeys(options?: { removing?: string[] }) {
    if (options && Array.isArray(options.removing)) return PoutineProvider.reinstallProviderKeys({ removing: options.removing })
    return PoutineProvider.reinstallProviderKeys()
  }

  // Settings → Components → Download sources: the Hugging Face row (PoutineMLX).
  async componentSourcesStatus() {
    return mobileComponentSourcesStatus(await PoutineMLX.getHuggingFaceSource())
  }

  async componentSourceTest(ecosystem: ComponentSourceEcosystem): Promise<ComponentSourceTestResult> {
    return mobileComponentSourceTest(ecosystem, () => PoutineMLX.testHuggingFaceSource())
  }

  async componentSourceSave(request: ComponentSourceSaveRequest): Promise<ComponentsActionResult> {
    const native = mobileSourceSaveRequest(request)
    if ('ok' in native) return native
    try {
      await PoutineMLX.setHuggingFaceSource(native)
      return { ok: true }
    } catch {
      return componentsActionFailure('save-failed')
    }
  }

  // L2 "Sync when I get home" (iPhone/iPad): one device-local geofence; permission is
  // asked by the plugin only when it is turned on.
  async homeArrivalState(): Promise<HomeArrivalState> {
    return homeArrivalStateFrom(await PoutineLanSync.getHomeArrival())
  }

  async setHomeArrivalEnabled(enabled: boolean): Promise<HomeArrivalState> {
    return homeArrivalStateFrom(await PoutineLanSync.setHomeArrivalEnabled({ enabled }))
  }

  async pairedOllamaRequest(request: PairedOllamaRelayRequest, onReply: (event: PairedOllamaReplyEvent) => void) {
    // Events and the call's result reach the web view in the order the plugin sent them, so
    // every piece arrived before the call resolves and the listener can go then.
    const listener = await PoutineLanSync.addListener('ollamaReply', (event) => {
      if (event.requestId === request.requestId) onReply(event)
    })
    try {
      return await PoutineLanSync.ollamaRequest(request)
    } finally {
      void listener.remove()
    }
  }

  async cancelPairedOllamaRequest(requestId: string) {
    await PoutineLanSync.cancelOllamaRequest({ requestId })
  }

  async setHomeToCurrentLocation(): Promise<HomeArrivalState> {
    return homeArrivalStateFrom(await PoutineLanSync.setHomeToCurrentLocation())
  }

  async confirmDestructive(options: ConfirmDestructiveOptions) {
    const { choices, ...rest } = options
    return PoutineDialog.confirmDestructive({ ...rest, ...(choices ? { choices: [...choices] } : {}) })
  }

  async lanSyncCommand(command: SyncCommand) {
    if (!isNativePluginAvailable('PoutineLanSync')) throw new Error('LAN sync is not available on this device.')
    switch (command.command) {
      // LAN discovery is automatic: starting the transport opens the listener,
      // advertises over Bonjour, and starts the browser, which emits
      // `peerDiscovered` for each peer it finds. So scan/advertise/start all
      // map to startSyncTransport.
      case 'start_sync_transport':
        await PoutineLanSync.startSyncTransport()
        return { ok: true as const, commandId: command.id }
      case 'scan':
        // Restart discovery: ensure the transport is up AND force a
        // fresh browse so a peer that started advertising after our browser
        // did is picked up on re-tap (not just reusing the old snapshot).
        await PoutineLanSync.restartDiscovery()
        return { ok: true as const, commandId: command.id }
      case 'advertise': {
        // "Show pairing code": the plugin generates the code natively, advertises
        // the public pairing identity over Bonjour and returns the QR invitation.
        if (!command.pairingSessionId || !command.nonce) {
          throw new Error('Showing a pairing code requires a session and nonce.')
        }
        const advertised = await PoutineLanSync.advertisePairing({
          pairingSessionId: command.pairingSessionId,
          nonce: command.nonce,
        })
        const pairingInvitation = lanPairingInvitationFrom(advertised?.invitation)
        if (!pairingInvitation) throw new Error('The pairing code could not be created.')
        return { ok: true as const, commandId: command.id, pairingInvitation }
      }
      case 'sync':
      case 'exchange_heads':
        if (!command.deviceId) throw new Error('deviceId is required.')
        {
          // A vault mounted beside the primary syncs through its own native engine.
          const repoPath = command.repoPath ? this._mountedRootFor(canonicalVaultRoot(command.repoPath)) : ''
          // L2: a manual "Sync Now" may finish after the user leaves the app (iOS
          // BGContinuedProcessingTask, progress in the system UI); auto-syncs don't ask.
          const continueInBackground = command.reason !== 'auto'
          const result = await PoutineLanSync.syncWithPeer({
            deviceId: command.deviceId,
            ...(repoPath ? { repoPath } : {}),
            ...(continueInBackground ? { continueInBackground } : {}),
            ...(command.joinVault ? { joinVault: true } : {}),
          })
          const status = stringValue(result?.status)
          const message = stringValue(result?.message)
          if (status && status !== 'complete' && status !== 'success') {
            const conflictCount = Array.isArray(result?.conflicts) ? result.conflicts.length : 0
            const reason = message
              || (status === 'conflict' ? `Sync has ${conflictCount || 'unresolved'} conflict${conflictCount === 1 ? '' : 's'}.` : `Sync ${status}.`)
            throw new Error(reason)
          }
          return { ok: true as const, commandId: command.id, ...(message ? { message } : {}) }
        }
      case 'wake_peer': {
        // L2 Wake-on-LAN: magic packets to the paired Mac's Ethernet MACs + ~20 s rediscovery.
        if (!command.deviceId) throw new Error('deviceId is required.')
        const outcome = await PoutineLanSync.wakePeer({ deviceId: command.deviceId })
        return { ok: true as const, commandId: command.id, woke: outcome.woke }
      }
      case 'revoke': {
        if (!command.deviceId) throw new Error('deviceId is required.')
        // Tell the peer to unpair us too — best-effort and BEFORE the local
        // revoke, so the connection can still authenticate as a paired peer.
        // If it's offline this no-ops; the local revoke proceeds regardless.
        let noticeSent: boolean
        try { noticeSent = (await PoutineLanSync.notifyUnpair({ deviceId: command.deviceId })).noticeSent } catch { noticeSent = false }
        // Trust is shared across transports, so revoke uses the same store.
        await PoutineSecurity.revokeDevice({ deviceId: command.deviceId })
        // Broadcast `revoked` like the desktop helper so the auto-sync engine +
        // event log react (the caller's promise alone wouldn't reach them).
        emitLocalLanSyncEvent({ kind: 'revoked', message: command.deviceId, device: { id: command.deviceId, name: command.deviceName ?? command.deviceId } })
        return { ok: true as const, commandId: command.id, noticeSent }
      }
      case 'forget': {
        // Fully remove the trust entry (no revoked tombstone). Trust is shared
        // across transports, so this uses the same store as revoke/pair.
        if (!command.deviceId) throw new Error('deviceId is required.')
        await PoutineSecurity.forgetDevice({ deviceId: command.deviceId })
        emitLocalLanSyncEvent({ kind: 'revoked', message: command.deviceId, device: { id: command.deviceId, name: command.deviceName ?? command.deviceId } })
        return { ok: true as const, commandId: command.id }
      }
      case 'rotate_key': {
        // Re-pin a paired peer's signing key to a new public key (parity with the
        // desktop helper's rotate_key). Trust is shared across transports.
        // Native refuses a rotation not signed by the peer's currently pinned key.
        if (!command.deviceId || typeof command.newPublicKey !== 'string' || typeof command.rotationSignature !== 'string') {
          throw new Error('deviceId, newPublicKey and rotationSignature (base64) are required.')
        }
        await PoutineSecurity.rotateKey({ deviceId: command.deviceId, newPublicKey: command.newPublicKey, rotationSignature: command.rotationSignature, keyId: command.id })
        emitLocalLanSyncEvent({ kind: 'key_rotated', message: 'Pairing key rotated. Old signed challenges are no longer trusted.', device: { id: command.deviceId, name: command.deviceName ?? command.deviceId } })
        return { ok: true as const, commandId: command.id }
      }
      case 'notify_unpair':
        // No dedicated LAN notify channel; trust is shared and revoke
        // already notifies the peer. Treat as a no-op success here.
        return { ok: true as const, commandId: command.id, noticeSent: false }
      case 'pair':
        // A scanned QR payload names the device; a typed code needs the picked deviceId.
        // The plugin takes the peer's public identity from its own discovery.
        if (!command.pairingCode) {
          throw new Error('Scan the other device\'s pairing QR code or type its pairing code.')
        }
        {
          const result = await PoutineLanSync.pair({
            ...(command.deviceId ? { deviceId: command.deviceId } : {}),
            ...(command.deviceName ? { deviceName: command.deviceName } : {}),
            pairingCode: command.pairingCode,
          })
          return { ok: true as const, commandId: command.id, ...(result?.message ? { message: result.message } : {}) }
        }
      case 'set_local_device_name':
        await PoutineLanSync.setLocalDeviceName({ name: command.localDeviceName ?? '' })
        return { ok: true as const, commandId: command.id }
      case 'set_auto_sync':
        // The process's one auto-sync switch: the native runtime schedules automatic
        // sync once per process, whichever window flips it.
        await PoutineLanSync.setAutoSyncEnabled({ enabled: command.enabled !== false })
        return { ok: true as const, commandId: command.id }
      case 'set_remote_sync_config': {
        const vaultKey = command.remoteTokenVaultKey ?? ''
        // A typed token is kept in the Keychain first; the native round reads it from there.
        if (command.remoteToken?.trim() && vaultKey) await PoutineLanSync.setRemoteToken({ vaultKey, token: command.remoteToken })
        await PoutineLanSync.setRemoteSyncConfig({ vaultKey, remoteUrl: command.remoteUrl ?? '', ...(command.remoteUsername ? { username: command.remoteUsername } : {}) })
        emitLocalLanSyncEvent({ kind: 'remote_sync_status', commandId: command.id, status: 'complete', message: command.remoteUrl ? 'Remote Sync configured.' : 'Remote Sync disconnected. The repository was left unchanged.', errorCode: command.remoteUrl ? 'configured' : 'disabled', direction: 'remote' })
        return { ok: true as const, commandId: command.id }
      }
      case 'remote_sync_now':
      case 'remote_sync_push':
        void (async () => {
          try {
            const summary = await PoutineLanSync.remoteSyncNow({ pushOnly: command.command === 'remote_sync_push' })
            emitLocalLanSyncEvent({ kind: 'remote_sync_status', commandId: command.id, status: summary.status, message: summary.message, direction: 'remote', ...(summary.status === 'error' ? { errorCode: 'sync_failed' } : {}) })
          } catch (error) {
            emitLocalLanSyncEvent({ kind: 'remote_sync_status', commandId: command.id, status: 'error', message: errorMessageOr(error, 'Remote Sync failed.'), errorCode: 'sync_failed', direction: 'remote' })
          }
        })()
        return { ok: true as const, commandId: command.id }
      case 'remote_sync_verify':
        void (async () => {
          try {
            const reply = await PoutineLanSync.remoteSyncVerify({
              vaultKey: command.remoteTokenVaultKey ?? '',
              remoteUrl: command.remoteUrl ?? '',
              ...(command.remoteUsername ? { username: command.remoteUsername } : {}),
              ...(command.remoteToken ? { token: command.remoteToken } : {}),
            })
            emitLocalLanSyncEvent({ kind: 'remote_sync_status', commandId: command.id, status: 'complete', message: reply.message, errorCode: reply.status, direction: 'remote' })
          } catch (error) {
            emitLocalLanSyncEvent({ kind: 'remote_sync_status', commandId: command.id, status: 'error', message: errorMessageOr(error, 'The remote was refused.'), errorCode: 'error', direction: 'remote' })
          }
        })()
        return { ok: true as const, commandId: command.id }
      case 'erase_remote_note_history':
        void (async () => {
          try {
            const reply = await PoutineLanSync.eraseRemoteNoteHistory({ objectPath: command.objectPath ?? '', previewOnly: command.previewOnly ?? false })
            emitLocalLanSyncEvent({ kind: 'remote_sync_status', commandId: command.id, status: reply.status, message: reply.message, direction: 'remote', ...(reply.rewrittenCommits !== undefined ? { rewrittenCommits: reply.rewrittenCommits } : {}) })
          } catch (error) {
            emitLocalLanSyncEvent({ kind: 'remote_sync_status', commandId: command.id, status: 'error', message: errorMessageOr(error, 'The history erase failed.'), errorCode: 'sync_failed', direction: 'remote' })
          }
        })()
        return { ok: true as const, commandId: command.id }
      case 'cancel':
        await PoutineLanSync.stopSyncTransport()
        emitLocalLanSyncEvent({ kind: 'cancelled', commandId: command.id })
        return { ok: true as const, commandId: command.id }
      default:
        throw new Error(`${command.command} is not implemented on mobile LAN yet.`)
    }
  }

  async scanPairingCode() {
    const result = await PoutineLanSync.scanPairingCode()
    return result.cancelled || !result.payload ? { cancelled: true } : { cancelled: false, payload: result.payload }
  }

  onLanSyncEvent(callback: (event: SyncEvent) => void) {
    let active = true
    // Register for locally-emitted events (revoke/forget/rotate/cancel) too.
    lanSyncEventSinks.add(callback)
    if (!isNativePluginAvailable('PoutineLanSync')) {
      // Host without LAN sync: keep the local sink only.
      return () => {
        active = false
        lanSyncEventSinks.delete(callback)
      }
    }
    const subscriptions = [
      // Engine events arrive already in the canonical SyncEvent shape (kind + fields + message)
      // from the shared Swift LanSyncEventCanonical encoder — forward them unchanged (no remap).
      PoutineLanSync.addListener('lanSyncEvent', (data) => {
        if (active) callback(data as unknown as SyncEvent)
      }),
      // The remaining three are command-path progress/error/complete messages the plugin emits
      // directly (re-arm, find-device, advertise pairing, active sync reply), not engine events.
      PoutineLanSync.addListener('syncTransportError', (data) => {
        if (!active) return
        const deviceId = stringValue(data.deviceId)
        const name = stringValue(data.name) || stringValue(data.deviceName) || deviceId
        callback({
          ...lanRepoTags(data),
          kind: 'sync_transport_error',
          message: stringValue(data.message) || (name ? `${name} sync transport failed.` : 'LAN sync transport failed.'),
          ...(data.errorClass ? { errorClass: data.errorClass } : {}),
          ...(data.advertiseFailure === true ? { advertiseFailure: true } : {}),
          ...(deviceId ? { device: { id: deviceId, name } } : {}),
        })
      }),
      // A signed Bluetooth unpair notice this device refused (the pairing stands): a security warning
      // the Sync panel and the notice owner tell the user about (useLanSync).
      PoutineLanSync.addListener('unpairNoticeRefused', (data) => {
        if (!active) return
        const deviceId = stringValue(data.deviceId)
        callback({
          kind: 'security_warning',
          errorCode: unpairNoticeRefusedErrorCode,
          message: stringValue(data.message) || unpairNoticeRefusedNotice().message,
          ...(deviceId ? { device: { id: deviceId, name: deviceId } } : {}),
        })
      }),
      PoutineLanSync.addListener('syncProgress', (data) => {
        if (!active) return
        const deviceId = stringValue(data.deviceId)
        const name = stringValue(data.deviceName) || deviceId
        const phase = stringValue(data.status)
        callback({
          ...lanRepoTags(data),
          kind: 'progress',
          // Carry the raw sync phase as `status` so the renderer maps it to a clear,
          // direction-aware label ("Saving your local changes…") and drops terminal
          // phases (error/complete) — same as the Mac. Without it these rendered as the
          // raw, peer-prefixed enum ("Mac: committing", "Mac: error").
          ...(phase ? { status: phase } : {}),
          message: phase ? `${name ? `${name}: ` : ''}${phase}` : 'LAN sync in progress.',
        })
      }),
      PoutineLanSync.addListener('syncCompleted', (data) => {
        if (!active) return
        // Emit a proper `sync_complete` (with status + conflicts) rather than a
        // generic 'progress'. useLanSync keys its success/error/conflict handling
        // and the app's post-sync vault reindex on `kind: 'sync_complete'`; the
        // native side already sends `status` and `conflicts`.
        const status = stringValue(data.status) || 'complete'
        const conflictCount = typeof data.conflicts === 'number' ? data.conflicts : undefined
        const nativeMessage = stringValue(data.message)
        const deviceId = stringValue(data.deviceId)
        const name = stringValue(data.deviceName) || stringValue(data.name) || deviceId
        const fallbackMessage = status === 'conflict'
          ? `Sync has ${conflictCount ?? 'unresolved'} conflict${conflictCount === 1 ? '' : 's'}.`
          : status === 'error'
            ? 'Sync failed.'
            : (name ? `${name} sync complete.` : 'LAN sync complete.')
        // Scoped reindex hint: native reports exactly which paths the sync changed.
        // sync_complete events are expected to include changedPaths, even when empty.
        const changedPaths = Array.isArray(data.changedPaths)
          ? (data.changedPaths as Array<Record<string, unknown>>)
              .map((entry) => ({ path: stringValue(entry?.path), status: stringValue(entry?.status) || 'M' }))
              .filter((entry) => entry.path)
          : undefined
        callback({
          ...lanRepoTags(data),
          kind: 'sync_complete',
          status,
          ...(typeof conflictCount === 'number' ? { conflicts: conflictCount } : {}),
          ...(data.passive === true ? { passive: true } : {}),
          ...(data.headsOnly === true ? { headsOnly: true } : {}),
          ...(deviceId ? { device: { id: deviceId, name } } : {}),
          ...(changedPaths ? { changedPaths } : {}),
          ...(data.errorClass ? { errorClass: data.errorClass } : {}),
          message: nativeMessage || fallbackMessage,
        })
      }),
    ]
    return () => {
      active = false
      lanSyncEventSinks.delete(callback)
      subscriptions.forEach((subscription) => {
        void (async () => {
          try {
            const handle = await subscription
            return await handle.remove()
          } catch {
            // best-effort: removing a listener that is already gone
          }
        })()
      })
    }
  }

  async listBluetoothPairedDevices() {
    if (!isNativePluginAvailable('PoutineSecurity')) return []
    try {
      const { devices } = await PoutineSecurity.listPairedDevices()
      return devices
    } catch (error) {
      if (isMissingTrustStoreError(error)) return []
      throw error
    }
  }

  async clearBluetoothPairedDevices() {
    let count: number
    try {
      const result = await PoutineSecurity.listPairedDevices()
      count = result.devices.filter((device) => !device.isRevoked && device.keyId !== 'self' && device.deviceId).length
    } catch (error) {
      if (isMissingTrustStoreError(error)) return { ok: true as const, count: 0 }
      throw error
    }
    await PoutineSecurity.clearPairedDevices()
    return { ok: true as const, count }
  }

  // Every conflict call names its vault (`root`: the primary or a vault mounted beside it);
  // the plugin refuses a root that is neither.
  async listSyncConflicts(options: { root: string }) {
    return PoutineSync.listConflicts({ root: canonicalVaultRoot(options.root) })
  }

  async resolveSyncConflict(options: { root: string; id: string; decision: SyncConflictDecision }) {
    const root = canonicalVaultRoot(options.root)
    const result = await PoutineSync.resolveConflict({ root, id: options.id, decision: options.decision })
    if (conflictDecisionMayChangeVaultObject(options.decision)) {
      const objectPath = conflictObjectPathFromEvent(options)
      if (objectPath) this._notifyVaultChanged(objectPath, 'change', 'conflict-resolution', root)
      notifyVaultObjectCommitted()
    }
    return result
  }

  async resolveSyncConflictGroup(options: { root: string; resolutions: Array<{ id: string; decision: SyncConflictDecision; value?: string }> }) {
    const root = canonicalVaultRoot(options.root)
    const result = await PoutineSync.resolveConflictGroup({ root, resolutions: options.resolutions })
    let committed = false
    for (const resolution of options.resolutions) {
      if (!conflictDecisionMayChangeVaultObject(resolution.decision)) continue
      committed = true
      const objectPath = conflictObjectPathFromEvent(resolution)
      if (objectPath) this._notifyVaultChanged(objectPath, 'change', 'conflict-resolution', root)
    }
    if (committed) notifyVaultObjectCommitted()
    return result
  }

  async resolveHeldSyncDeletion(options: { root: string; id: string; decision: HeldSyncDeletionDecision }) {
    const root = canonicalVaultRoot(options.root)
    const result = await PoutineSync.resolveHeldDeletion({ root, id: options.id, decision: options.decision })
    for (const path of result.removed) this._notifyVaultChanged(path, 'unlink', 'conflict-resolution', root)
    if (result.removed.length) notifyVaultObjectCommitted()
    return result
  }

  /** SY6: taking the peer's history replaces the whole vault, as a restore does. */
  async resolveUnrelatedSyncHistory(options: { root: string; id: string; decision: UnrelatedSyncHistoryDecision }) {
    const root = canonicalVaultRoot(options.root)
    await PoutineSync.resolveUnrelatedHistory({ root, id: options.id, decision: options.decision })
    if (options.decision === 'keepIncoming') this._notifyVaultReplaced({ root, reason: 'backup-restore' })
  }

  async promoteSyncConflictCopy(options: { root: string; id: string }) {
    const root = canonicalVaultRoot(options.root)
    const result = await PoutineSync.promoteCopy({ root, id: options.id })
    const objectPath = conflictObjectPathFromEvent(options)
    if (objectPath) this._notifyVaultChanged(objectPath, 'change', 'conflict-resolution', root)
    return result
  }

  async discardSyncConflictCopy(options: { root: string; id: string }) {
    return PoutineSync.discardCopy({ root: canonicalVaultRoot(options.root), id: options.id })
  }

  onSyncConflictEvent(callback: (event: SyncConflictEvent) => void) {
    let active = true
    const forward = (data: Record<string, unknown>) => {
      if (!active) return
      const id = stringValue(data.id)
      if (!id) return
      const decision = stringValue(data.decision) as SyncConflictEvent['decision']
      const objectPath = conflictObjectPathFromEvent(data)
      const root = stringValue(data.root)
      callback({ id, ...(decision ? { decision } : {}), ...(objectPath ? { objectPath } : {}), ...(root ? { root } : {}) })
    }
    const subscriptions = [
      PoutineSync.addListener('syncConflictResolved', forward),
      PoutineSync.addListener('syncConflictUpdated', forward),
    ]
    return () => {
      active = false
      subscriptions.forEach((subscription) => {
        void (async () => {
          try {
            const handle = await subscription
            return await handle.remove()
          } catch {
            // best-effort: removing a listener that is already gone
          }
        })()
      })
    }
  }

  async ensureSpeechPermission() {
    if (!isNativePluginAvailable('PoutineSpeech')) throw new Error('Speech capture is not available on this device.')
    const permission = await PoutineSpeech.getPermissionState()
    if (permission.canRecord) return
    const requested = await PoutineSpeech.requestPermission()
    if (!requested.granted) {
      // Name the missing permission (SpeechAnalyzer needs only the microphone;
      // the SFSpeech fallback also needs Speech Recognition) — E2.
      const missing = requested.missing === 'speech' || requested.missing === 'microphone'
        ? requested.missing
        : permission.microphone !== 'granted' ? 'microphone' : 'speech'
      throw permissionDeniedError(missing, 'ios')
    }
  }

  /** Every permission Poutine asks for is a switch on its one page in Settings, which PoutineSecurity opens. */
  async openPermissionSettings(_permission: PermissionKind) {
    if (!isNativePluginAvailable('PoutineSecurity')) return { ok: false as const, reason: 'no-settings-page' as const }
    const { ok } = await PoutineSecurity.openSettings()
    if (!ok) throw new Error('Unable to open Settings.')
    return { ok: true as const }
  }

  speechOptions(options: { language?: string; requireOnDevice?: boolean } = {}) {
    const rawLanguage = options.language && options.language !== 'auto' ? options.language : undefined
    const language = rawLanguage === 'en' ? 'en-US' : rawLanguage
    return {
      ...(language ? { language } : {}),
      ...(options.requireOnDevice ? { requireOnDevice: true } : {}),
    }
  }

  async startAudioTranscriptionRecording(options: { language?: string; requireOnDevice?: boolean } = {}) {
    await this.ensureSpeechPermission()
    return PoutineSpeech.startRecording(this.speechOptions(options))
  }

  async stopAudioTranscriptionRecording(options: { language?: string; requireOnDevice?: boolean; retryId?: string; retryOwnerId?: string } = {}) {
    const result = await PoutineSpeech.stopRecordingAndTranscribe({
      ...this.speechOptions(options),
      ...(options.retryId && options.retryOwnerId ? { retryId: options.retryId, retryOwnerId: options.retryOwnerId } : {}),
    })
    return result
  }

  onSpeechAudioLevel(callback: (data: { level: number; averagePower?: number; peakPower?: number }) => void): () => void {
    return speechEventListener('audioLevel', callback)
  }

  async startSpeechRecognition(options: { language?: string; requireOnDevice?: boolean; recordingId?: string; ownerId?: string; retryId?: string; retryOwnerId?: string } = {}) {
    await this.ensureSpeechPermission()
    return PoutineSpeech.startStreaming({
      ...this.speechOptions(options),
      // E2: journal finals natively until the transcript is saved.
      ...(options.recordingId && options.ownerId ? { recordingId: options.recordingId, ownerId: options.ownerId } : {}),
      // The recording's audio is kept in temp, under this id, if the transcription fails (Retry transcription).
      ...(options.retryId && options.retryOwnerId ? { retryId: options.retryId, retryOwnerId: options.retryOwnerId } : {}),
    })
  }

  async pendingSpeechJournal() {
    if (!isNativePluginAvailable('PoutineSpeech')) return []
    return (await PoutineSpeech.pendingTranscriptJournal()).segments
  }

  async acknowledgeSpeechJournal(recordingId: string, throughIndex: number) {
    return PoutineSpeech.acknowledgeTranscriptJournal({ recordingId, throughIndex })
  }

  async stopSpeechRecognition() {
    return PoutineSpeech.stopStreaming()
  }

  onSpeechRecognitionResult(callback: (data: { text: string; isFinal: boolean; confidence?: number; recordingId?: string; segmentIndex?: number }) => void): () => void {
    return speechEventListener('transcriptionResult', callback)
  }

  onSpeechRecognitionError(callback: (data: { message: string; fatal?: boolean; code?: string }) => void): () => void {
    return speechEventListener('transcriptionError', callback)
  }

  async speechEngineAvailability(options: { language?: string } = {}) {
    if (!isNativePluginAvailable('PoutineSpeech')) return { engine: 'apple-speechanalyzer', state: 'unsupported', languages: [], managedBySystem: true, reasonCode: 'engine-unavailable' as const }
    const result = await PoutineSpeech.getEngineAvailability(this.speechOptions(options))
    const base = { engine: result.engine, state: result.state, languages: result.languages, managedBySystem: result.managedBySystem }
    // Swift sends only the code; an unlisted or missing code for a not-ready engine is a typed error.
    return result.state === 'ready' ? base : { ...base, reasonCode: parseSpeechAvailabilityReasonCode(result.reasonCode) }
  }

  async prepareSpeechEngine(options: { language?: string; consentToSystemDownload?: boolean }, onProgress?: (progress: { phase: string; fraction: number | null }) => void) {
    const listener = onProgress
      ? await PoutineSpeech.addListener('engineProgress', (data) => onProgress({ phase: data.phase, fraction: data.fraction >= 0 ? data.fraction : null }))
      : null
    try {
      return await PoutineSpeech.prepareEngine({
        ...this.speechOptions({ language: options.language }),
        ...(options.consentToSystemDownload ? { consentToSystemDownload: true } : {}),
      })
    } finally {
      // best-effort: removing a progress listener that is already gone
      void Promise.resolve(listener?.remove()).catch(() => undefined)
    }
  }

  /** The shared "Retry transcription" list (useTranscriptionRetry): the clips kept for this transcript, one per failure. */
  async failedTranscriptions(ownerId: string) {
    if (!isNativePluginAvailable('PoutineSpeech')) return []
    return (await PoutineSpeech.failedRecordedTranscriptions({ retryOwnerId: ownerId })).items
  }

  /** Re-transcribes the clip kept for `retryId` (its own failure, never the newest); a success leaves it for the discard, a clip past the day rejects. */
  async retryTranscription(retryId: string) {
    const result = await PoutineSpeech.retryRecordedTranscription({ retryId })
    // The plugin's only retry result with a reason is the code "no-speech"; a failure rejects instead.
    const { reason: pluginReason, ...rest } = result
    return pluginReason === 'no-speech' ? { ...rest, reason: 'no-speech' as const } : rest
  }

  /** Deletes the clip once its recovered text is saved (the retry itself leaves it). */
  async discardFailedTranscription(retryId: string) {
    return PoutineSpeech.discardRecordedTranscription({ retryId })
  }

  onSpeechRecordingState(callback: (data: { state: string; message?: string }) => void): () => void {
    return speechEventListener('recordingState', callback)
  }

  private readonly _settingsChangeListeners = new Set<(change: AppSettingsChange) => void>()
  private _stopSettingsWatch: (() => void) | null = null
  private _announcedSettings: Promise<Record<string, unknown>> | null = null

  /**
   * Every iPad window has its own web view and shares `settings/app-settings.json` (APP-5), so a
   * change another window (or Swift) wrote reaches this one as a `vaultFilesChanged` job naming that
   * file. The file is read again and the keys that differ from what this window last announced are
   * announced, the same `{ keys, values }` the desktop broadcast sends. One native listener serves
   * every subscriber.
   */
  onAppSettingsChanged(listener: (change: AppSettingsChange) => void): () => void {
    this._settingsChangeListeners.add(listener)
    this._startSettingsWatch()
    return () => {
      this._settingsChangeListeners.delete(listener)
      if (this._settingsChangeListeners.size > 0) return
      this._stopSettingsWatch?.()
      this._stopSettingsWatch = null
      this._announcedSettings = null
    }
  }

  private _startSettingsWatch() {
    if (this._stopSettingsWatch) return
    // best-effort: a settings file this window cannot read yet counts as no known keys
    this._announcedSettings = this._enqueueSettingsWrite(() => this._readPersistedAppSettings()).catch(() => ({}))
    this._stopSettingsWatch = activeNativeListener((active) => PoutineVault.addListener('vaultFilesChanged', (data) => {
      if (!active() || !this._vaultRoot) return
      const root = typeof data.root === 'string' && data.root ? trimTrailingAny(data.root, '/') : trimTrailingAny(this._vaultRoot, '/')
      const touched = (Array.isArray(data.changes) ? data.changes : []).some((change) =>
        vaultRootRelativePath(root, '', typeof change?.relativePath === 'string' ? change.relativePath : '') === mobileAppSettingsPath)
      if (touched) void this._announceSettingsChange()
    }))
  }

  private async _announceSettingsChange() {
    const previous = this._announcedSettings
    if (!previous) return
    const next = this._enqueueSettingsWrite(async () => {
      const { windowId: _scene, ...durable } = await this._readPersistedAppSettings()
      void _scene
      return durable
    })
    this._announcedSettings = next.catch(async () => await previous)
    // best-effort: a settings re-read that fails announces nothing, and the last good read stays
    const [before, after] = [await previous, await next.catch(() => null)]
    if (!after) return
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => stableJsonValue(before[key]) !== stableJsonValue(after[key]))
    if (keys.length === 0) return
    const change: AppSettingsChange = { keys, values: Object.fromEntries(keys.map((key) => [key, after[key]])) }
    for (const listener of [...this._settingsChangeListeners]) listener(change)
  }

  /**
   * Every file job of a native vault write queue (STORE-9) reports its paths as one
   * `vaultFilesChanged` batch. The web view's own writes come back as `local-native` (already
   * indexed); a native writer's (paper editors, quick capture: `external`; a restored file
   * version: `git`) are reindexed from the files (STORE-2).
   */
  onVaultChanged(callback: Parameters<Required<PlatformApi>['onVaultChanged']>[0]) {
    let active = true
    let remove: (() => void) | undefined
    this._vaultChangeListeners.add(callback)
    void (async () => {
      try {
        const handle = await PoutineVault.addListener('vaultFilesChanged', (data) => {
          if (!active || !this._vaultRoot) return
          const root = typeof data.root === 'string' && data.root ? trimTrailingAny(data.root, '/') : trimTrailingAny(this._vaultRoot, '/')
          const source = normalizeVaultChangeSource(data.source)
          const changes = (Array.isArray(data.changes) ? data.changes : [])
            // Vault-root-relative once, here at the bridge boundary; everything downstream trusts it.
            .map((change) => ({ ...change, relativePath: vaultRootRelativePath(root, '', typeof change?.relativePath === 'string' ? change.relativePath : '') }))
            // App-internal runtime files (diagnostics, index) are never vault changes.
            .filter((change) => change.relativePath && !isRuntimeInternalVaultPath(change.relativePath))
            .map((change) => vaultChangeEvent(root, change.relativePath, change.event === 'unlink' ? 'unlink' : 'change', source, {
              ...(typeof change.contentHash === 'string' && change.contentHash ? { contentHash: change.contentHash } : {}),
              ...(typeof data.jobId === 'number' ? { generation: data.jobId } : {}),
            }))
          if (changes.length > 0) callback(root, changes)
        })
        remove = () => { void handle.remove() }
        if (!active) remove()
      } catch {
        // best-effort: no native listener, so the caller hears nothing
      }
    })()
    return () => {
      active = false
      this._vaultChangeListeners.delete(callback)
      remove?.()
    }
  }

  onVaultReplaced(callback: (event: VaultReplacedEvent) => void) {
    this._vaultReplacedListeners.add(callback)
    return () => {
      this._vaultReplacedListeners.delete(callback)
    }
  }

}

function homeArrivalStateFrom(raw: { enabled: boolean; homeSet: boolean; authorization: string; locationRevoked: boolean }): HomeArrivalState {
  const authorization = (['notDetermined', 'denied', 'whenInUse', 'always'] as const).find((value) => value === raw.authorization) ?? 'notDetermined'
  return { enabled: raw.enabled, homeSet: raw.homeSet, authorization, locationRevoked: raw.locationRevoked }
}
