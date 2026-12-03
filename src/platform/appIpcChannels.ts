/**
 * app:* rows of the IPC channel table, except app:lanSync* (those live in
 * lanSyncIpcChannels.ts). ipcComposition.ts spreads these into the runtime table.
 */
import { objectKinds, type NewObjectActionId } from '../domain/objectKindConfig'
import { invoke, message, v } from './ipcContract'
import { persistedTabLayout } from './windowSessionIpcChannels'
import type { SystemLocale } from '../domain/appLocale'
import type { AppSettingsRecovery } from '../domain/appSettingsRecovery'
import type { NotificationKind } from '../domain/notificationContent'
import type { PoutineAppCommand } from './appCommandTypes'
import type { AppSettingsEntriesChange } from './appSettingsChange'
import type { BackupFolderInfo, BackupFolderPickResult, GitRepoArchiveListResult, GitRepoArchiveSaved, GitRepoBackupStatusResult, GitRepoRestoreResult } from './gitPlatformTypes'
import type { GlobalShortcutStatus, BrowserExtensionInstallerResult, BrowserExtensionStatus, MacShareExtensionInstallerResult, MacShareExtensionStatus, SecurityPostureResult } from './hostIntegrationTypes'
import type { ConfirmDestructiveOptions, ConfirmDestructiveResult } from './platformApiTypes'
import type { HeldSyncDeletion, HeldSyncDeletionDecision, SyncConflictDecision, SyncConflictEntry, UnrelatedSyncHistory, UnrelatedSyncHistoryDecision } from './syncConflictTypes'
import type { ComponentRunningState, WindowComponentStates } from '../domain/componentStatus'
import type { ResetViewStateRequest, SaveWindowTabLayoutResult } from './windowSessionTypes'

/** @notObjectKind what a share or capture command suggests making (a task, a note or a task list), not an object kind dispatch. */
const suggestedCaptureKind = v.literals<NonNullable<NonNullable<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }['command']>['suggestedKind']>>()({ task: true, note: true, 'task-list': true })


/** `new.<kind>` for every object kind, plus chat. `v.literals` requires each key; a new kind needs no hand entry. */
const runningStateShape = v.shape<ComponentRunningState>()({ state: v.oneOf('not-set-up', 'starting', 'running', 'stopped', 'unreachable'), reason: v.optional(v.string), checkedAt: v.string })
const newObjectCommandMembers: Record<NewObjectActionId, true> = Object.fromEntries(
  [...objectKinds, 'chat'].map((name) => [`new.${name}`, true]),
) as Record<NewObjectActionId, true>

export const appIpcChannels = {
  // app
  'app:flush-unsaved-data-complete': message<void>()(v.string, v.boolean),
  'app:system-locale': message<SystemLocale>()(),
  'app:system-memory': message<number>()(),
  'app:chooseSourceFile': invoke<{ path: string; fileName: string; byteSize?: number } | null>()(),
  'app:chooseEvalConfigFile': invoke<string | null>()(v.oneOf('test-gen', 'eval')),
  'app:chooseEvalConfigSaveFile': invoke<string | null>()(v.oneOf('test-gen', 'eval'), v.optional(v.string)),
  'app:confirmDestructive': invoke<ConfirmDestructiveResult>()(v.shape<ConfirmDestructiveOptions>()({
    title: v.string,
    message: v.string,
    confirmTitle: v.optional(v.string),
    cancelTitle: v.optional(v.string),
    choices: v.optional(v.arrayOf(v.string)),
    defaultChoice: v.optional(v.number),
  })),
  'app:readDocs': invoke<{ userGuide: string; technicalGuide: string }>()(),
  'app:readGitBranch': invoke<string>()(),
  /** The sync device id main minted at boot (Mac). */
  'app:deviceIdentity': invoke<{ deviceId: string }>()(),
  'app:gitPrerequisite': invoke<{ available: boolean }>()(),
  'app:installCommandLineTools': invoke<{ ok: true }>()(),
  'app:readSettings': invoke<Record<string, unknown>>()(),
  'app:settingsRecovery': invoke<AppSettingsRecovery>()(),
  'app:writeSettings': invoke<{ ok: true }>()(v.object<Record<string, unknown>>(), v.shape<{ keys: string[]; stack: string | undefined; }>()({ keys: v.arrayOf(v.string), stack: v.optional(v.string) })),
  'app:writeSettingsEntries': invoke<{ ok: true }>()(v.string, v.shape<AppSettingsEntriesChange>()({
    set: v.optional(v.record(v.unknown)),
    remove: v.optional(v.arrayOf(v.string)),
    add: v.optional(v.record(v.number)),
  }), v.shape<{ keys: string[]; stack: string | undefined; }>()({ keys: v.arrayOf(v.string), stack: v.optional(v.string) })),
  'app:resetViewState': invoke<SaveWindowTabLayoutResult>()(v.shape<ResetViewStateRequest>()({
    layoutDensity: v.string,
    fontScalePercent: v.number,
    workspaceSplitPercent: v.number,
    layout: persistedTabLayout,
  })),
  'app:browserExtensionStatus': invoke<BrowserExtensionStatus>()(),
  'app:browserClipPairingCode': invoke<{ pairingCode: string }>()(),
  'app:openBrowserExtensionInstaller': invoke<BrowserExtensionInstallerResult>()(v.oneOf('chrome', 'safari')),
  'app:openBrowserExtensionTarget': invoke<{ ok: true }>()(v.oneOf('chrome', 'safari')),
  'app:macShareExtensionStatus': invoke<MacShareExtensionStatus>()(),
  'app:openMacShareExtensionInstaller': invoke<MacShareExtensionInstallerResult>()(),
  'app:openMacShareExtensionTarget': invoke<{ ok: true }>()(),
  'app:requestNotificationPermission': invoke<{ granted: true } | { granted: false; reason: 'unsupported' | 'denied' }>()(),
  'app:isFocused': invoke<boolean>()(),
  'app:notify': invoke<{ ok: true } | { ok: false; reason: 'unsupported' | 'not-permitted' }>()(v.shape<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }>()({
    kind: v.literals<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }['kind']>()({ 'chat-reply': true, 'eval-finished': true, 'download-complete': true, 'download-failed': true, 'backup-saved': true, 'agent-run-failed': true, 'routine-finished': true, 'routine-failed': true, 'routine-approvals-waiting': true, 'quick-entry-failed': true, 'send-to-inbox-failed': true }),
    title: v.optional(v.string),
    body: v.optional(v.string),
    command: v.optional(v.shape<NonNullable<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }['command']>>()({
      id: v.literals<NonNullable<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }['command']>['id']>()({ 'commandPalette.open': true, 'quickEntry.open': true, 'inbox.captureSelection': true, 'file.chooseVault': true, 'file.createVault': true, 'file.revealVault': true, 'file.backupVault': true, 'file.exportDiagnostics': true, 'file.openSettings': true, 'file.openVaultPath': true, 'file.newWindow': true, 'file.restart': true, 'file.save': true, ...newObjectCommandMembers, 'navigate.chats': true, 'navigate.tasks': true, 'navigate.notes': true, 'navigate.projects': true, 'navigate.people': true, 'navigate.transcripts': true, 'navigate.papers': true, 'navigate.sources': true, 'navigate.calendar': true, 'navigate.search': true, 'navigate.newTab': true, 'navigate.tab1': true, 'navigate.tab2': true, 'navigate.tab3': true, 'navigate.tab4': true, 'navigate.tab5': true, 'navigate.tab6': true, 'navigate.tab7': true, 'navigate.tab8': true, 'navigate.lastTab': true, 'navigate.allTabs': true, 'navigate.closeOtherTabs': true,
      'navigate.reopenClosedTab': true,
      'navigate.back': true,
      'navigate.forward': true, 'navigate.nextTab': true, 'navigate.previousTab': true, 'navigate.moveTabNextGroup': true, 'navigate.moveTabPreviousGroup': true, 'navigate.closeTab': true, 'object.raw': true, 'object.id': true, 'object.history': true, 'chat.chooseModel': true, 'object.pin': true, 'object.undoDelete': true, 'edit.undo': true, 'edit.redo': true, 'sync.reindex': true, 'sync.restartOllama': true, 'view.toggleSidebar': true, 'find.open': true, 'find.next': true, 'find.previous': true, 'find.useSelection': true, 'notes.insertLiveTable': true, 'edit.undoGrade': true, 'learn.review': true, 'learn.makeCard': true, 'chat.attachFiles': true, 'help.open': true, 'browser.open': true, 'search.vault': true, 'open.chat': true, 'open.object': true, 'open.link': true, 'share.failed': true }),
      path: v.optional(v.string),
      objectId: v.optional(v.string),
      chatId: v.optional(v.string),
      text: v.optional(v.string),
      html: v.optional(v.string),
      url: v.optional(v.string),
      imageDataUrl: v.optional(v.string),
      files: v.optional(v.arrayOf(v.shape<NonNullable<NonNullable<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }['command']>['files']>[number]>()({
        name: v.string,
        mimeType: v.string,
        bytes: v.bytes,
      }))),
      projectId: v.optional(v.string),
      suggestedKind: v.optional(suggestedCaptureKind),
      source: v.optional(v.literals<NonNullable<NonNullable<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }['command']>['source']>>()({ share: true, dock: true, manual: true, 'mac-selection': true, 'mac-clipboard': true, 'windows-clipboard': true, 'linux-clipboard': true, 'smart-add': true })),
      shareId: v.optional(v.string),
      location: v.optional(v.literals<NonNullable<NonNullable<{ kind: NotificationKind; title?: string; body?: string; command?: PoutineAppCommand }['command']>['location']>>()({ default: true, choose: true })),
      browserPanelId: v.optional(v.string),
    })),
  })),
  'app:lock-state': message<void>()(v.boolean),
  'app:captureSelectionToInbox': invoke<void>()(),
  'app:acknowledgeShare': invoke<{ ok: true }>()(v.string),
  'app:revealVault': invoke<{ ok: true }>()(v.string),
  'app:openVaultFileExternally': invoke<{ ok: true } | { ok: false; reason: 'folder' | 'not-a-document' }>()(v.string, v.string),
  'app:revealVaultFile': invoke<{ ok: true }>()(v.string, v.string),
  'app:cancelBackupVault': invoke<{ ok: true } | { ok: false; reason: 'not-running' }>()(),
  'app:backupVaultGitRepo': invoke<GitRepoArchiveSaved>()(v.string, v.optional(v.shape<{ password?: string }>()({ password: v.optional(v.string) }))),
  'app:gitRepoBackupStatus': invoke<GitRepoBackupStatusResult>()(v.string, v.optional(v.shape<{ sinceHours?: number }>()({ sinceHours: v.optional(v.number) }))),
  'app:listVaultGitRepoArchives': invoke<GitRepoArchiveListResult>()(v.string),
  'app:extractVaultGitRepoArchive': invoke<GitRepoArchiveSaved>()(v.string, v.string, v.optional(v.shape<{ password?: string }>()({ password: v.optional(v.string) }))),
  'app:restoreVaultGitRepoArchiveExtract': invoke<GitRepoRestoreResult>()(v.string, v.string, v.optional(v.shape<{ password?: string }>()({ password: v.optional(v.string) }))),
  'app:restoreVaultGitRepoArchiveExtractFresh': invoke<GitRepoRestoreResult>()(v.string, v.string, v.optional(v.shape<{ password?: string }>()({ password: v.optional(v.string) }))),
  'app:deleteVaultGitRepoItem': invoke<{ ok: true }>()(v.string, v.string),
  'app:openVaultGitRepoArchive': invoke<{ ok: true }>()(v.string, v.string),
  'app:globalShortcutStatus': invoke<GlobalShortcutStatus[]>()(),
  'app:securityPosture': invoke<SecurityPostureResult>()(),
  'app:openFileVaultSettings': invoke<{ ok: true } | { ok: false; reason: 'unsupported-platform' }>()(),
  'app:pickBackupFolder': invoke<BackupFolderPickResult>()(),
  'app:getBackupFolderInfo': invoke<BackupFolderInfo>()(),
  'app:clearCustomBackupFolder': invoke<BackupFolderInfo>()(),
  'app:cancelBackupOperation': invoke<{ ok: true }>()(),
  'app:exportDiagnosticBundle': invoke<{ ok: true; path: string } | { ok: false; reason: 'cancelled' }>()(v.string, v.optional(v.shape<WindowComponentStates>()({ ollama: v.optional(runningStateShape), sync: v.optional(runningStateShape) }))),
  'app:command-listener-ready': message<void>()(),
  'app:appendPowerLog': invoke<{ ok: true }>()(v.object<Record<string, unknown>>()),
  // Desktop renderer diagnostics. One main.log; the handler logs through electron/logger.ts (OB11).
  'app:appendMainLog': invoke<{ ok: true }>()(v.shape<{ category: string; event: string; details?: Record<string, unknown> }>()({
    category: v.string,
    event: v.string,
    details: v.optional(v.record(v.unknown)),
  })),
  'app:reopen': invoke<{ ok: true }>()(),
  'app:newWindow': invoke<{ ok: true }>()(),
  'app:isAlwaysOnTop': invoke<boolean>()(),
  'app:quitStarted': invoke<boolean>()(),
  'app:setAlwaysOnTop': invoke<{ ok: true; pinned: boolean }>()(v.boolean),
  'app:isWindowFullScreen': invoke<boolean>()(),
  'app:restartOllama': invoke<{ ok: true } | { ok: false; reason: 'unsupported-platform' }>()(),
  'app:getDeviceInfo': invoke<{ kind: 'mac'; name: string; displayName: string }>()(),
  'app:listSyncConflicts': invoke<{ conflicts: SyncConflictEntry[]; heldDeletions: HeldSyncDeletion[]; unrelatedHistories: UnrelatedSyncHistory[] }>()(v.shape<{ root: string }>()({ root: v.string })),
  'app:resolveHeldSyncDeletion': invoke<{ removed: string[] }>()(v.shape<{ root: string; id: string; decision: HeldSyncDeletionDecision }>()({
    root: v.string,
    id: v.string,
    decision: v.literals<{ root: string; id: string; decision: HeldSyncDeletionDecision }['decision']>()({ apply: true, keep: true }),
  })),
  'app:resolveUnrelatedSyncHistory': invoke<void>()(v.shape<{ root: string; id: string; decision: UnrelatedSyncHistoryDecision }>()({
    root: v.string,
    id: v.string,
    decision: v.literals<{ root: string; id: string; decision: UnrelatedSyncHistoryDecision }['decision']>()({ keepLocal: true, keepIncoming: true, askAgain: true }),
  })),
  'app:resolveSyncConflict': invoke<{ ok: true }>()(v.shape<{ root: string; id: string; decision: SyncConflictDecision }>()({
    root: v.string,
    id: v.string,
    decision: v.literals<{ root: string; id: string; decision: SyncConflictDecision }['decision']>()({ keepLocal: true, keepRemote: true, merge: true, applyManualMerge: true }),
  })),
  'app:resolveSyncConflictGroup': invoke<{ ok: true }>()(v.shape<{ root: string; resolutions: Array<{ id: string; decision: SyncConflictDecision; value?: string }> }>()({
    root: v.string,
    resolutions: v.arrayOf(v.shape<{ root: string; resolutions: Array<{ id: string; decision: SyncConflictDecision; value?: string }> }['resolutions'][number]>()({
      id: v.string,
      decision: v.literals<{ root: string; resolutions: Array<{ id: string; decision: SyncConflictDecision; value?: string }> }['resolutions'][number]['decision']>()({ keepLocal: true, keepRemote: true, merge: true, applyManualMerge: true }),
      value: v.optional(v.string),
    })),
  })),
  'app:promoteSyncConflictCopy': invoke<{ ok: true }>()(v.shape<{ root: string; id: string }>()({ root: v.string, id: v.string })),
  'app:discardSyncConflictCopy': invoke<{ ok: true }>()(v.shape<{ root: string; id: string }>()({ root: v.string, id: v.string })),
} as const
