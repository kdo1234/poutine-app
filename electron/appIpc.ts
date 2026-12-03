/**
 * app:* IPC except app:lanSync* (the helper, its stdin write and the hold map stay in main).
 * Settings writes, dialogs and window-session calls live here. Shared main locals are arguments.
 */
import { app, BrowserWindow, dialog, nativeTheme, Notification, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { hostname, release, totalmem } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import type { AppSettingsRecovery } from '../src/domain/appSettingsRecovery'
import type { ComponentStatusReport, WindowComponentStates } from '../src/domain/componentStatus'
import { nowDate } from '../src/domain/dateKeys'
import { isMissingFileError } from '../src/domain/errorText/errorCore'
import { isNotificationKind, type NotificationKind, type NotificationText } from '../src/domain/notificationContent'
import { isRecord, stringValue } from '../src/domain/unknownText'
import { readSetting } from '../src/domain/settings/readSetting'
import { settingRemovalPatch } from '../src/domain/settings/settingPatch'
import { requireVaultFlush, type VaultFlushReport } from '../src/domain/vaultFlush'
import { isPersistedTabLayout, newWindowVaultId, normalizeAppSettingsWithVaultIdentity, vaultRecordForPath, windowSessionFromSettings } from '../src/platform/vaultIdentity'
import { appSettingsEntriesChangeFrom, withMapEntries, type AppSettingsEntriesChange } from '../src/platform/appSettingsChange'
import type { IpcEventArgs } from '../src/platform/ipcEvents'
import { readBrowserClipPairingCode } from './browserClipPort'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import type { GlobalShortcutStatus, BrowserExtensionBrowser, BrowserExtensionInstallerResult, BrowserExtensionStatus, MacShareExtensionInstallerResult, MacShareExtensionStatus, SecurityPostureResult } from '../src/platform/hostIntegrationTypes'
import type { BackupFolderInfo, GitRepoArchiveListResult, GitRepoBackupStatusResult, GitRepoRestoreResult } from '../src/platform/gitPlatformTypes'
import type { SaveWindowTabLayoutRequest, SaveWindowTabLayoutResult } from '../src/platform/windowSessionTypes'
import type { SyncCommand, SyncCommandName, SyncEvent } from '../src/app/syncBridge'
import { notificationClickHandler } from './appNotification'
import { applyAppearanceTheme } from './appearanceTheme'
import { runCommand } from './commandRunner'
import { confirmDestructiveInMain } from './destructiveConfirm'
import { componentsRoot, readInstalledComponents } from './components/componentInstaller'
import { componentEntriesFor } from './platform/desktopFeatures'
import { diagnosticBundleText, diagnosticComponentRows, diagnosticComponentStates, diagnosticNativeLogNames, rendererTailText, windowComponentReport } from './diagnosticBundle'
import { openVaultFileExternally, type ExternalOpener } from './externalOpen'
import { answerBackupCancel, restorePasswordOption } from './gitRepoBackupStore'
import { gitPrerequisite, installCommandLineTools } from './gitPrerequisite'
import { lanConflictList, requestWhenHelperRuns } from './lanSyncHelperRequest'
import { conflictVaultForWindow } from './lanSyncConflictVault'
import { logElectronError, logRendererDiagnostic, mainLogFilePath, poutineElectronLogger } from './logger'
import { rotatedLogPaths, sizeRotatedLogRetention } from './persistedLog'
import { lanSyncSupported } from './platform/desktopCapabilities'
import { conflictInboxUsesGitRemote } from './platform/desktopFeatures'
import { hostPlatform } from './platform/host'
import { concatenatedRotatedLogTail, readRuntimeDebugLogTail, runtimeDebugLogExportMaxBytes } from '../src/domain/vaultLogRetention'
import { diagnosticTailRelativePath } from '../src/services/runtimeDiagnostics'
import { readSystemLocale } from './systemLocale'
import { grantOpenDialogFile } from './readOnlyImportRoots'
import { readFileTailNoFollow } from './vaultPathTrust'
import type { WindowTabLayoutSave } from './windowSessionStore'

const appDir = dirname(fileURLToPath(import.meta.url))

type AppIpcEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<AppIpcEvent, IpcMainEvent>, 'handle' | 'on'>

export type AppIpcDeps = {
  showOpenDialogWithParent: (options: OpenDialogOptions) => Promise<{ canceled: boolean; filePaths: string[] }>
  showSaveDialogWithParent: (options: SaveDialogOptions) => Promise<{ canceled: boolean; filePath?: string }>
  importReadRoots: { grantFile: (filePath: string | null) => void }
  evalConfigDirectory: (kind: 'test-gen' | 'eval') => string
  makeDirectory: (directory: string) => Promise<void>
  grantWritableStandaloneFile: (filePath: string | null | undefined) => void
  appSettingsStore: {
    recoveryToReport: () => AppSettingsRecovery
    updateEntries: (key: string, change: AppSettingsEntriesChange) => Promise<{ ok: true }>
  }
  readAppSettings: () => Promise<Record<string, unknown>>
  windowFromEvent: (event: AppIpcEvent) => BrowserWindow | null
  windowSessionIdForWindow: (win: BrowserWindow) => string
  updateAppSettings: (updater: (current: Record<string, unknown>) => Record<string, unknown>) => Promise<{ ok: true }>
  withRecentVault: (settings: Record<string, unknown>, root: string) => string[]
  windowSessionStore: {
    replaceWindowTabLayout: (request: WindowTabLayoutSave) => Promise<SaveWindowTabLayoutResult>
    currentTabLayout: (sessionId: string) => SaveWindowTabLayoutRequest['layout'] | null
  }
  installApplicationMenu: () => void
  approveNewConnectOrigins: (before: unknown, after: unknown) => Promise<void>
  browserExtensionStatusFromSettings: (settings: Record<string, unknown>) => BrowserExtensionStatus
  browserClipPairingCode: () => Promise<string>
  browserClipServerPort: () => number | null
  openBrowserExtensionInstallFlow: (browser: BrowserExtensionBrowser) => BrowserExtensionInstallerResult | Promise<BrowserExtensionInstallerResult>
  browserExtensionBrowserFromValue: (value: unknown) => BrowserExtensionBrowser
  openBrowserExtensionTarget: (browser: BrowserExtensionBrowser) => Promise<{ ok: true }>
  macShareExtensionStatus: () => Promise<MacShareExtensionStatus>
  openMacShareExtensionInstaller: () => Promise<MacShareExtensionInstallerResult>
  openMacShareExtensionSettings: () => Promise<{ ok: true }>
  readCurrentGitBranch: () => Promise<string>
  deviceIdentityId: () => string
  windowIsActivelyFocused: (win: BrowserWindow | null) => boolean
  notificationPrivacy: { report: (windowId: number, isLocked: boolean) => boolean; forget: (windowId: number) => void }
  showSystemNotification: (kind: NotificationKind, text: NotificationText, onClick?: (() => void) | null) => boolean
  sendAppCommand: (command: PoutineAppCommand, preferredWindow?: BrowserWindow | null, strategy?: 'default' | 'activation-stack', options?: { windowOnly?: boolean }) => void
  appCommandReadyWebContents: { add: (id: number) => void }
  flushPendingAppCommands: (win: BrowserWindow) => void
  consumeQueuedMacShares: (reason: 'listener-ready') => Promise<void>
  macShareInbox: { acknowledge: (shareId: unknown) => Promise<{ ok: true }> }
  captureSelectionToInbox: () => Promise<void>
  assertTrustedVaultRoot: (root: unknown) => Promise<string>
  externalOpener: ExternalOpener
  assertSenderVaultRoot: (senderId: number, root: unknown) => Promise<string>
  assertSenderReadableFilePath: (senderId: number, path: unknown) => Promise<string>
  cancelVaultBackup: () => boolean
  gitRepoBackupStore: {
    createVaultGitRepoArchive: (root: string, options?: { password?: string }) => Promise<string>
    gitRepoBackupStatus: (root: string, options?: { sinceHours?: number }) => Promise<Omit<GitRepoBackupStatusResult, 'ok'>>
    listVaultGitRepoArchives: (root: string) => Promise<Omit<GitRepoArchiveListResult, 'ok'>>
    extractVaultGitRepoArchive: (root: string, archivePath: string, options?: { password?: string }) => Promise<string>
    restoreVaultGitRepoArchiveExtract: (root: string, extractPath: string, options?: { password?: string }) => Promise<Pick<Extract<GitRepoRestoreResult, { ok: true }>, 'backupPath' | 'restoredCommit' | 'leftovers'>>
    restoreVaultGitRepoArchiveExtractFresh: (root: string, extractPath: string, options?: { password?: string }) => Promise<Pick<Extract<GitRepoRestoreResult, { ok: true }>, 'backupPath' | 'restoredCommit' | 'leftovers'>>
    deleteVaultGitRepoItem: (root: string, itemPath: string) => Promise<void>
    openVaultGitRepoArchive: (root: string, archivePath: string) => Promise<void>
    currentBackupFolderInfo: () => Promise<BackupFolderInfo>
    cancelBackupOperation: () => Promise<{ ok: true }>
  }
  globalShortcutStatus: () => GlobalShortcutStatus[]
  securityPostureProbe: { probeSecurityPosture: () => Promise<SecurityPostureResult> }
  flushAllRendererUnsavedData: (reason: string) => Promise<VaultFlushReport>
  flushAllWorkspaceGitCommits: () => Promise<VaultFlushReport>
  /** Main's part of the component status model, read for the diagnostics bundle. */
  componentRunning: (checkedAt: string) => ComponentStatusReport
  saveDiagnosticBundle: (diagnosticExportPath: string, text: string, options: { mode: number; preserveMode: boolean; createParents: boolean }) => Promise<void>
  vaultMounts: { roots: () => readonly string[]; subscriberIds: (root: string) => number[] }
  recentVaultsFromSettings: (settings: Record<string, unknown>) => readonly string[]
  appendPowerEventLog: (entry: Record<string, unknown>) => Promise<void>
  restartPoutineApp: () => Promise<{ ok: true }>
  createWindow: (options?: { sessionId?: string }) => Promise<unknown>
  appIsQuitting: () => boolean
  restartOllamaApp: () => Promise<{ ok: true } | { ok: false; reason: 'unsupported-platform' }>
  lanSyncConfigured: () => boolean
  /** The device has a sync identity, so the renderer will configure the helper. */
  lanSyncHasIdentity: () => boolean
  requestLanSyncResponse: <T>(command: SyncCommandName, match: (event: SyncEvent) => { value: T } | undefined, options: { timeoutMs: number; timeoutMessage: string; fields?: Partial<SyncCommand> }) => Promise<T>
  broadcastToWindows: (channel: 'vault:replaced', ...args: IpcEventArgs<'vault:replaced'>) => void
  serializeLanHelperCommand: <T>(repoPath: string, run: () => Promise<T>) => Promise<T>
  sendLanSyncCommand: (command: SyncCommand) => void
  lanSyncPendingCommands: Map<string, (event: SyncEvent) => void>
  assertRendererSettingsPatch: (patch: Record<string, unknown>, settingsBeforeWrite: Record<string, unknown>, callerMeta: unknown) => void
  assertAllowedSettingsVaultPath: (patch: Record<string, unknown>) => Promise<void>
}

function hostOsVersion(): string {
  const getSystemVersion = (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion
  return typeof getSystemVersion === 'function' ? getSystemVersion.call(process) : release()
}

/** A missing diagnostics file is an empty tail. Any other failure is logged and skipped. */
async function readBoundedTail(path: string, maxBytes: number) {
  try {
    return await readFileTailNoFollow(path, maxBytes)
  } catch (error) {
    if (!isMissingFileError(error)) logElectronError('diagnostics.log_tail_failed', error)
    return null
  }
}

/** main.log and its rotations, newest 5 MB, oldest line first (PV7). */
async function mainLogTail(): Promise<string> {
  try {
    return await concatenatedRotatedLogTail(
      rotatedLogPaths(mainLogFilePath(), sizeRotatedLogRetention.keep),
      (path, maxBytes) => readBoundedTail(path, maxBytes),
      runtimeDebugLogExportMaxBytes,
    )
  } catch (error) {
    logElectronError('diagnostics.main_log_failed', error)
    return ''
  }
}

async function readBundledDoc(relativePath: string) {
  const candidates = [
    join(app.getAppPath(), relativePath),
    join(appDir, '../../', relativePath),
    join(process.cwd(), relativePath),
  ]
  for (const path of candidates) {
    if (existsSync(path)) return readFile(path, 'utf8')
  }
  return `# ${relativePath}\n\nDocumentation is not available in this build.`
}

export function registerAppIpc(ipc: IpcLike, deps: AppIpcDeps): void {
  // Every conflict call names its vault (`root`): a trusted root the sending window mounted,
  // so a vault mounted beside the window's primary lists and resolves its own inbox.
  function conflictVaultFor(options: unknown, windowId: number) {
    return conflictVaultForWindow(options, windowId, {
      assertTrustedVaultRoot: deps.assertTrustedVaultRoot,
      mountedWindowIds: (root) => deps.vaultMounts.subscriberIds(root),
    })
  }

  // Run a committing conflict command serialized behind the per-repo git queue (so it
  // can't overlap a sync/rebase) and resolve the IPC promise on its terminal event.
  function runHelperConflictCommandSerialized(command: SyncCommand & { repoPath: string }): Promise<{ ok: true }>
  function runHelperConflictCommandSerialized<T>(command: SyncCommand & { repoPath: string }, value: (event: SyncEvent) => T): Promise<T>
  function runHelperConflictCommandSerialized(command: SyncCommand & { repoPath: string }, value: (event: SyncEvent) => unknown = () => ({ ok: true })): Promise<unknown> {
    const run = (): Promise<unknown> => new Promise((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); deps.lanSyncPendingCommands.delete(command.id); fn() }
      // Generous: the helper may wait up to its 90s .git lock timeout before committing.
      const timer = setTimeout(() => finish(() => reject(new Error('LAN sync helper did not resolve the conflict in time.'))), 95_000)
      deps.lanSyncPendingCommands.set(command.id, (event) => {
        if (event.kind === 'sync_conflict_resolved' || event.kind === 'sync_conflict_updated') finish(() => resolve(value(event)))
        else if (event.kind === 'error') finish(() => reject(new Error(event.message ?? 'Conflict resolution failed.')))
      })
      try {
        deps.sendLanSyncCommand(command)
      } catch (error) {
        finish(() => reject(error instanceof Error ? error : new Error('Unable to start LAN sync helper.')))
      }
    })
    return deps.serializeLanHelperCommand(command.repoPath, run)
  }

  ipc.handle('app:chooseSourceFile', async () => {
    const filePath = await grantOpenDialogFile(deps.importReadRoots, deps.showOpenDialogWithParent, {
      title: 'Choose a file to attach',
      buttonLabel: 'Attach',
    })
    if (!filePath) return null
    // Read-only: grants vault:readBinaryFile on this one file, same as the
    // eval/config file pickers — no vault write access (SEC-1).
    deps.importReadRoots.grantFile(filePath)
    // The size goes back with the path, so intake refuses a file over the cap before reading it (F3).
    return { path: filePath, fileName: basename(filePath), byteSize: (await stat(filePath)).size }
  })

  ipc.handle('app:chooseEvalConfigFile', async (_event, kind: 'test-gen' | 'eval') => {
    return grantOpenDialogFile(deps.importReadRoots, deps.showOpenDialogWithParent, {
      title: kind === 'test-gen' ? 'Open Test Gen Config' : 'Open Eval Config',
      message: kind === 'test-gen' ? 'Choose a repo-backed Test Gen TOML config.' : 'Choose a repo-backed Eval TOML config.',
      buttonLabel: kind === 'test-gen' ? 'Open Test Gen' : 'Open Eval Config',
      defaultPath: deps.evalConfigDirectory(kind),
      filters: [{ name: 'TOML', extensions: ['toml'] }],
    })
  })

  ipc.handle('app:chooseEvalConfigSaveFile', async (_event, kindInput: unknown, defaultNameInput: unknown = 'best.toml') => {
    const kind = kindInput === 'test-gen' ? 'test-gen' : 'eval'
    const defaultName = stringValue(defaultNameInput) || 'best.toml'
    const directory = deps.evalConfigDirectory(kind)
    await deps.makeDirectory(directory)
    const defaultPath = isAbsolute(defaultName)
      ? defaultName
      : join(directory, /\.toml$/i.test(defaultName) ? defaultName : `${defaultName.replace(/\.(json|toml)$/i, '')}.toml`)
    const options = {
      title: kind === 'test-gen' ? 'Save Test Gen config' : 'Save Eval config',
      message: 'Choose the repo config TOML filename.',
      buttonLabel: 'Save',
      defaultPath,
      filters: [{ name: 'TOML', extensions: ['toml'] }],
      properties: ['createDirectory', 'dontAddToRecent'],
    } satisfies SaveDialogOptions
    const result = await deps.showSaveDialogWithParent(options)
    const filePath = result.canceled || !result.filePath ? null : result.filePath
    deps.grantWritableStandaloneFile(filePath)
    return filePath
  })

  ipc.handle('app:confirmDestructive', (event, input: unknown) => confirmDestructiveInMain(input, (options) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
  }))

  // ST3: how the settings files came through this launch, for the one Settings banner.
  ipc.handle('app:globalShortcutStatus', () => deps.globalShortcutStatus())
  ipc.handle('app:settingsRecovery', () => deps.appSettingsStore.recoveryToReport())
  ipc.handle('app:readSettings', async (event) => {
    const settings = await deps.readAppSettings()
    const win = deps.windowFromEvent(event)
    const sessionId = win ? deps.windowSessionIdForWindow(win) : ''
    const normalizedSettings = normalizeAppSettingsWithVaultIdentity(settings, { windowId: sessionId || undefined })
    const windowSession = sessionId ? windowSessionFromSettings(normalizedSettings, sessionId) : undefined
    const vaultId = windowSession?.vaultId || readSetting(normalizedSettings, 'lastActiveVaultId') || ''
    const vaultRecord = vaultId ? readSetting(normalizedSettings, 'vaults')[vaultId] : undefined
    return {
      ...normalizedSettings,
      ...(sessionId ? { windowId: sessionId, windowSession } : {}),
      ...(vaultId ? { vaultId } : {}),
      ...(vaultRecord ? { vaultRecord, vaultPath: vaultRecord.path } : {}),
    }
  })

  ipc.handle('app:writeSettings', async (event, patch: Record<string, unknown>, callerMeta?: unknown) => {
    await deps.assertAllowedSettingsVaultPath(patch)
    const settingsBeforeWrite = await deps.readAppSettings()
    deps.assertRendererSettingsPatch(patch ?? {}, settingsBeforeWrite, callerMeta)
    const nextPatch = { ...patch }
    const eventWindow = deps.windowFromEvent(event)
    const sessionId = eventWindow ? deps.windowSessionIdForWindow(eventWindow) : ''
    let activatedVaultId = ''
    const layoutForActivatedVault = sessionId ? deps.windowSessionStore.currentTabLayout(sessionId) : null
    if ('theme' in nextPatch) applyAppearanceTheme(nativeTheme, nextPatch.theme, BrowserWindow.getAllWindows())
    const result = await deps.updateAppSettings((settingsForWrite) => {
      const normalizedSettings = normalizeAppSettingsWithVaultIdentity(settingsForWrite, { windowId: sessionId || undefined })
      const patchForWrite = { ...nextPatch }
      let nextVaults = readSetting(normalizedSettings, 'vaults')
      if (typeof patch.vaultPath === 'string' && patch.vaultPath.trim()) {
        const fallbackVault = vaultRecordForPath(patch.vaultPath)
        // A vault stamped with a durable id (settings.yaml vaultId) is re-keyed in
        // the registry by the renderer. Prefer that record over re-deriving the
        // path-hash fallback, or every vaultPath-bearing write would resurrect the
        // stale id and fight the migration.
        const stampedVault = Object.values(nextVaults).find(
          (record) => record.path === fallbackVault.path && record.id !== fallbackVault.id,
        )
        const vault = stampedVault ?? fallbackVault
        const existingVault = nextVaults[vault.id]
        const isAlreadyActiveVault = readSetting(normalizedSettings, 'lastActiveVaultId') === vault.id
          && existingVault?.path === vault.path
          && (!sessionId || readSetting(normalizedSettings, 'windows')[sessionId]?.vaultId === vault.id)
        activatedVaultId = vault.id
        if (!isAlreadyActiveVault) {
          nextVaults = {
            ...nextVaults,
            [vault.id]: {
              ...(nextVaults[vault.id] ?? {}),
              ...vault,
            },
          }
          if (stampedVault && nextVaults[fallbackVault.id]) {
            const { [fallbackVault.id]: _stale, ...rest } = nextVaults
            nextVaults = rest
          }
          patchForWrite.recentVaults = deps.withRecentVault(settingsForWrite, patch.vaultPath)
          patchForWrite.lastActiveVaultId = vault.id
          patchForWrite.vaults = nextVaults
        }
        delete patchForWrite.vaultPath
      }
      return patchForWrite
    })
    if (result.ok && sessionId && activatedVaultId && layoutForActivatedVault) {
      await deps.windowSessionStore.replaceWindowTabLayout({
        sessionId,
        vaultId: activatedVaultId,
        layout: layoutForActivatedVault,
      })
    }
    deps.installApplicationMenu()
    if (result.ok) await deps.approveNewConnectOrigins(settingsBeforeWrite, await deps.readAppSettings())
    return result
  })
  // ST1: one map setting's entries changed on the current map inside the settings queue, so two
  // windows that each change their own entry keep both. The same trust checks as a whole patch.
  ipc.handle('app:writeSettingsEntries', async (_event, key: unknown, change: unknown, callerMeta?: unknown) => {
    if (typeof key !== 'string' || !key || key === 'vaultPath') throw new Error('A settings entry change needs a map setting key.')
    const entries = appSettingsEntriesChangeFrom(change)
    const settingsBeforeWrite = await deps.readAppSettings()
    deps.assertRendererSettingsPatch({ [key]: withMapEntries(settingsBeforeWrite[key], entries) }, settingsBeforeWrite, callerMeta)
    const result = await deps.appSettingsStore.updateEntries(key, entries)
    if (result.ok) await deps.approveNewConnectOrigins(settingsBeforeWrite, await deps.readAppSettings())
    return result
  })
  // Reset View keeps the Settings tab it ran from: the renderer sends that reset layout and it is
  // saved as the window's tab layout, so the kept tab is restored on the next launch.
  ipc.handle('app:resetViewState', async (event, options: Record<string, unknown>) => {
    if (!isRecord(options) || !isPersistedTabLayout(options.layout)) throw new Error('Invalid reset view request.')
    const layout = options.layout
    const win = deps.windowFromEvent(event)
    const sessionId = win ? deps.windowSessionIdForWindow(win) : ''
    const layoutDensity = typeof options.layoutDensity === 'string' ? options.layoutDensity : 'dense'
    const fontScalePercent = typeof options.fontScalePercent === 'number' ? options.fontScalePercent : 0
    const settings = await deps.readAppSettings()
    const normalized = normalizeAppSettingsWithVaultIdentity(settings, { windowId: sessionId || undefined })
    const vaultId = sessionId ? normalized.windows[sessionId]?.vaultId || normalized.lastActiveVaultId || '' : normalized.lastActiveVaultId || ''
    const result = await deps.updateAppSettings(() => ({ layoutDensity, fontScalePercent }))
    if (result.ok && sessionId && vaultId) {
      await deps.windowSessionStore.replaceWindowTabLayout({
        sessionId,
        vaultId,
        layout,
      })
    }
    deps.installApplicationMenu()
    return result
  })

  // The pairing code goes only to the app's own page over IPC, never over the clip server.
  // The status every window probes at boot reads no secret; the pairing code (a Keychain-encrypted
  // secret, made on first read) is its own call, from Settings ▸ Browser Clipper only (KEYCHAIN-LAZY).
  ipc.handle('app:browserExtensionStatus', async () => ({ ...deps.browserExtensionStatusFromSettings(await deps.readAppSettings()), clipServerPort: deps.browserClipServerPort() }))
  ipc.handle('app:browserClipPairingCode', async () => {
    try {
      return { pairingCode: await readBrowserClipPairingCode(deps.browserClipPairingCode) }
    } catch (error) {
      // Settings says the clipper can't be paired; the reason goes to the log.
      logElectronError('browser_clip.pairing_code_failed', error)
      return { pairingCode: '' }
    }
  })
  ipc.handle('app:openBrowserExtensionInstaller', async (_event, browser: unknown) => deps.openBrowserExtensionInstallFlow(deps.browserExtensionBrowserFromValue(browser)))
  ipc.handle('app:openBrowserExtensionTarget', async (_event, browser: unknown) => deps.openBrowserExtensionTarget(deps.browserExtensionBrowserFromValue(browser)))
  ipc.handle('app:macShareExtensionStatus', async () => deps.macShareExtensionStatus())
  ipc.handle('app:openMacShareExtensionInstaller', async () => deps.openMacShareExtensionInstaller())
  ipc.handle('app:openMacShareExtensionTarget', async () => deps.openMacShareExtensionSettings())
  ipc.handle('app:readGitBranch', async () => deps.readCurrentGitBranch())
  ipc.handle('app:deviceIdentity', () => ({ deviceId: deps.deviceIdentityId() }))
  ipc.handle('app:gitPrerequisite', async () => gitPrerequisite())
  ipc.handle('app:installCommandLineTools', () => installCommandLineTools())
  ipc.handle('app:requestNotificationPermission', () => {
    return Notification.isSupported() ? { granted: true as const } : { granted: false as const, reason: 'unsupported' as const }
  })
  ipc.handle('app:isFocused', (event) => deps.windowIsActivelyFocused(deps.windowFromEvent(event)))

  // D4: the renderer's app locale takes its region, hour cycle and week start from the OS, not Chromium's UI language.
  ipc.on('app:system-locale', (event) => {
    event.returnValue = readSystemLocale(app.getSystemLocale(), systemPreferences.getUserDefault?.bind(systemPreferences))
  })
  // Installed RAM, for the model fit checks. Main reads it: a sandboxed preload on Linux can't.
  ipc.on('app:system-memory', (event) => {
    event.returnValue = totalmem()
  })
  ipc.on('app:lock-state', (event, locked: unknown) => {
    const sender = event.sender
    if (deps.notificationPrivacy.report(sender.id, locked === true)) sender.once('destroyed', () => deps.notificationPrivacy.forget(sender.id))
  })

  ipc.handle('app:notify', (event, payload: { kind?: unknown; title?: string; body?: string; command?: PoutineAppCommand }) => {
    const title = typeof payload?.title === 'string' && payload.title.trim() ? payload.title.trim() : 'Poutine'
    const body = typeof payload?.body === 'string' ? payload.body.trim() : ''
    // The click runs in the window that posted it, never in whichever is focused (electron/appNotification.ts).
    const onClick = notificationClickHandler(deps.windowFromEvent(event), payload?.command, {
      isLive: (win) => !win.isDestroyed(),
      send: (command, win) => deps.sendAppCommand(command, win, 'default', { windowOnly: true }),
    })
    // The channel row's validator admits only a NotificationKind; this narrows the type for the call.
    if (!isNotificationKind(payload?.kind)) throw new Error(`Unknown notification kind: ${String(payload?.kind)}.`)
    return deps.showSystemNotification(payload.kind, { title, body }, onClick) ? { ok: true as const } : { ok: false as const, reason: 'unsupported' as const }
  })
  ipc.on('app:command-listener-ready', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    deps.appCommandReadyWebContents.add(event.sender.id)
    deps.flushPendingAppCommands(win)
    // A page that can show Quick Entry is ready: shares a gone page held go out again.
    void deps.consumeQueuedMacShares('listener-ready')
  })
  // The page saved or discarded a share: main deletes its file (only a share it sent; SEC-1).
  ipc.handle('app:acknowledgeShare', async (_event, shareId: unknown) => {
    return await deps.macShareInbox.acknowledge(shareId)
  })
  ipc.handle('app:captureSelectionToInbox', async () => deps.captureSelectionToInbox())
  ipc.handle('app:revealVault', async (_event, root: string) => {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
      deps.externalOpener.showItemInFolder(trustedRoot)
      return { ok: true }
  })
  // A read-error notice's Show File (SE4): the file, inside a vault this window has open.
  ipc.handle('app:revealVaultFile', async (event, root: string, relativePath: string) => {
    try {
      const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
      deps.externalOpener.showItemInFolder(await deps.assertSenderReadableFilePath(event.sender.id, join(trustedRoot, String(relativePath))))
      return { ok: true }
    } catch (error) {
      poutineElectronLogger.exception('vault_file.reveal_failed', error)
      throw error
    }
  })
  // A source file's Open externally (SE5): the file, inside a vault this window has open, in its default app.
  // Only a document opens: anything else (a program, a script, a bundle, no extension, an execute bit) or a folder is refused (electron/externalOpen.ts).
  ipc.handle('app:openVaultFileExternally', async (event, root: string, relativePath: string) => {
    try {
      const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
      const file = await deps.assertSenderReadableFilePath(event.sender.id, join(trustedRoot, String(relativePath)))
      return await openVaultFileExternally(deps.externalOpener, file, stat)
    } catch (error) {
      poutineElectronLogger.exception('vault_file.open_externally_failed', error)
      throw error
    }
  })

  ipc.handle('app:cancelBackupVault', () => (deps.cancelVaultBackup() ? { ok: true as const } : { ok: false as const, reason: 'not-running' as const }))
  // R14: the backup, unpack and restore channels answer `cancelled` for a stopped run; every other failure rejects with its cause.
  ipc.handle('app:backupVaultGitRepo', async (event, root: string, options?: { password?: string }) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return answerBackupCancel(async () => ({
      ok: true as const,
      path: await deps.gitRepoBackupStore.createVaultGitRepoArchive(trustedRoot, { password: typeof options?.password === 'string' ? options.password : undefined }),
    }))
  })
  ipc.handle('app:gitRepoBackupStatus', async (event, root: string, options?: { sinceHours?: number }) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return { ok: true as const, ...(await deps.gitRepoBackupStore.gitRepoBackupStatus(trustedRoot, options)) }
  })
  ipc.handle('app:listVaultGitRepoArchives', async (event, root: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return { ok: true as const, ...(await deps.gitRepoBackupStore.listVaultGitRepoArchives(trustedRoot)) }
  })
  ipc.handle('app:extractVaultGitRepoArchive', async (event, root: string, archivePath: string, options?: { password?: string }) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return answerBackupCancel(async () => ({
      ok: true as const,
      path: await deps.gitRepoBackupStore.extractVaultGitRepoArchive(trustedRoot, archivePath, { password: typeof options?.password === 'string' ? options.password : undefined }),
    }))
  })
  ipc.handle('app:restoreVaultGitRepoArchiveExtract', async (event, root: string, extractPath: string, options?: { password?: unknown }) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return answerBackupCancel(async () => {
      const { backupPath, restoredCommit, leftovers } = await deps.gitRepoBackupStore.restoreVaultGitRepoArchiveExtract(trustedRoot, extractPath, restorePasswordOption(options))
      return { ok: true as const, backupPath, restoredCommit, leftovers }
    })
  })
  ipc.handle('app:restoreVaultGitRepoArchiveExtractFresh', async (event, root: string, extractPath: string, options?: { password?: unknown }) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return answerBackupCancel(async () => {
      const { backupPath, restoredCommit, leftovers } = await deps.gitRepoBackupStore.restoreVaultGitRepoArchiveExtractFresh(trustedRoot, extractPath, restorePasswordOption(options))
      return { ok: true as const, backupPath, restoredCommit, leftovers }
    })
  })
  ipc.handle('app:deleteVaultGitRepoItem', async (event, root: string, itemPath: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    await deps.gitRepoBackupStore.deleteVaultGitRepoItem(trustedRoot, itemPath)
    return { ok: true as const }
  })
  ipc.handle('app:openVaultGitRepoArchive', async (event, root: string, archivePath: string) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    await deps.gitRepoBackupStore.openVaultGitRepoArchive(trustedRoot, archivePath)
    return { ok: true as const }
  })
  ipc.handle('app:pickBackupFolder', async () => {
    const current = await deps.gitRepoBackupStore.currentBackupFolderInfo()
    const result = await deps.showOpenDialogWithParent({
      title: 'Choose Backup Location',
      message: 'Choose the folder where Poutine should save vault backups.',
      buttonLabel: 'Use Folder',
      defaultPath: current.path,
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    })
    if (result.canceled || !result.filePaths[0]) return { ok: false as const, reason: 'cancelled' as const }
    const selectedPath = resolve(result.filePaths[0])
    await deps.makeDirectory(selectedPath)
    await deps.updateAppSettings((settings) => ({ ...settings, customBackupFolderPath: selectedPath }))
    return { ok: true as const, path: selectedPath, type: 'custom' as const }
  })
  ipc.handle('app:getBackupFolderInfo', async () => deps.gitRepoBackupStore.currentBackupFolderInfo())
  ipc.handle('app:clearCustomBackupFolder', async () => {
    await deps.updateAppSettings(() => settingRemovalPatch('customBackupFolderPath', 'main'))
    return deps.gitRepoBackupStore.currentBackupFolderInfo()
  })
  ipc.handle('app:cancelBackupOperation', () => deps.gitRepoBackupStore.cancelBackupOperation())

  ipc.handle('app:securityPosture', async () => {
    try {
      return await deps.securityPostureProbe.probeSecurityPosture()
    } catch (_error) {
      return { ok: false, reason: 'posture-failed' }
    }
  })
  ipc.handle('app:openFileVaultSettings', async () => {
    if (hostPlatform() !== 'darwin') return { ok: false, reason: 'unsupported-platform' }
    const urls = [
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?FileVault',
      'x-apple.systempreferences:com.apple.preference.security?FDE',
    ]
    for (const url of urls) {
      const opened = await runCommand('open', [url], { allowFailure: true })
      if (opened.code === 0) return { ok: true }
    }
    throw new Error('Unable to open FileVault settings.')
  })

  ipc.handle('app:exportDiagnosticBundle', async (_event, root: string, windowStates?: WindowComponentStates) => {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const settings = await deps.readAppSettings()
    const exportedAt = nowDate()
    const defaultPath = join(app.getPath('desktop'), `poutine-diagnostics-${exportedAt.toISOString().replace(/[:.]/g, '-')}.json`)
    const result = await deps.showSaveDialogWithParent({
      title: 'Export Diagnostics',
      defaultPath,
      buttonLabel: 'Export',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return { ok: false, reason: 'cancelled' }
    await requireVaultFlush(deps.flushAllRendererUnsavedData, deps.flushAllWorkspaceGitCommits, 'export-diagnostic-bundle')
    const diagnosticExportPath = result.filePath
    const rendererTail = rendererTailText(
      (await readBoundedTail(join(trustedRoot, diagnosticTailRelativePath), runtimeDebugLogExportMaxBytes))?.content ?? '',
      await readRuntimeDebugLogTail((relativePath, maxBytes) => readBoundedTail(join(trustedRoot, relativePath), maxBytes)),
    )
    const nativeLogs: Record<string, string> = {}
    for (const name of diagnosticNativeLogNames) {
      const content = (await readBoundedTail(join(trustedRoot, '.poutine/diagnostics', name), runtimeDebugLogExportMaxBytes))?.content ?? ''
      if (content.trim()) nativeLogs[name] = content
    }
    let components: ReturnType<typeof diagnosticComponentRows> = []
    try {
      components = diagnosticComponentRows(componentEntriesFor(hostPlatform()), readInstalledComponents(componentsRoot(app.getPath('userData'))), hostPlatform())
    } catch (error) {
      logElectronError('diagnostics.components_failed', error)
    }
    const checkedAt = exportedAt.toISOString()
    await deps.saveDiagnosticBundle(diagnosticExportPath, diagnosticBundleText({
      exportedAt: checkedAt,
      appVersion: app.getVersion(),
      osVersion: hostOsVersion(),
      platform: hostPlatform(),
      arch: process.arch,
      vaultRoot: trustedRoot,
      // best-effort: a branch name that cannot be read is blank in the diagnostic bundle
      gitBranch: await deps.readCurrentGitBranch().catch(() => ''),
      watchedVaults: deps.vaultMounts.roots(),
      recentVaults: deps.recentVaultsFromSettings(settings),
      settings: {
        theme: readSetting(settings, 'theme'),
        selectedModel: readSetting(settings, 'selectedModel'),
        transcriptBackend: readSetting(settings, 'transcriptBackend'),
        notificationsEnabled: readSetting(settings, 'notificationsEnabled'),
      },
      mainLog: await mainLogTail(),
      rendererTail,
      nativeLogs,
      lastAction: (await readBoundedTail(join(trustedRoot, '.poutine/diagnostics/last-action.json'), runtimeDebugLogExportMaxBytes))?.content ?? '',
      components,
      componentStates: diagnosticComponentStates({ ...windowComponentReport(windowStates), ...deps.componentRunning(checkedAt) }, checkedAt),
    }), { mode: 0o644, preserveMode: true, createParents: false })
    return { ok: true, path: diagnosticExportPath }
  })

  ipc.handle('app:appendPowerLog', async (_event, entry: Record<string, unknown>) => {
    await deps.appendPowerEventLog(entry)
    return { ok: true }
  })

  ipc.handle('app:appendMainLog', (_event, entry) => {
    logRendererDiagnostic(entry)
    return { ok: true }
  })
  ipc.handle('app:reopen', async () => {
    return deps.restartPoutineApp()
  })
  ipc.handle('app:newWindow', async (event) => {
    const sourceWindow = deps.windowFromEvent(event)
    const sourceSessionId = sourceWindow ? deps.windowSessionIdForWindow(sourceWindow) : ''
    const settings = await deps.readAppSettings()
    const sessionId = `window_${randomUUID().replace(/-/g, '').slice(0, 10)}`
    // The store's activation patch moves lastActiveVaultId with the new window's session.
    const vaultId = newWindowVaultId(settings, sourceSessionId)
    if (vaultId) {
      await deps.windowSessionStore.replaceWindowTabLayout({
        sessionId,
        vaultId,
        layout: {
          activeWorkspaceTabId: '',
          activeRightWorkspaceTabIds: [],
          rightWorkspaceTabGroups: [],
          workspacePanels: [],
        },
      })
    }
    await deps.createWindow({ sessionId })
    return { ok: true }
  })
  ipc.handle('app:isAlwaysOnTop', (event) => deps.windowFromEvent(event)?.isAlwaysOnTop() ?? false)
  // QUIT-INPUT: preload asks at startup, so a page loaded during the quit locks its editors.
  ipc.handle('app:quitStarted', () => deps.appIsQuitting())
  ipc.handle('app:setAlwaysOnTop', (event, pinned: boolean) => {
    const nextPinned = Boolean(pinned)
    const win = deps.windowFromEvent(event)
    win?.setAlwaysOnTop(nextPinned, 'floating')
    return { ok: true, pinned: win?.isAlwaysOnTop() ?? nextPinned }
  })
  ipc.handle('app:isWindowFullScreen', (event) => deps.windowFromEvent(event)?.isFullScreen() ?? false)
  ipc.handle('app:restartOllama', async () => deps.restartOllamaApp())

  // Desktop device info for the sync identity. The default sync name is otherwise the
  // generic "Mac"; surface the machine's real name (System Settings → General → About →
  // Name) so peers see e.g. "Alex's MacBook Pro" instead. scutil gives the friendly
  // ComputerName; fall back to the network hostname, then "Mac". The lookup is async
  // (runCommand, 1.5 s): a missing tool or a slow answer must not block the main process.
  ipc.handle('app:getDeviceInfo', async () => {
    const lookedUp = await runCommand('scutil', ['--get', 'ComputerName'], { timeoutMs: 1500 })
    const lookedUpName = lookedUp.code === 0 ? lookedUp.stdout.trim() : ''
    const name = lookedUpName || (hostname() || 'Mac').replace(/\.local$/i, '')
    return { kind: 'mac' as const, name, displayName: name }
  })

  ipc.handle('app:listSyncConflicts', async (ipcEvent, options: unknown) => {
    // A host with LAN sync off never starts the helper. Asking it waits out the timeout (PORT-1);
    // PoutineGitRemote answers there instead (gitRemoteConflicts.ts).
    const gitRemote = conflictInboxUsesGitRemote(hostPlatform())
    return lanConflictList(gitRemote || lanSyncSupported(hostPlatform()), async () => {
      const repoPath = await conflictVaultFor(options, ipcEvent.sender.id)
      return requestWhenHelperRuns({ configured: () => gitRemote || deps.lanSyncConfigured(), hasIdentity: deps.lanSyncHasIdentity }, () => deps.requestLanSyncResponse(
        'list_conflicts',
        (event) => event.kind === 'conflicts' ? { value: { conflicts: event.conflictEntries ?? [], heldDeletions: event.heldDeletions ?? [], unrelatedHistories: event.unrelatedHistories ?? [] } } : undefined,
        { timeoutMs: 30_000, timeoutMessage: 'LAN sync helper did not return conflicts in time.', fields: { id: '', command: 'list_conflicts', repoPath } },
      ))
    })
  })

  ipc.handle('app:resolveSyncConflict', async (event, options: { id?: string; decision?: string }) => {
    if (!options?.id || !options?.decision) throw new Error('id and decision are required')
    const repoPath = await conflictVaultFor(options, event.sender.id)
    return runHelperConflictCommandSerialized({ id: randomUUID(), command: 'resolve_conflict', conflictId: options.id, decision: options.decision, repoPath })
  })

  ipc.handle('app:resolveHeldSyncDeletion', async (event, options: { id?: string; decision?: string }) => {
    if (!options?.id || (options.decision !== 'apply' && options.decision !== 'keep')) throw new Error('id and decision (apply or keep) are required')
    const repoPath = await conflictVaultFor(options, event.sender.id)
    return runHelperConflictCommandSerialized(
      { id: randomUUID(), command: 'resolve_held_deletion', conflictId: options.id, decision: options.decision, repoPath },
      (reply) => ({ removed: (reply.changedPaths ?? []).map((changed) => changed.path) }),
    )
  })

  ipc.handle('app:resolveUnrelatedSyncHistory', async (event, options: { id?: string; decision?: string }) => {
    if (!options?.id || !['keepLocal', 'keepIncoming', 'askAgain'].includes(options.decision ?? '')) throw new Error('id and decision (keepLocal, keepIncoming or askAgain) are required')
    const repoPath = await conflictVaultFor(options, event.sender.id)
    await runHelperConflictCommandSerialized({ id: randomUUID(), command: 'resolve_unrelated_history', conflictId: options.id, decision: options.decision, repoPath })
    // SY6: taking the peer's history replaced the whole vault, as a restore does.
    if (options.decision === 'keepIncoming') deps.broadcastToWindows('vault:replaced', { root: repoPath, reason: 'backup-restore' })
  })

  ipc.handle('app:resolveSyncConflictGroup', async (event, options: { resolutions?: Array<{ id: string; decision: string; value?: string }> }) => {
    const resolutions = options?.resolutions ?? []
    if (resolutions.length === 0) throw new Error('resolutions are required')
    const repoPath = await conflictVaultFor(options, event.sender.id)
    return runHelperConflictCommandSerialized({ id: randomUUID(), command: 'resolve_conflict_group', resolutions, repoPath })
  })

  ipc.handle('app:promoteSyncConflictCopy', async (event, options: { id?: string }) => {
    if (!options?.id) throw new Error('id is required')
    const repoPath = await conflictVaultFor(options, event.sender.id)
    return runHelperConflictCommandSerialized({ id: randomUUID(), command: 'promote_conflict_copy', conflictId: options.id, repoPath })
  })

  ipc.handle('app:discardSyncConflictCopy', async (event, options: { id?: string }) => {
    if (!options?.id) throw new Error('id is required')
    const repoPath = await conflictVaultFor(options, event.sender.id)
    return runHelperConflictCommandSerialized({ id: randomUUID(), command: 'discard_conflict_copy', conflictId: options.id, repoPath })
  })

  ipc.handle('app:readDocs', async () => {
    const [userGuide, technicalGuide] = await Promise.all([
      readBundledDoc('docs/user-guide.md'),
      readBundledDoc('docs/technical-guide.md'),
    ])
    return { userGuide, technicalGuide }
  })
}
