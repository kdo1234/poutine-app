import { createChangeSignal, createExternalStore } from '../domain/externalStore'
import { windowIsQuitting } from './windowQuitState'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { alreadyClippedNotice, appNoticeReshowAfterMs, chatReplyNotSavedNotice, chatReplyNotSavedNoticeKey, isInfoNotice, cloudDeletionNoticeKey, cloudDeletionQuestionNotice, unrelatedHistoryAnswerFailedNotice, unrelatedHistoryNoticePrefix, unrelatedHistoryQuestionNotice, type UnrelatedHistoryQuestion, deadTaskLinkNotice, deadTaskLinkNoticeKey, taskCreatedNotice, permissionDeniedNotice, permissionNoticeKey, speechModelDownloadNoticeKey, vaultCommitHealthNotice, restoreRecoveredNotice, vaultFileErrorNotice, vaultFileErrorNoticeKey, vaultReadErrorNotice, withNotice, withoutNotice, tabRestoreNoticeKey, linkedCheckboxLineRemovedNotice, linkedCheckboxLineRemovedNoticeKey, runtimeErrorNoticeMessage, runtimeErrorNoticeTitle, type AppNotice, type AppNoticeAction, type AppNoticeInput, type DeadTaskLink } from '../domain/appNotices'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { vaultCommitNoticeKey, vaultReadErrorNoticePrefix } from '../domain/vaultNoticeKeys'
import type { VaultCommitHealth } from '../domain/vaultCommitHealth'
import { restoreLeftoversVaultPath, vaultRestoreLeftovers, type VaultWatchResult } from '../domain/vaultWatch'
import { permissionKindFromError, type PermissionKind } from '../domain/permissions'
import { platformApi, corePlatformApi, platformCapability, platformMethod } from '../platform/platformApi'
import { permissionPlatform } from '../platform/permissionRequests'
import { nextUserErrorRef, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { appSettingsBlockedNotice, appSettingsRecoveryNotice } from '../domain/appSettingsRecovery'
import { subscribeAppSettingsWriteFailures } from '../services/appSettingsPatch'
import { logRuntimeError } from '../services/logger'
import { appErrorText } from '../domain/appNotices'
import type { AppErrorEntry, AppErrorOptions } from '../services/vaultFileErrorMessage'
import { errorMessage } from '../domain/errors'
import { allowAppleSpeechModelDownload } from '../services/engines/speechEngines'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { nowMs } from '../domain/dateKeys'

/**
 * The window's notices (the minimal notify owner, B2/X6; item 22 extends it): one global list
 * the error tray shows (AppOverlays). Producers publish a keyed notice and resolve its key
 * when the problem is gone; nothing else writes the list. Dismissing a notice hides it while
 * its problem stays the same, for `appNoticeReshowAfterMs`: a version published meanwhile with
 * the same title and message (a retry's countdown moving on) is kept hidden, and the latest one
 * shows again then, unless the problem was resolved. A version whose title or message changed
 * (retrying became failed, a new reason) is a changed problem and shows at once.
 */
let notices: readonly AppNotice[] = []
const changes = createChangeSignal()
/** Dismissed notices by key: the latest version published since, and the timer that shows it again. */
const dismissed = new Map<string, { notice: AppNotice; timer: ReturnType<typeof setTimeout> }>()

function emit() {
  changes.notify()
}

/**
 * Publishes a notice. It keeps the ref of the notice it replaces when nothing the user reads
 * changed; otherwise it gets a new ref, logged with the notice's class (OB3), unless the producer
 * passed one it already logged with its own event. A notice the user dismissed stays hidden while
 * its problem is unchanged (its latest version shows again when the reshow timer ends); a changed
 * one ends the dismissal and shows now.
 */
/** The one confirmation of a new task: Created · Open · Undo. Every creator (the New button, Quick Entry, /task, iOS capture) publishes it here. */
export function publishTaskCreatedNotice(task: { id: string; name: string }, options: { notShownHere?: boolean; captureId?: string } = {}) {
  return publishAppNotice(taskCreatedNotice(task, options))
}

export function publishAppNotice(input: AppNoticeInput): AppNotice {
  const hidden = dismissed.get(input.key)
  const existing = notices.find((notice) => notice.key === input.key) ?? hidden?.notice
  const unchanged = existing && existing.title === input.title && existing.message === input.message
  // An informational notice is no error: no ref, no user_error.
  const info = isInfoNotice(input)
  const ref = info ? '' : input.ref ?? (unchanged ? existing.ref : nextUserErrorRef())
  if (!info && !input.ref && !unchanged) recordRuntimeDiagnostic({ category: 'notice', event: 'user_error', details: { ref, kind: input.noticeClass } })
  const notice: AppNotice = { ...input, ref }
  if (hidden && unchanged) {
    hidden.notice = notice
    return notice
  }
  if (hidden) {
    clearTimeout(hidden.timer)
    dismissed.delete(input.key)
  }
  notices = withNotice(notices, notice)
  emit()
  return notice
}

/**
 * A UI promise the user was waiting on failed (SE1, D-SE5). The tray shows the generic
 * line; the cause is logged and available from Copy details, never as the message.
 */
export function reportUiPromiseFailure(error: unknown): AppNotice {
  logRuntimeError('ui.promise_failed', error)
  return publishAppNotice({
    key: 'ui-promise-failure',
    noticeClass: 'operation',
    title: runtimeErrorNoticeTitle,
    message: runtimeErrorNoticeMessage,
    details: plainErrorCause(error),
    oneOff: true,
  })
}

/** A best-effort UI promise failed. Logged, not shown: the user was not waiting on it. */
export function logUiPromiseFailure(error: unknown): void {
  logRuntimeError('ui.promise_best_effort', error)
}

function hide(key: string) {
  const next = withoutNotice(notices, key)
  if (next === notices) return
  notices = next
  emit()
}

/** The problem is gone: the notice goes, and a dismissed one never shows again. */
export function resolveAppNotice(key: string) {
  const hidden = dismissed.get(key)
  if (hidden) clearTimeout(hidden.timer)
  dismissed.delete(key)
  chatReplySaveRetries.delete(key)
  hide(key)
}

/**
 * The user closed the notice: hidden for `appNoticeReshowAfterMs` (or until its problem changes),
 * then shown again if its problem is still there. A one-off notice (nothing standing) just goes.
 */
export function dismissAppNotice(key: string) {
  const notice = notices.find((existing) => existing.key === key)
  if (!notice || dismissed.has(key)) return
  if (notice.onDismiss) {
    resolveAppNotice(key)
    void platformMethod('dismissCloudDeletionQuestion')?.(notice.onDismiss.questionId).catch((error: unknown) => reportUiPromiseFailure(error))
    return
  }
  if (notice.oneOff) {
    resolveAppNotice(key)
    return
  }
  const timer = setTimeout(() => {
    const latest = dismissed.get(key)?.notice
    dismissed.delete(key)
    if (latest) publishAppNotice(latest)
  }, appNoticeReshowAfterMs)
  dismissed.set(key, { notice, timer })
  hide(key)
}

function subscribe(listener: () => void) {
  return changes.subscribe(listener)
}

export function useAppNotices(): readonly AppNotice[] {
  return useSyncExternalStore(subscribe, () => notices)
}

/** The action registry's runner: what a notice's button does. */
let unrelatedHistoryAnswered: (() => void) | null = null

/** Called when an answer returned. syncConflictCount re-reads through this: it imports this store, so the store cannot import it. */
export function onUnrelatedHistoryAnswered(listener: () => void) {
  unrelatedHistoryAnswered = listener
}

/** A kept question comes back as Ask Again at once: the re-read waits on no conflict event or sync's end. */
async function answerUnrelatedHistory(action: Extract<AppNoticeAction, { kind: 'answer-unrelated-history' }>) {
  try {
    await platformCapability('sync')?.resolveUnrelatedSyncHistory({ root: action.root, id: action.peer, decision: action.decision })
    unrelatedHistoryAnswered?.()
  } catch (error: unknown) {
    publishAppNotice(unrelatedHistoryAnswerFailedNotice(action.root, errorMessage(error)))
  }
}

export function runAppNoticeAction(action: AppNoticeAction) {
  if (action.kind === 'retry-vault-commits') {
    const pending = corePlatformApi()?.retryVaultCommits(action.root)
    if (pending !== undefined) void (async () => {
      let health: Awaited<typeof pending>
      try {
        health = await pending
      } catch (error) {
        reportUiPromiseFailure(error)
        return
      }
      showVaultCommitHealth(action.root, health)
    })()
  }
  if (action.kind === 'reveal-vault-file') void platformMethod('revealVaultFile')?.(action.root, action.path).catch((error: unknown) => { reportUiPromiseFailure(error) })
  if (action.kind === 'open-permission-settings') void corePlatformApi()?.openPermissionSettings(action.permission).catch((error: unknown) => { reportUiPromiseFailure(error) })
  if (action.kind === 'allow-speech-model-download') {
    void (async () => {
      try {
        await allowAppleSpeechModelDownload()
        resolveAppNotice(speechModelDownloadNoticeKey)
      } catch (error: unknown) {
        reportUiPromiseFailure(error)
      }
    })()
  }
  if (action.kind === 'make-plain-checkbox') {
    void import('./noteCheckboxProjection').then(({ makePlainNoteCheckbox }) => makePlainNoteCheckbox(action)).then((done) => {
      if (done) resolveAppNotice(deadTaskLinkNoticeKey(action))
    }, (error: unknown) => reportUiPromiseFailure(error))
  }
  if (action.kind === 'answer-cloud-deletion') {
    resolveAppNotice(cloudDeletionNoticeKey(action.root))
    void platformMethod('answerCloudDeletionQuestion')?.(action.questionId, action.save).catch((error: unknown) => reportUiPromiseFailure(error))
  }
  if (action.kind === 'answer-unrelated-history') {
    resolveAppNotice(`${unrelatedHistoryNoticePrefix(action.root)}${action.peer}`)
    void answerUnrelatedHistory(action)
  }
  if (action.kind === 'open-object') workspaceOwners?.openObject(action.objectId)
  if (action.kind === 'undo-tab-restore') {
    workspaceOwners?.closePanels(action.panelIds)
    resolveAppNotice(tabRestoreNoticeKey)
  }
  if (action.kind === 'undo-task-create') {
    if (action.captureId) {
      const id = action.captureId
      void import('../platform/nativeQuickCapture').then(({ PoutineCapture }) => PoutineCapture.discardCapture({ id })).catch((error: unknown) => reportUiPromiseFailure(error))
    }
    workspaceOwners?.undoTaskCreate?.([action.taskId])
    resolveAppNotice(`task-created:${action.taskId}`)
  }
  if (action.kind === 'delete-linked-tasks') {
    // One set: a parent isn't blocked by its own subtasks.
    workspaceOwners?.undoTaskCreate?.(action.taskIds)
    resolveAppNotice(linkedCheckboxLineRemovedNoticeKey)
    linkedLineUndos.delete(linkedCheckboxLineRemovedNoticeKey)
  }
  if (action.kind === 'undo-linked-line') {
    linkedLineUndos.get(linkedCheckboxLineRemovedNoticeKey)?.()
    resolveAppNotice(linkedCheckboxLineRemovedNoticeKey)
    linkedLineUndos.delete(linkedCheckboxLineRemovedNoticeKey)
  }
  if (action.kind === 'retry-chat-reply-save') chatReplySaveRetries.get(chatReplyNotSavedNoticeKey(action.messageId))?.()
  if (action.kind === 'undo-object-delete') workspaceOwners?.undoObjectDelete?.()
  // The problem stays until it is fixed: the notice stays too (its producer resolves it).
  if (action.kind === 'show-raw-file') void workspaceOwners?.openRawFile(action.title, action.path)
}

/** The workspace owners a notice action reaches: tab close (save, then remove) and the editable raw file panel. */
export type AppNoticeWorkspaceOwners = {
  closePanels: (ids: readonly string[]) => void
  openRawFile: (title: string, path: string) => void | Promise<void>
  /** Opens an object (a routine's report) by id, as an object link does. */
  openObject: (objectId: string) => void
  /** Deletes the tasks a Created notice just saved, as one set through the delete check. Optional: older callers only open and close. */
  undoTaskCreate?: (taskIds: readonly string[]) => void
  /** Restores the most recent deleted object (FR13). */
  undoObjectDelete?: () => void
}

/** The shell's workspace owners while it is mounted. */
let workspaceOwners: AppNoticeWorkspaceOwners | null = null

/** Registers the shell's workspace owners for notice actions (the Undo of a tab restore, Show Raw File, Open Report). */
export function useAppNoticeWorkspaceOwners(
  closePanels: AppNoticeWorkspaceOwners['closePanels'],
  openRawFile: AppNoticeWorkspaceOwners['openRawFile'],
  openObject: AppNoticeWorkspaceOwners['openObject'],
  undoTaskCreate?: AppNoticeWorkspaceOwners['undoTaskCreate'],
  undoObjectDelete?: AppNoticeWorkspaceOwners['undoObjectDelete'],
) {
  useEffect(() => {
    const owners = { closePanels, openRawFile, openObject, undoTaskCreate, undoObjectDelete }
    workspaceOwners = owners
    return () => { if (workspaceOwners === owners) workspaceOwners = null }
  }, [closePanels, openRawFile, openObject, undoTaskCreate, undoObjectDelete])
}

/** `kind` is denied (Z13): its notice says where to turn it on, with Open Settings. */
export function publishPermissionDenied(kind: PermissionKind) {
  publishAppNotice(permissionDeniedNotice(kind, permissionPlatform()))
}

/** Each of `kinds` was granted: its denied notice goes. */
export function resolvePermissionDenied(...kinds: PermissionKind[]) {
  for (const kind of kinds) resolveAppNotice(permissionNoticeKey(kind))
}

/** Shows `error` as its permission's notice when it is a denial (`permission-<kind>`); false for any other error. */
export function reportPermissionDenial(error: unknown) {
  const kind = permissionKindFromError(error)
  if (kind) publishPermissionDenied(kind)
  return kind !== null
}

/** A ticked checkbox links a deleted task (TIN5): the notice that says so, with Make plain checkbox. */
export function publishDeadTaskLinkNotice(link: DeadTaskLink) {
  publishAppNotice(deadTaskLinkNotice(link))
}

/** Undo closures for a removed linked checklist line, keyed with the notice (the editor owns the history). */
const linkedLineUndos = new Map<string, () => void>()

/** The line is gone and the task stays. `undo` puts the line back through the editor's one history. */
export function publishLinkedCheckboxLineRemoved(taskIds: readonly string[], undo: () => void) {
  if (taskIds.length === 0) return
  linkedLineUndos.set(linkedCheckboxLineRemovedNoticeKey, undo)
  publishAppNotice(linkedCheckboxLineRemovedNotice(taskIds))
}

/**
 * The on-device model could read only the start of the newest message (AI1): a one-off notice,
 * so the user knows the reply answers a shortened question.
 */
export function publishPromptShortenedNotice(chatId: string | undefined) {
  publishAppNotice({
    key: `prompt-shortened:${chatId ?? 'chat'}`,
    noticeClass: 'operation',
    title: 'Message shortened',
    message: 'Your message was longer than the on-device model can read, so it read only the first part. Send a shorter message or choose a larger model.',
    oneOff: true,
  })
}

/** Retry closures for failed assistant-reply saves, keyed by notice key; resolving or dismissing the notice drops its entry (the history append owns the save). */
const chatReplySaveRetries = new Map<string, () => void>()

/** A reply was not saved: say so, with Retry running the same append again (UI-4). */
export function publishChatReplyNotSavedNotice(messageId: string, retry: () => void) {
  chatReplySaveRetries.set(chatReplyNotSavedNoticeKey(messageId), retry)
  publishAppNotice(chatReplyNotSavedNotice(messageId))
}

/** The reply was saved after all: its notice and retry go. */
export function resolveChatReplyNotSavedNotice(messageId: string) {
  resolveAppNotice(chatReplyNotSavedNoticeKey(messageId))
}

/** The app-error notice each superseding operation last showed, by path and operation. */
const latestAppErrorByOperation = new Map<string, string>()

function appErrorOperationSlot(path: string, operation: string) {
  return `${path}\u0000${operation}`
}

/** The operation succeeded at `path`: the error notice it last showed there, a closed one included, goes. */
export function resolveAppErrorOperation(path: string, operation: string) {
  const slot = appErrorOperationSlot(path, operation)
  const earlier = latestAppErrorByOperation.get(slot)
  if (earlier === undefined) return
  latestAppErrorByOperation.delete(slot)
  resolveAppNotice(earlier)
}

/**
 * An app error (X6): its own notice, keyed by its path and text. It stays until the user closes
 * it or the problem at its path is gone (resolveAppErrors). An independent failure stacks with
 * the others; one that `supersedes` an operation first resolves the notice that operation last
 * showed at the path, a closed one included (the same text keeps its notice and its dismissal).
 */
export function showAppError(entry: AppErrorEntry, options?: AppErrorOptions) {
  const notice = vaultFileErrorNotice(appErrorNoticeFields(entry))
  if (options?.supersedes) {
    const slot = appErrorOperationSlot(entry.subject.path, options.supersedes)
    const earlier = latestAppErrorByOperation.get(slot)
    if (earlier && earlier !== notice.key) resolveAppNotice(earlier)
    latestAppErrorByOperation.set(slot, notice.key)
  }
  publishAppNotice(notice)
}

/** The problem at `path` is gone: each app-error notice for it resolves, a closed one included. */
export function resolveAppErrors(path: string) {
  const prefix = vaultFileErrorNoticeKey(path, '')
  for (const notice of notices) if (notice.key.startsWith(prefix)) resolveAppNotice(notice.key)
  for (const key of [...dismissed.keys()]) if (key.startsWith(prefix)) resolveAppNotice(key)
}

/** The path and sentence an app error shows: the sentence is the code's own words (appErrorText), made here and nowhere else. */
function appErrorNoticeFields(entry: AppErrorEntry) {
  return { path: entry.subject.path, message: appErrorText(entry) }
}

const vaultConfigFileErrorStore = createExternalStore<readonly AppErrorEntry[]>([])

/**
 * The config files' load problems (FR60), as the last vault read found them: each shows as a notice,
 * and one that left the list resolves, a closed one included, so it cannot show again. Settings reads
 * the list with useVaultConfigFileErrors; no context holds a copy.
 */
export function setVaultConfigFileErrors(errors: readonly AppErrorEntry[]) {
  const same = (a: AppErrorEntry, b: AppErrorEntry) => a.subject.path === b.subject.path && appErrorText(a) === appErrorText(b)
  for (const shown of vaultConfigFileErrorStore.get()) {
    if (!errors.some((error) => same(error, shown))) resolveAppNotice(vaultFileErrorNotice(appErrorNoticeFields(shown)).key)
  }
  for (const error of errors) showAppError(error)
  vaultConfigFileErrorStore.set(errors)
}

/** The config files' load problems with their words, for Settings to show beside the file it disables. */
export function useVaultConfigFileErrors(): readonly { path: string; message: string }[] {
  const entries = useSyncExternalStore(vaultConfigFileErrorStore.subscribe, vaultConfigFileErrorStore.get)
  return useMemo(() => entries.map(appErrorNoticeFields), [entries])
}

/**
 * What a read of the vault at `root` found (SE4, D-SE3): each file in `errors` (vault-relative
 * paths) gets its keyed notice, and each file the read covered without an error resolves its
 * own. `readPaths` null: the read covered every file (a boot or rebuild), so every other
 * read-error notice of the vault resolves.
 */
export function showVaultReadErrors(root: string, readPaths: readonly string[] | null, errors: readonly { path: string; message: string }[]) {
  const failed = new Map(errors.map((error) => [error.path, error.message]))
  const prefix = vaultReadErrorNoticePrefix(root)
  const covered = readPaths ?? notices.filter((notice) => notice.key.startsWith(prefix)).map((notice) => notice.key.slice(prefix.length))
  for (const path of covered) if (!failed.has(path)) resolveAppNotice(`${prefix}${path}`)
  const api = platformApi()
  const options = { canRevealFile: Boolean(api?.revealVaultFile) }
  for (const [path, message] of failed) {
    publishAppNotice(vaultReadErrorNotice(root, path, plainErrorCause(message), options))
  }
}

/** Opening `root` settled an interrupted restore that left files aside: its notice, with Show Leftovers where files can be revealed. */
export function showRestoreRecoveredNotice(root: string, watch: VaultWatchResult | null | undefined) {
  const leftovers = vaultRestoreLeftovers(watch)
  if (!leftovers) return
  const revealPath = platformMethod('revealVaultFile') ? restoreLeftoversVaultPath(root, leftovers.folder) : null
  publishAppNotice(restoreRecoveredNotice(root, leftovers, revealPath ?? undefined))
}

/** A vault's commit health as its notice (SD3): shown while history isn't saved, resolved once it is. */
export function showVaultCommitHealth(root: string, health: VaultCommitHealth) {
  const notice = vaultCommitHealthNotice(root, health)
  if (notice) publishAppNotice(notice)
  else resolveAppNotice(vaultCommitNoticeKey(root))
}

/** The vaults whose commit health a window shows: its primary vault (once open) and every mounted one, each once. */
/**
 * Main answers a vault's commit health only to a window that mounted it (`vault:watch`), and a
 * `booting` entry has not awaited that yet: only the ready ones join, so the call waits for the mount.
 */
export function commitHealthVaultPaths(primary: string | null, mounted: readonly { path: string; status: 'booting' | 'ready' }[]): string[] {
  return [...new Set([...(primary ? [primary] : []), ...mounted.filter((vault) => vault.status === 'ready').map((vault) => vault.path)])]
}

function commitHealthRoot(vaultPath: string) {
  return trimTrailingSlashes(vaultPath) || vaultPath
}

/**
 * Follows the commit health of `vaultPaths` (the primary vault and every mounted one), starting
 * with each one's current health when it joins. A vault that leaves the window (unmounted, or
 * the window switched vaults) takes its notice with it.
 */
export function useVaultCommitHealthNotices(vaultPaths: readonly string[]) {
  const key = vaultPaths.map(commitHealthRoot).join('\u0000')
  const shownRef = useRef<readonly string[]>([])
  useEffect(() => {
    const api = platformApi()
    let cancelled = false
    const roots = key ? key.split('\u0000') : []
    for (const root of shownRef.current) if (!roots.includes(root)) resolveAppNotice(vaultCommitNoticeKey(root))
    shownRef.current = roots
    for (const root of roots) {
      // A quitting window is unmounting its vaults: it asks main for no more health (windowQuitState.ts).
      const pending = windowIsQuitting() ? undefined : api?.vaultCommitHealth?.(root)
      if (pending !== undefined) void (async () => {
        try {
          const health = await pending
          if (!cancelled) showVaultCommitHealth(root, health)
        } catch (error) {
          logRuntimeError('vault.commit_health_failed', error)
        }
      })()
    }
    return () => { cancelled = true }
  }, [key])
  useEffect(() => () => {
    for (const root of shownRef.current) resolveAppNotice(vaultCommitNoticeKey(root))
  }, [])
}

/**
 * SY6: a vault's questions about another device's unrelated (restored) history, each as its
 * notice; answered ones resolve. The platform lists a declined one only while it can be asked
 * again (a kept forked one, FORK-CHOICE-2, while its conflict holds the kept changes).
 */
export function showUnrelatedHistoryQuestions(root: string, questions: readonly UnrelatedHistoryQuestion[]) {
  const prefix = unrelatedHistoryNoticePrefix(root)
  const open = new Set(questions.map((question) => `${prefix}${question.id}`))
  for (const notice of notices) if (notice.key.startsWith(prefix) && !open.has(notice.key)) resolveAppNotice(notice.key)
  for (const question of questions) publishAppNotice(unrelatedHistoryQuestionNotice(root, question))
}

/** SD2 on iOS: every cloud-deletion question this window is asked, as its notice, from the ones already waiting on. */
export function useCloudDeletionQuestionNotices() {
  useEffect(() => platformMethod('onCloudDeletionQuestion')?.((question) => publishAppNotice(cloudDeletionQuestionNotice(question))), [])
}

/** A clip from the browser extension that found the page's note already in this window's vault: its "Already clipped" notice. */
export function useReclipNotices() {
  useEffect(() => platformMethod('onBrowserReclipped')?.((event) => publishAppNotice(alreadyClippedNotice(event.noteId))), [])
}

/** The NoticeCard buttons of a notice: its action and its second answer, each run by `runAppNoticeAction`. */
export function appNoticeButtons(notice: AppNotice) {
  const button = (action: AppNoticeAction | undefined) => (action ? { label: action.label, onClick: () => runAppNoticeAction(action) } : undefined)
  return { action: button(notice.action), secondaryAction: button(notice.secondaryAction) }
}

/** The time, a second at a time while `active` (a shown notice counts down), for `appNoticeMessage`. */
export function useAppNoticeClock(active: boolean) {
  const [now, setNow] = useState(() => nowMs())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(nowMs()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/**
 * The settings files' recovery as one notice (ST3): read once when the window starts, then
 * every refused settings write. Settings shows the same notice as its banner.
 */
export function useAppSettingsRecoveryNotices() {
  useEffect(() => {
    let cancelled = false
    const pending = corePlatformApi()?.appSettingsRecovery()
    if (pending !== undefined) void (async () => {
      let recovery: Awaited<typeof pending>
      try {
        recovery = await pending
      } catch (error) {
        logRuntimeError('app_settings.recovery_read_failed', error)
        return
      }
      const notice = cancelled ? null : appSettingsRecoveryNotice(recovery)
      if (notice) publishAppNotice(notice)
    })()
    const unsubscribe = subscribeAppSettingsWriteFailures((error) => publishAppNotice(appSettingsBlockedNotice(errorMessage(error))))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])
}

/**
 * The notify owner's one polite status region (A11-5): a short line a screen reader announces
 * without moving focus ("Reply ready. …"). The same text twice is announced twice.
 */
let announcement = { text: '', serial: 0 }
const announcementListeners = new Set<() => void>()

export function announceAppStatus(text: string) {
  announcement = { text, serial: announcement.serial + 1 }
  for (const listener of announcementListeners) listener()
}

function subscribeAnnouncement(listener: () => void) {
  announcementListeners.add(listener)
  return () => { announcementListeners.delete(listener) }
}

export function useAppStatusAnnouncement(): { text: string; serial: number } {
  return useSyncExternalStore(subscribeAnnouncement, () => announcement)
}

/** Test seam: forget every notice and announcement. */
export function resetAppNoticesForTest() {
  for (const hidden of dismissed.values()) clearTimeout(hidden.timer)
  dismissed.clear()
  latestAppErrorByOperation.clear()
  notices = []
  vaultConfigFileErrorStore.set([])
  chatReplySaveRetries.clear()
  announcement = { text: '', serial: 0 }
  emit()
}
