import type { NoticeCode, NoticeEvent } from '../platform/noticeChannel'
import { errorRefLabel } from './errorRef'
import { permissionDeniedMessage, permissionName, type PermissionKind, type PermissionPlatform } from './permissions'
import { countLabelWithZero } from './listCounts'
import type { VaultCommitHealth } from './vaultCommitHealth'
import { cardReviewLogUnreadableMessage } from './cardReviewLog'
import { joinVaultPath, pathBaseName } from './vaultPathIdentity'
import { userFacingError } from './errorText/errorCore'
import { readSetting } from './settings/readSetting'
import { restoreRecoveredNoticeKey, vaultCommitNoticeKey, vaultReadErrorNoticeKey } from './vaultNoticeKeys'
import { restoreLeftoversVaultPath } from './vaultWatch'
import { plainErrorCause } from './errorText/errorCore'

/**
 * The app's notices (X6 model, the minimal notify owner of B2; item 22 extends it): one shape
 * for every problem the error tray shows. A notice has a class, a title apart from any path,
 * an action from the registry below, and a `key` that auto-resolves it: publishing a notice
 * replaces the one with its key, and resolving the key removes it once the problem is gone.
 * An `info` notice tells of something that happened ("Tabs restored"): it is no error, so it has no
 * ref (an empty one), logs no `user_error` and shows as a status, not an alert.
 */
type AppNoticeClass = 'vault-file' | 'operation' | 'permission' | 'connectivity' | 'info'

/** The action registry: what a notice's one button does. */
export type AppNoticeAction =
  | { kind: 'retry-vault-commits'; root: string; label: string }
  | { kind: 'reveal-vault-file'; root: string; path: string; label: string }
  | ({ kind: 'make-plain-checkbox'; label: string } & DeadTaskLink)
  | { kind: 'open-permission-settings'; permission: PermissionKind; label: string }
  /** The user allows the system to download Apple's speech model. Nothing downloads before this tap. */
  | { kind: 'allow-speech-model-download'; label: string }
  /** Opens the object (a routine's report) in the workspace. */
  | { kind: 'open-object'; objectId: string; label: string }
  | { kind: 'undo-tab-restore'; panelIds: readonly string[]; label: string }
  /** Deletes the task just created, without a confirm. */
  /** `captureId`: an iOS capture whose native outbox entry is discarded too, so a write not yet done never happens. */
  | { kind: 'undo-task-create'; taskId: string; label: string; captureId?: string }
  /** Deletes the tasks a removed checklist line left behind (TIN9). */
  | { kind: 'delete-linked-tasks'; taskIds: readonly string[]; label: string }
  /** Undoes the editor change that removed a linked checklist line (TIN9). */
  | { kind: 'undo-linked-line'; label: string }
  /** Saves an assistant reply again, the same history append that failed (UI-4). */
  | { kind: 'retry-chat-reply-save'; messageId: string; label: string }
  /** Restores the most recent deleted object (FR13). */
  | { kind: 'undo-object-delete'; label: string }
  | { kind: 'answer-cloud-deletion'; root: string; questionId: string; save: boolean; label: string }
  /** Opens the file (absolute path) in an editable raw panel titled `title` (LR7: fix the field it names). */
  | { kind: 'show-raw-file'; path: string; title: string; label: string }
  | { kind: 'answer-unrelated-history'; root: string; peer: string; decision: UnrelatedHistoryDecision; label: string }

/** A wait a notice counts down: until `at` it reads `template` with `{seconds}` filled in, then `elapsed`. */
type AppNoticeCountdown = { at: number; template: string; elapsed: string }

export type AppNotice = {
  key: string
  noticeClass: AppNoticeClass
  title: string
  message: string
  countdown?: AppNoticeCountdown
  action?: AppNoticeAction
  /** A second answer, for a notice that asks a question (SD2's Keep in History / Save as Deleted). */
  secondaryAction?: AppNoticeAction
  /** The reference id shown as "Ref …" and logged with the event (OB3): every error a user sees has one; an `info` notice has none (''). */
  ref: string
  /** What Copy details copies after the title and ref; the message when absent. Never shown (D-SE2). */
  details?: string
  /** It tells of something that happened once, not a standing problem: dismissing it resolves it. */
  oneOff?: true
  /** Main already posted the OS notification for this outcome: the tray shows it but does not count it as another error. */
  osPosted?: true
  /**
   * What closing the notice tells its owner (a question is not answered by closing it): the notice goes
   * at once and is not shown again by the store; the owner asks again when it is time.
   */
  onDismiss?: AppNoticeDismissal
}

/** SD2: closing the cloud-deletion notice answers nil (no answer yet), so the native side asks again on the next commit or in another window. */
type AppNoticeDismissal = { kind: 'dismiss-cloud-deletion'; questionId: string }

/** A dismissed notice whose problem is still there shows again after this long. */
export const appNoticeReshowAfterMs = 5 * 60_000

/**
 * A notice that tells of something done once ("Deleted", "Tabs restored", "Created") goes away by
 * itself after the timeout the user picked in Settings, as Gmail's Undo Send does; errors and
 * standing problems stay until resolved or dismissed.
 */
export function appNoticeTimesOut(notice: Pick<AppNotice, 'noticeClass' | 'oneOff'>) {
  return isInfoNotice(notice) && notice.oneOff === true
}

/** Gmail's Undo Send choices: 5 seconds by default, up to 30. */
export const noticeTimeoutSecondsOptions = [5, 10, 20, 30] as const
export type NoticeTimeoutSeconds = (typeof noticeTimeoutSecondsOptions)[number]

/** The timeout the settings hold, or the default when it is missing or not one of the choices. */
export function noticeTimeoutSecondsFrom(settings: unknown): NoticeTimeoutSeconds {
  return readSetting(settings, 'noticeTimeoutSeconds')
}

/** The notice's text at `now`: its message, then its countdown as it reads then. */
export function appNoticeMessage(notice: AppNoticeInput, now: number) {
  const countdown = notice.countdown
  if (!countdown) return notice.message
  const seconds = Math.ceil((countdown.at - now) / 1000)
  return `${notice.message} ${seconds > 0 ? countdown.template.replace('{seconds}', String(seconds)) : countdown.elapsed}`
}

/** A notice as a producer publishes it: the notify owner gives an error a ref unless it carries one already logged. */
export type AppNoticeInput = Omit<AppNotice, 'ref'> & { ref?: string }

/** What an escaped runtime error and a panel render failure both show (SE1, D-SE2, D#7). */
/** D2/V9: the chrome's one offline indicator (OfflineIndicator) and its tooltip; no panel words it again. */
export const offlineIndicatorLabel = 'Offline'
export const offlineIndicatorDetail = "You're offline. Your vault and local models still work; online services wait until the network is back."

export const runtimeErrorNoticeTitle = 'Something went wrong'
export const runtimeErrorNoticeMessage = 'Something went wrong. Poutine saved the details in its diagnostics log.'

/**
 * The in-panel fallback when a panel's render throws (D#7). Same copy as the tray runtime-error
 * notice. The raw message is only in Copy details.
 */
export function panelRenderErrorNotice(message: string, ref: string): AppNoticeInput {
  return {
    key: `panel-render:${ref}`,
    noticeClass: 'operation',
    title: runtimeErrorNoticeTitle,
    message: runtimeErrorNoticeMessage,
    details: `workspace_render_error: ${message}`,
    ref,
  }
}

/** An informational notice (no error): no ref, no `user_error`, shown as a status. */
export function isInfoNotice(notice: Pick<AppNotice, 'noticeClass'>) {
  return notice.noticeClass === 'info'
}

/** What the tray's "Close all errors" counts: the errors, not the informational notices (`vaultErrorCount` are the vault read errors). */
export function trayErrorCount(notices: readonly Pick<AppNotice, 'noticeClass' | 'osPosted'>[], vaultErrorCount: number) {
  return vaultErrorCount + notices.filter((notice) => !isInfoNotice(notice) && !notice.osPosted).length
}

/** Publishes `notice` into `notices`: it replaces the notice with its key, else joins the end. */
export function withNotice(notices: readonly AppNotice[], notice: AppNotice): AppNotice[] {
  const index = notices.findIndex((existing) => existing.key === notice.key)
  if (index < 0) return [...notices, notice]
  return notices.map((existing, at) => (at === index ? notice : existing))
}

/** The notices without the one keyed `key` (its problem resolved). Unchanged when there is none. */
export function withoutNotice(notices: readonly AppNotice[], key: string): readonly AppNotice[] {
  return notices.some((notice) => notice.key === key) ? notices.filter((notice) => notice.key !== key) : notices
}

/** The notice for a vault's commit health (SD3), or null when its history is being saved. A retry counts down to its attempt. */
export function vaultCommitHealthNotice(root: string, health: VaultCommitHealth): AppNoticeInput | null {
  if (health.state === 'ok') return null
  const notice: AppNoticeInput = {
    key: vaultCommitNoticeKey(root),
    noticeClass: 'operation',
    title: "History isn't being saved",
    message: `History isn't being saved: ${health.reason}.${health.state === 'failed' ? ' Poutine stopped trying; your edits are saved in the files.' : ''}`,
    action: { kind: 'retry-vault-commits', root, label: 'Retry' },
  }
  if (health.state === 'failed') return notice
  return {
    ...notice,
    countdown: {
      at: health.nextAt,
      template: `Poutine tries again in {seconds} s (attempt ${health.attempt}).`,
      elapsed: `Poutine is trying again (attempt ${health.attempt}).`,
    },
  }
}

/** SD2: the question about a shared-folder vault's missing files, as iOS asks it (the desktop asks in a main-process dialog). */
export type CloudDeletionQuestion = { id: string; root: string; message: string; detail: string; keepLabel: string; saveLabel: string }

export function cloudDeletionNoticeKey(root: string) {
  return `cloud-deletion:${root}`
}

/**
 * The cloud-deletion question as a notice: Keep in History first (the safe answer), then Save as
 * Deleted. Dismissing it answers nothing (L876): the files stay held, the question ends unanswered, and the
 * next commit, or another window, asks again.
 */
export function cloudDeletionQuestionNotice(question: CloudDeletionQuestion): AppNoticeInput {
  const answer = (save: boolean, label: string): AppNoticeAction => ({ kind: 'answer-cloud-deletion', root: question.root, questionId: question.id, save, label })
  const [why] = question.detail.split('\n\n')
  return {
    key: cloudDeletionNoticeKey(question.root),
    noticeClass: 'vault-file',
    title: 'Missing files',
    message: `${question.message} ${why}`,
    details: `${question.message}\n${question.detail}`,
    action: answer(false, question.keepLabel),
    secondaryAction: answer(true, question.saveLabel),
    onDismiss: { kind: 'dismiss-cloud-deletion', questionId: question.id },
  }
}

export function routineRunNoticeKey(root: string, routineId: string) {
  return `routine-run:${root}:${routineId}`
}

/** F7/SJ9: an unattended routine run that failed; the routine's next run that finishes resolves it. */
export function routineRunFailedNotice(root: string, run: { routineId: string; routineName: string; reportId?: string }, opensReport = false): AppNoticeInput {
  return {
    ...(opensReport && run.reportId ? { action: { kind: 'open-object', objectId: run.reportId, label: 'Open Report' } as const } : {}),
    key: routineRunNoticeKey(root, run.routineId),
    noticeClass: 'operation',
    title: 'Routine failed',
    message: `The routine "${run.routineName}" failed. ${run.reportId ? 'Its report says why.' : "Its report couldn't be saved; Poutine tries the run again."}`,
    oneOff: true,
  }
}

/** SEC-1/UI-4: a tracker link was removed but its saved sign-in could not be deleted. Names the site only, never the token or account. */
export function trackerCredentialNotDeletedNotice(siteUrl: string): AppNoticeInput {
  const site = URL.canParse(siteUrl) ? new URL(siteUrl).host : siteUrl
  return {
    key: `tracker-credential-not-deleted:${site}`,
    noticeClass: 'operation',
    oneOff: true,
    title: "A saved sign-in wasn't removed",
    message: `Couldn't remove the saved sign-in for ${site}. Remove it with your system's credential tools (Keychain Access on a Mac).`,
  }
}

/** FR91: a scheduled sandbox run asked for writes nobody approved in time; its report lists them. */
/** A morning write the user approved that still did not save. `message` is already user-facing. */
export function queuedWriteFailedNotice(label: string, message: string): AppNoticeInput {
  return {
    key: `queued-write-failed:${label}`,
    noticeClass: 'operation',
    oneOff: true,
    title: "An approved write wasn't saved",
    message: label ? `${label}. ${message}` : message,
  }
}

export function routineApprovalExpiredNotice(root: string, run: { routineId: string; routineName: string }, labels: readonly string[]): AppNoticeInput {
  return {
    key: `routine-approval:${root}:${run.routineId}`,
    noticeClass: 'operation',
    title: "A routine's writes weren't approved",
    message: `The routine "${run.routineName}" asked to make ${countLabelWithZero(labels.length, 'write')} and nobody answered within 2 minutes, so they were skipped: ${labels.join(', ')}. Its report lists them.`,
    oneOff: true,
  }
}

export function cardReviewLogNoticeKey(filePath: string) {
  return `card-review-log:${filePath}`
}

/**
 * LR7: a review refused because the card's review log can't be read (the log is never written
 * over). Show Raw File opens the card's file to fix its reviewLog; the next review of the card
 * that saves resolves the notice.
 */
export function cardReviewLogUnreadableNotice(filePath: string): AppNoticeInput {
  const message = cardReviewLogUnreadableMessage
  const fileName = pathBaseName(filePath)
  return {
    key: cardReviewLogNoticeKey(filePath),
    noticeClass: 'vault-file',
    title: 'Review not saved',
    message,
    details: `${filePath}\n${message}`,
    action: { kind: 'show-raw-file', path: filePath, title: `Raw ${fileName}`, label: 'Show Raw File' },
  }
}

/**
 * SY6: why a peer's history of a vault and this device's may not merge although they share no
 * commit (Swift `UnrelatedHistoryCause`): this device's is a fresh restore, the peer's is, or the
 * peer synced this vault before and one of the two histories was made again. `forked`
 * (FORK-CHOICE) shares history: the peer's new head drops the head a conflict with it holds.
 */
export type UnrelatedHistoryCause = 'restoredHere' | 'restoredOnPeer' | 'startedOver' | 'forked'

/** One side of a forked history since the commit both share (Swift `HistorySideSummary`): `files` names the first of `fileCount`. */
export type HistorySideSummary = { commits: number; fileCount: number; files: string[] }

/**
 * SY6: a peer's history of a vault that may not merge with this device's; `deviceName` is the
 * peer's paired name. `declined`: the user kept this device's history, and may ask again.
 * `localSide` / `incomingSide`: a forked question's two sides.
 */
export type UnrelatedHistoryQuestion = {
  id: string
  deviceName: string
  cause: UnrelatedHistoryCause
  declined: boolean
  localSide?: HistorySideSummary
  incomingSide?: HistorySideSummary
}

/** SY6 (Swift `UnrelatedHistoryDecision`): keep this device's history, use the peer's, or ask again after keeping this one's. */
export type UnrelatedHistoryDecision = 'keepLocal' | 'keepIncoming' | 'askAgain'

function unrelatedHistoryReason(cause: UnrelatedHistoryCause, peer: string) {
  switch (cause) {
    case 'restoredHere': return `This vault was restored from a backup as a new history, and ${peer} still has the vault as it was before.`
    case 'restoredOnPeer': return `${peer}'s copy of this vault was restored from a backup as a new history that shares nothing with this device's.`
    case 'startedOver': return `${peer}'s copy of this vault and this device's no longer share any history: one of them was started over.`
    case 'forked': return `${peer}'s history was rolled back or rewritten past the changes this device holds for an unresolved conflict with it.`
  }
}

function historySideText(side: HistorySideSummary | undefined) {
  if (!side) return 'unknown changes'
  const commits = `${side.commits} change${side.commits === 1 ? '' : 's'}`
  const files = `${side.fileCount} file${side.fileCount === 1 ? '' : 's'}`
  const named = side.files.length ? `: ${side.files.join(', ')}${side.fileCount > side.files.length ? ', …' : ''}` : ''
  return `${commits} to ${files}${named}`
}

export function unrelatedHistoryNoticePrefix(root: string) {
  return `unrelated-history:${root}:`
}

/**
 * The question as a notice, naming the peer: sync with it stays paused until the user keeps this
 * device's history (first, the answer that changes nothing here) or uses the peer's, which
 * replaces this device's notes. Dismissing it answers nothing: the next read shows it again. A
 * declined one says sync stays paused by that choice, and offers to ask again; a kept forked one
 * (FORK-CHOICE-2) is informational, since sync goes on, and offers to ask again too.
 */
export function unrelatedHistoryQuestionNotice(root: string, question: UnrelatedHistoryQuestion): AppNoticeInput {
  const answer = (decision: UnrelatedHistoryDecision, label: string): AppNoticeAction => ({ kind: 'answer-unrelated-history', root, peer: question.id, decision, label })
  const peer = question.deviceName || question.id
  const why = unrelatedHistoryReason(question.cause, peer)
  const notice = { key: `${unrelatedHistoryNoticePrefix(root)}${question.id}`, noticeClass: 'vault-file' as const, title: 'Sync paused', details: `${why}\nDevice: ${peer} (${question.id})\nVault: ${root}` }
  if (question.cause === 'forked') {
    const sides = `Held here: ${historySideText(question.localSide)}. ${peer}'s new history: ${historySideText(question.incomingSide)}.`
    // Kept: sync goes on and the conflict waits in the inbox, so it is no error; it can be asked again while that conflict holds the changes.
    if (question.declined) {
      return {
        ...notice,
        noticeClass: 'info',
        title: 'Held changes kept',
        details: `${notice.details}\n${sides}`,
        message: `You kept the changes held here for the conflict with ${peer}; ${peer}'s new history is kept aside. Ask again to choose once more: the next sync with ${peer} asks.`,
        action: answer('askAgain', 'Ask Again'),
      }
    }
    return {
      ...notice,
      details: `${notice.details}\n${sides}`,
      message: `${why} ${sides} Keep the held changes (${peer} gets them once you resolve the conflict), or use ${peer}'s new history, which drops them from the conflict.`,
      action: answer('keepLocal', 'Keep Held Changes'),
      secondaryAction: answer('keepIncoming', `Use ${peer}'s`),
    }
  }
  if (question.declined) {
    return {
      ...notice,
      message: `${why} You kept this device's vault, so sync with ${peer} stays paused. Ask again to choose once more: the next sync with ${peer} asks.`,
      action: answer('askAgain', 'Ask Again'),
    }
  }
  const choice = `Keep this device's vault, or use ${peer}'s: that replaces the notes on this device.`
  return {
    ...notice,
    message: `${why} Sync with ${peer} is paused until you choose. ${choice}`,
    action: answer('keepLocal', "Keep This Device's"),
    secondaryAction: answer('keepIncoming', `Use ${peer}'s`),
  }
}

/** The answer could not be applied: nothing changed, and the question shows again with the next read. */
export function unrelatedHistoryAnswerFailedNotice(root: string, cause: string): AppNoticeInput {
  return { key: `unrelated-history-answer:${root}`, noticeClass: 'operation', title: 'Sync question not answered', message: cause, oneOff: true }
}

/** A linked checklist line of a note whose task was deleted (TIN5). */
/** A linked checkbox ticked in `bodyId`'s body (a note's or a report's) whose task is gone. */
export type DeadTaskLink = { vaultPath: string; bodyKind: 'note' | 'report'; bodyId: string; taskId: string }

export function deadTaskLinkNoticeKey(link: DeadTaskLink) {
  return `dead-task-link:${link.vaultPath}:${link.bodyId}:${link.taskId}`
}

/**
 * A linked checkbox was ticked, but its task was deleted (TIN5): ticking it changes nothing, so
 * the user hears it and can turn the line back into a plain checkbox (or promote it again).
 */
export function deadTaskLinkNotice(link: DeadTaskLink): AppNoticeInput {
  return {
    key: deadTaskLinkNoticeKey(link),
    noticeClass: 'vault-file',
    title: 'This task was deleted',
    message: 'A checklist item links to a task that was deleted, so ticking it changes nothing. Make it a plain checkbox, or promote it to a new task.',
    action: { kind: 'make-plain-checkbox', ...link, label: 'Make plain checkbox' },
  }
}

export function permissionNoticeKey(kind: PermissionKind) {
  return `permission:${kind}`
}

export const speechModelDownloadNoticeKey = 'speech-model-download'

/** Apple's speech model is not installed. The message is `speechSystemDownloadMessage`. The ref stays secondary. */
export function speechModelDownloadNotice(message: string): AppNoticeInput {
  return {
    key: speechModelDownloadNoticeKey,
    noticeClass: 'operation',
    title: 'Speech model not installed',
    message,
    action: { kind: 'allow-speech-model-download', label: 'Allow download' },
  }
}

/** A denied OS permission (Z13): one notice per kind, saying where to turn it on, with Open Settings. */
export function permissionDeniedNotice(kind: PermissionKind, platform: PermissionPlatform): AppNoticeInput {
  return {
    key: permissionNoticeKey(kind),
    noticeClass: 'permission',
    title: `${permissionName(kind)} access is off`,
    message: permissionDeniedMessage(kind, platform),
    action: { kind: 'open-permission-settings', permission: kind, label: 'Open Settings' },
  }
}

/** Why "Sync when I get home" is off while Location is on but below Always: arrival monitoring needs Always. */
const locationAlwaysNeededMessage = 'Sync when I get home needs Location set to “Always” in Settings, so it can notice you arriving while Poutine is closed.'

/** Location is on but below Always (S29b): it shares the Location permission's key, so granting Always (or any answer) resolves it. */
export function locationAlwaysNeededNotice(): AppNoticeInput {
  return {
    key: permissionNoticeKey('location'),
    noticeClass: 'permission',
    title: `${permissionName('location')} must be set to Always`,
    message: `${locationAlwaysNeededMessage} Choose Always for Poutine, then switch it on again.`,
    action: { kind: 'open-permission-settings', permission: 'location', label: 'Open Settings' },
  }
}

/** The errorCode of the `security_warning` sync event that tells of a refused Bluetooth unpair notice. */
export const unpairNoticeRefusedErrorCode = 'unpair_notice_refused'

/** The errorCode of the `security_warning` the Mac LAN helper sends once when it cleared a trust store it could not read (its message asks to pair again). */
export const lanTrustStoreClearedErrorCode = 'trust_store_cleared'

/** The Mac LAN helper cleared pairings it could not read (`message` is its text): every device pairs again. */
export function lanTrustStoreClearedNotice(message: string): AppNoticeInput {
  return { key: 'lan-trust-store-cleared', noticeClass: 'operation', title: 'LAN pairings were cleared', message, oneOff: true }
}

/** A device sent an unpair notice over Bluetooth that this device could not verify, so the pairing stands. */
export function unpairNoticeRefusedNotice(): AppNoticeInput {
  const message = "A device's unpair request over Bluetooth could not be verified, so it was ignored. This device is still paired."
  return { key: 'unpair-notice-refused', noticeClass: 'operation', title: "Unpair request wasn't accepted", message, oneOff: true }
}

/** Note Share copied the portable text because this device has no share sheet (X14). */
export function noteShareCopiedNotice(): AppNoticeInput {
  return { key: 'note-share-copied', noticeClass: 'info', title: 'Copied to clipboard', message: 'Copied to clipboard', oneOff: true }
}

/** Copy link to object put the poutine link on the clipboard (L3). */
export function linkCopiedNotice(): AppNoticeInput {
  return { key: 'object-link-copied', noticeClass: 'info', title: 'Link copied', message: 'Link copied', oneOff: true }
}

/** Note Share could not hand the note off. The message is fixed: it never includes an error's own text. */
export function noteShareFailedNotice(): AppNoticeInput {
  return { key: 'note-share-failed', noticeClass: 'operation', title: 'The note could not be shared', message: 'The note could not be shared.', oneOff: true }
}

/** Print, Save as PDF or Export as Markdown failed. The message is fixed: it never quotes the error. */
export function noteExportFailedNotice(action: 'print' | 'pdf' | 'markdown'): AppNoticeInput {
  const copy = {
    print: 'The note could not be printed.',
    pdf: 'The note could not be saved as a PDF.',
    markdown: 'The note could not be exported.',
  }[action]
  return { key: `note-export-failed:${action}`, noticeClass: 'operation', title: copy.replace(/\.$/u, ''), message: copy, oneOff: true }
}

/** The notice for a Mac share some of whose items were not saved (SM3), keyed by that share. */
export function shareFailedNotice(shareId: string, message: string): AppNoticeInput {
  return { key: `share-failed:${shareId}`, noticeClass: 'vault-file', title: "Part of a share wasn't saved", message }
}

/** The key of the one tray notice that stands for several unreadable files (FR55). */
export const vaultReadErrorSummaryKey = 'vault-read-summary'

export function isVaultReadErrorNotice(notice: Pick<AppNotice, 'key'>) {
  return notice.key.startsWith('vault-read:')
}

/** Prefix of a vault file error shown through the notify owner (the old tray list). */
const vaultFileErrorNoticePrefix = 'vault-file-error:'

export function isVaultFileErrorNotice(notice: Pick<AppNotice, 'key'>) {
  return notice.key.startsWith(vaultFileErrorNoticePrefix)
}

export function vaultFileErrorNoticeKey(path: string, message: string) {
  return `${vaultFileErrorNoticePrefix}${path}\u0000${message}`
}

/** A vault file error as a notice. The title is not a piece of the path; the path stays in the message. */
export function vaultFileErrorNotice(error: { path: string; message: string }): AppNoticeInput {
  return {
    key: vaultFileErrorNoticeKey(error.path, error.message),
    noticeClass: 'vault-file',
    title: 'Error',
    message: `${error.path}\n${error.message}`,
  }
}

/**
 * The notices the tray shows (FR55): with two or more unreadable-file notices they become one
 * "N files couldn't be read" notice (at the first one's place) that opens the Recovery Center,
 * which lists each file; one unreadable file keeps its own notice and its Open Raw File button.
 */
export function trayNotices(notices: readonly AppNotice[]): readonly AppNotice[] {
  const unreadable = notices.filter(isVaultReadErrorNotice)
  const [firstUnreadable] = unreadable
  if (unreadable.length < 2 || !firstUnreadable) return notices
  const summary: AppNotice = {
    key: vaultReadErrorSummaryKey,
    noticeClass: 'vault-file',
    title: `${countLabelWithZero(unreadable.length, 'file')} couldn't be read`,
    message: 'Poutine shows what it read last for each. The Recovery Center lists every file and why.',
    ref: firstUnreadable.ref,
  }
  let placed = false
  return notices.flatMap((notice) => {
    if (!isVaultReadErrorNotice(notice)) return [notice]
    if (placed) return []
    placed = true
    return [summary]
  })
}

/**
 * The notice for a vault file that could not be read (SE4, D-SE3): mid-session as well as at
 * boot. It names the file and the plain cause, says the window keeps what it read last, and
 * resolves itself once a read of that file succeeds (or the file is deleted).
 */
export function vaultReadErrorNotice(root: string, path: string, cause: string, options: { canRevealFile?: boolean } = {}): AppNoticeInput {
  const name = pathBaseName(path)
  return {
    key: vaultReadErrorNoticeKey(root, path),
    noticeClass: 'vault-file',
    title: `Couldn't read ${name}`,
    message: `Poutine couldn't read ${path}, so it shows what it read last. ${cause} This goes away once the file is fixed.`,
    // Open Raw File works on every platform (the in-app raw panel, to see and fix the text); Show File
    // is the desktop's Finder reveal, offered only where the platform has it.
    action: { kind: 'show-raw-file', path: joinVaultPath(root, path), title: `Raw ${name}`, label: 'Open Raw File' },
    ...(options.canRevealFile ? { secondaryAction: { kind: 'reveal-vault-file', root, path, label: 'Show File' } as const } : {}),
  }
}

/**
 * Opening a vault settled a restore a kill had interrupted, and the settle left files in the restore's
 * leftovers folder (S18f). `revealPath` (vault-relative) adds Show Leftovers where the platform reveals files.
 */
export function restoreRecoveredNotice(root: string, leftovers: { folder: string; count: number }, revealPath?: string): AppNoticeInput {
  return {
    key: restoreRecoveredNoticeKey(root),
    noticeClass: 'vault-file',
    title: 'A restore that stopped partway was finished',
    message: `Poutine finished a restore that had stopped partway when it opened this vault. It moved ${countLabelWithZero(leftovers.count, 'file')} that were in the way to ${leftovers.folder}, which is not synced or backed up.`,
    ...(revealPath ? { action: { kind: 'reveal-vault-file', root, path: revealPath, label: 'Show Leftovers' } as const } : {}),
    // It happened once, when the vault opened: closing it resolves it.
    oneOff: true,
  }
}

/** What a notice's Copy details puts on the clipboard: its title, ref and details (or message). */
export function appNoticeDetailsText(notice: AppNotice): string {
  return `${notice.title}\n${notice.ref ? `${errorRefLabel(notice.ref)}\n` : ''}${notice.details ?? notice.message}`
}

/** Why the platform refused an attachment's Open externally: a folder, or a file that is not a document (it could run). */
export function openExternallyRefusalText(reason: 'folder' | 'not-a-document'): string {
  return reason === 'folder' ? 'A folder is not opened this way.' : 'Only documents, pictures, audio and video open in another app. Show File shows where this file is.'
}

/** An attachment's Open externally the platform refused or failed (a file the OS would run, no app for it, a missing file). */
export function openExternallyFailedNotice(reason: string): AppNoticeInput {
  return { key: 'open-externally-failed', noticeClass: 'operation', title: "Can't open this file", message: reason, oneOff: true }
}

/** The notice for a delete the app refused (W15: it was a window.alert). */
export function deleteBlockedNotice(reason: string): AppNoticeInput {
  return { key: `delete-blocked:${reason}`, noticeClass: 'operation', title: "Can't delete this", message: reason }
}

/**
 * A file the chat composer refused (SJ7, F2/F3): `reason` is ChatAttachmentAdapter's (too
 * large, an unreadable type, an old Office format). One notice per distinct reason.
 */
export function attachmentRejectedNotice(reason: string): AppNoticeInput {
  return { key: `attachment-rejected:${reason}`, noticeClass: 'operation', title: "Couldn't attach a file", message: reason, oneOff: true }
}

/** A camera capture that could not start (docs/camera-capture-ocr-design.md, "Capture"): no camera on this device, or the capture window is already open. */
export function cameraCaptureFailedNotice(code: 'camera-unavailable' | 'busy'): AppNoticeInput {
  const message = code === 'busy'
    ? 'The camera window is already open. Finish or close it first.'
    : 'This device has no camera Poutine can use. Choose a photo from the library instead.'
  return { key: `camera-capture:${code}`, noticeClass: 'operation', title: "Couldn't open the camera", message, oneOff: true }
}

/** A drag-and-drop move or reorder that saved nothing (Z6): none of it stays applied. */
export function dropNotSavedNotice(reason: string): AppNoticeInput {
  return { key: `drop-not-saved:${reason}`, noticeClass: 'operation', title: "The move wasn't saved", message: reason, oneOff: true }
}

/** A snooze to tomorrow that saved nothing (Z6): the due dates are back as they were. */
export function snoozeNotSavedNotice(reason: string): AppNoticeInput {
  return { key: `snooze-not-saved:${reason}`, noticeClass: 'operation', title: "The snooze wasn't saved", message: `${reason} The due dates are as they were.`, oneOff: true }
}

const transcriptBackendFallbackNoticeKey = 'transcript-backend-fallback'

/** The selected transcription backend is not installed (ST5): this transcription used the default instead; Settings → Components installs it. */
export function transcriptBackendFallbackNotice(missing: string, fallback: string): AppNoticeInput {
  return {
    key: transcriptBackendFallbackNoticeKey,
    noticeClass: 'info',
    title: `${missing} is not installed`,
    message: `This transcription used ${fallback} instead. Install ${missing} in Settings → Components to use it.`,
    oneOff: true,
  }
}

export const tabRestoreNoticeKey = 'tab-restore'

/** A task was saved (R7): Open it, or Undo by deleting it. */
/** Created · Open · Undo. `notShownHere`: the add row's chips put the task outside the list it was typed into. */
/** A source was saved or updated. Open it. An info notice: it records no user_error. */
export function sourceCapturedNotice(source: { id: string; name: string }, updated = false): AppNoticeInput {
  const name = source.name.trim() || 'Source'
  return {
    key: `source-captured:${source.id}`,
    noticeClass: 'info',
    title: updated ? 'Updated in Sources' : 'Saved to Sources',
    message: name,
    action: { kind: 'open-object', objectId: source.id, label: 'Open' },
    oneOff: true,
  }
}

/** A re-clip found the page's note already in the vault. Open shows it as it is; it is not unarchived. An info notice. */
export function alreadyClippedNotice(noteId: string): AppNoticeInput {
  return {
    key: `already-clipped:${noteId}`,
    noticeClass: 'info',
    title: 'Already clipped',
    message: 'This page is already in your notes.',
    action: { kind: 'open-object', objectId: noteId, label: 'Open' },
    oneOff: true,
  }
}

/** A file that was not kept as a source. The message is the capture refusal, which does not say the file was attached. */
export function sourceRefusedNotice(message: string): AppNoticeInput {
  return {
    key: `source-refused:${message}`,
    noticeClass: 'info',
    title: 'Not saved as a source',
    message,
    oneOff: true,
  }
}

export function taskCreatedNotice(task: { id: string; name: string }, options: { notShownHere?: boolean; captureId?: string } = {}): AppNoticeInput {
  const name = task.name.trim() || 'Task'
  return {
    key: `task-created:${task.id}`,
    noticeClass: 'info',
    title: options.notShownHere ? 'Created, not shown in this list' : 'Created',
    message: options.notShownHere ? `${name} · not shown in this list` : name,
    action: { kind: 'open-object', objectId: task.id, label: 'Open' },
    secondaryAction: { kind: 'undo-task-create', taskId: task.id, label: 'Undo', ...(options.captureId ? { captureId: options.captureId } : {}) },
    oneOff: true,
  }
}

export const chatReplyNotSavedNoticeKey = (messageId: string) => `chat-reply-not-saved:${messageId}`

/** An assistant reply that did not reach the chat's history file (UI-4): it is on screen, not saved. Retry saves it again. */
export function chatReplyNotSavedNotice(messageId: string): AppNoticeInput {
  return {
    key: chatReplyNotSavedNoticeKey(messageId),
    noticeClass: 'operation',
    title: 'Reply not saved',
    // Closing it ends it (and its retry): a reshown notice would offer a Retry that no longer exists.
    oneOff: true,
    message: "The assistant's reply could not be saved to this chat's history. It is shown here but will be gone when the chat is reopened.",
    action: { kind: 'retry-chat-reply-save', messageId, label: 'Retry' },
  }
}

export const linkedCheckboxLineRemovedNoticeKey = 'linked-line-kept'

/** A linked checklist line was deleted: the task stays, and the line can come back (TIN9). */
export function linkedCheckboxLineRemovedNotice(taskIds: readonly string[]): AppNoticeInput {
  return {
    key: linkedCheckboxLineRemovedNoticeKey,
    noticeClass: 'info',
    title: 'Task kept in Tasks',
    message: 'Task kept in Tasks · Delete task too · Undo',
    action: { kind: 'delete-linked-tasks', taskIds, label: 'Delete task too' },
    secondaryAction: { kind: 'undo-linked-line', label: 'Undo' },
    oneOff: true,
  }
}

export const deletedObjectUndoNoticeKey = 'object-delete-undo'

/** After a delete: a visible Undo, naming the object by title, never by kind and id (FR13). A bulk delete names the count (Y10). */
export function deletedObjectUndoNotice(title: string, count = 1): AppNoticeInput {
  const named = title.trim()
  return {
    key: deletedObjectUndoNoticeKey,
    noticeClass: 'info',
    title: 'Deleted',
    message: count > 1 ? `${count} items were deleted.` : (named ? `"${named}" was deleted.` : 'Deleted.'),
    action: { kind: 'undo-object-delete', label: 'Undo' },
    oneOff: true,
  }
}

export const staleSavedModelNoticeKey = 'stale-saved-model'

/**
 * The saved model id left the catalog and the selection resolved to the catalog default (AI9).
 * The resolved selection is saved over the stale one, so the next launch shows nothing.
 */
export function staleSavedModelNotice(savedModel: string, replacementModel: string): AppNoticeInput {
  return {
    key: staleSavedModelNoticeKey,
    noticeClass: 'info',
    title: 'Model changed',
    message: `${savedModel} is no longer offered, so Poutine now uses ${replacementModel}. Choose another model in Settings → Models.`,
    oneOff: true,
  }
}

/**
 * The saved tabs opened at launch (D-SJ3): Undo closes the ones the restore opened. Dismissing it
 * only hides it; the tabs and the saved session stay as they are.
 */
export function tabRestoreNotice(panelIds: readonly string[]): AppNoticeInput {
  return {
    key: tabRestoreNoticeKey,
    noticeClass: 'info',
    title: 'Tabs restored',
    message: `Reopened ${countLabelWithZero(panelIds.length, 'tab')} from your last session.`,
    action: { kind: 'undo-tab-restore', panelIds, label: 'Undo' },
    oneOff: true,
  }
}

/**
 * An open asked for a new group with every column taken (plan addendum 4, default 3): it opened in
 * the group it came from instead, and this says so for a moment.
 */
export function workspaceColumnsFullNotice(): AppNoticeInput {
  return {
    key: 'workspace-columns-full',
    noticeClass: 'info',
    title: 'No room for another group',
    message: 'It opened in this group. Close a group or widen the window to open one beside it.',
    oneOff: true,
  }
}

/** A chat save that failed (autosave, queue or rename): the person sees it, one notice per chat and kind. A `ChatLockedError` says its own words. */
export function chatSaveFailedNotice(chatId: string, what: 'changes' | 'queue' | 'name', error: unknown): AppNoticeInput {
  const locked = error instanceof Error && error.name === 'ChatLockedError'
  return {
    key: `chat-save-failed:${chatId}:${what}`,
    noticeClass: 'operation',
    title: `Unable to save this chat's ${what}`,
    message: locked ? error.message : userFacingError(error, { action: `save this chat's ${what}` }),
    oneOff: true,
  }
}

/** Continue on this device copied the chat but left damaged lines out. */
export function chatContinuedNotice(skippedLines: number): AppNoticeInput {
  return {
    key: 'chat-continued',
    noticeClass: 'info',
    title: 'Copied the chat',
    message: `Copied the chat. ${skippedLines} damaged message${skippedLines === 1 ? ' was' : 's were'} left out.`,
    oneOff: true,
  }
}

/** Continue on this device failed before it made the chat. */
export function chatContinueFailedNotice(error: unknown): AppNoticeInput {
  return { key: 'chat-continue-failed', noticeClass: 'operation', title: 'Unable to continue this chat', message: userFacingError(error, { action: 'continue this chat on this device' }), oneOff: true }
}

const knownWriteFailures: ReadonlyArray<{ codes: readonly string[]; text: string }> = [
  {
    codes: ['ENOSPC', 'EDQUOT'],
    text: 'The disk is full, so this change was not saved. The file on disk was not changed. Free up some space, then make the change again.',
  },
  {
    codes: ['EROFS'],
    text: 'The vault is on a disk that is read-only right now, so this change was not saved. The file on disk was not changed. Make the disk writable, then make the change again.',
  },
  {
    codes: ['EACCES', 'EPERM'],
    text: 'Poutine is not allowed to write this file, so this change was not saved. The file on disk was not changed. Check the permissions of the file and its folder (in the file manager: Get Info on a Mac, Properties on Windows), then make the change again.',
  },
  {
    codes: ['ENOTDIR'],
    text: 'A file has the name of the folder this change goes into, so it was not saved. Rename or move that file, then make the change again.',
  },
  {
    codes: ['EIO'],
    text: 'The disk reported an error, so this change was not saved. Check the disk, then make the change again.',
  },
]

/** The clear copy for a Node errno from a failed vault write, or undefined when the code has none. */
export function knownWriteFailureCopy(code: string): string | undefined {
  return knownWriteFailures.find((failure) => failure.codes.includes(code))?.text
}

const textRecognitionPreparingMessage = 'Preparing text recognition (one-time, about a minute)…'

/** Main's helper is compiling macOS's text models for a new build: a standing info notice, resolved by main when it ends. */
function textRecognitionPreparingNotice(key: string): AppNoticeInput {
  return { key, noticeClass: 'info', title: 'Text recognition', message: textRecognitionPreparingMessage }
}

/** Each notice code's own words: the generic line, and whether a known errno cause gets its clear copy. */
const noticeCopyTable: Record<NoticeCode, { generic: string; errnoCopy?: true }> = {
  'agent-run-failed': { generic: 'An agent run failed. Poutine saved the details in its diagnostics log.' },
  'quick-entry-failed': { generic: "The quick entry wasn't saved. Poutine saved the details in its diagnostics log.", errnoCopy: true },
  'send-to-inbox-failed': { generic: "That wasn't sent to your inbox. Poutine saved the details in its diagnostics log.", errnoCopy: true },
  'restart-failed': { generic: "Poutine couldn't restart. Poutine saved the details in its diagnostics log." },
  // The vault codes build their own notice in `mainNoticeInput`; this is the line for an event without its subject.
  'vault-commit-failed': { generic: "History isn't being saved. Poutine saved the details in its diagnostics log." },
  'restore-recovered': { generic: 'Poutine finished a restore that had stopped partway. Poutine saved the details in its diagnostics log.' },
  // An info notice built in `mainNoticeInput`; this line is only the fallback for an event that cannot be built.
  'text-recognition-preparing': { generic: textRecognitionPreparingMessage },
  'browser-download-failed': { generic: "A download didn't finish. Poutine saved the details in its diagnostics log." },
  'vault-read-failed': { generic: "Poutine couldn't read a file in this vault. Poutine saved the details in its diagnostics log." },
}

/** The sentence for a notice code: a known errno cause gets its clear copy, anything else the code's generic line. */
export function noticeCopy(code: NoticeCode, cause?: string): string {
  const entry = noticeCopyTable[code]
  return (cause !== undefined && entry.errnoCopy ? knownWriteFailureCopy(cause) : undefined) ?? entry.generic
}

/**
 * The closed set of renderer app-error codes (`AppErrorEntry`): each names one failure the app can
 * show in the tray. A producer says which one and gives a typed subject and cause; the words are
 * `appErrorText` below. `error-detail` carries text another owner built (a thrown error's own message,
 * an editor's message, a load error from main): it is that owner's sentence, shown as it is.
 */
export const appErrorCodes = [
  'error-detail', 'vault-write-failed', 'object-save-failed',
  'browser-extension-installer-open-failed', 'browser-extension-target-open-failed', 'share-extension-settings-open-failed',
  'restart-app-failed', 'server-unreachable', 'reindex-failed', 'current-user-save-failed', 'page-row-create-failed', 'vault-setup-failed',
  'card-save-failed', 'card-review-save-failed', 'card-review-card-missing', 'card-review-card-unreadable',
  'study-record-save-failed', 'study-notebook-save-failed', 'study-up-next-save-failed', 'study-listening-position-save-failed', 'study-record-unreadable',
  'learn-index-not-ready', 'learn-explanation-save-failed', 'learn-confusing-note-save-failed', 'learn-activity-save-failed', 'learn-pack-install-failed',
  'speech-recognition-start-failed', 'speech-recognition-stop-failed', 'live-transcript-start-failed', 'live-transcript-stop-failed',
  'live-transcript-chunk-failed', 'audio-recording-start-failed', 'audio-transcribe-failed', 'low-confidence-transcript',
  'live-transcript-vault-closed', 'live-transcript-unfinished', 'apple-speech-unavailable', 'audio-transcript-unavailable', 'stop-live-before-dictating',
  'vault-not-open', 'note-merge-edit-blocked', 'note-merge-survivor-missing', 'person-merge-survivor-missing', 'task-merge-survivor-missing',
  'note-merge-images-failed', 'note-clone-images-failed',
] as const

export type AppErrorCode = (typeof appErrorCodes)[number]

/** Why an app error happened, as data: a Node errno (known write failures get their clear copy) or text another owner built. */
export type AppErrorCause = { errno: string } | { detail: string }

/** What an app error is about: `path` keys the notice (a vault path or a short area label); `kind` fills a code's slot. */
export type AppErrorSubject = { path: string; kind?: string }

type AppErrorCopySlots = { kind?: string; detail?: string }

/** Each app-error code's own words (UI-4: told apart by code). A function row fills a slot from the subject or cause. */
const appErrorCopyTable: Record<AppErrorCode, string | ((slots: AppErrorCopySlots) => string)> = {
  'error-detail': 'Something went wrong.',
  'vault-write-failed': 'Unable to save.',
  'object-save-failed': ({ kind }) => `Unable to save ${kind ?? 'object'}.`,
  'browser-extension-installer-open-failed': 'Unable to open browser extension installer.',
  'browser-extension-target-open-failed': 'Unable to open browser extension target.',
  'share-extension-settings-open-failed': 'Unable to open Mac share extension settings.',
  'restart-app-failed': 'Unable to restart Poutine.',
  'server-unreachable': 'Unable to reach the server.',
  'reindex-failed': 'Unable to reindex the vault.',
  'current-user-save-failed': 'Unable to save current user.',
  'page-row-create-failed': ({ kind }) => `Unable to create ${kind ?? 'object'} from page row.`,
  'vault-setup-failed': ({ detail }) => `Unable to load or create the local Poutine vault: ${detail ?? 'the vault could not be opened'}`,
  'card-save-failed': 'Unable to save card.',
  'card-review-save-failed': 'Unable to save review.',
  'card-review-card-missing': 'This card no longer exists; the review was not saved.',
  'card-review-card-unreadable': 'The card could not be read; the review was not saved.',
  'study-record-save-failed': 'Unable to save study record.',
  'study-notebook-save-failed': 'Unable to save study notebook.',
  'study-up-next-save-failed': 'Unable to save Up next.',
  'study-listening-position-save-failed': 'Unable to save the listening position.',
  'study-record-unreadable': 'Unable to read the study record; nothing was saved.',
  'learn-index-not-ready': "Learn can't check its existing objects until the vault index is ready; nothing was saved.",
  'learn-explanation-save-failed': 'Unable to save your explanation.',
  'learn-confusing-note-save-failed': 'Unable to save the confusing passages note.',
  'learn-activity-save-failed': 'Unable to save Learn activity.',
  'learn-pack-install-failed': 'Unable to install the pack.',
  'speech-recognition-start-failed': 'Unable to start speech recognition.',
  'speech-recognition-stop-failed': 'Unable to stop speech recognition.',
  'live-transcript-start-failed': 'Unable to start live transcript.',
  'live-transcript-stop-failed': 'Unable to stop live transcript.',
  'live-transcript-chunk-failed': 'Unable to transcribe live audio chunk.',
  'audio-recording-start-failed': 'Unable to start audio recording.',
  'audio-transcribe-failed': 'Unable to transcribe audio.',
  'low-confidence-transcript': 'Ignored low-confidence transcript.',
  'live-transcript-vault-closed': 'The vault closed before the last recorded audio was transcribed, so that text was not added.',
  'live-transcript-unfinished': 'The last recorded audio was still being transcribed when recording stopped; its text was not added.',
  'apple-speech-unavailable': 'Apple Speech is unavailable in this build.',
  'audio-transcript-unavailable': 'Audio transcript is unavailable in this build.',
  'stop-live-before-dictating': 'Stop the live transcript before dictating.',
  'vault-not-open': 'This vault is not open on this device.',
  'note-merge-edit-blocked': "Unable to merge notes: a note being merged has an edit that can't be saved yet.",
  'note-merge-survivor-missing': 'Unable to merge notes: survivor is missing from workspace state.',
  'person-merge-survivor-missing': 'Unable to merge people: survivor is missing from workspace state.',
  'task-merge-survivor-missing': 'Unable to merge tasks: survivor is missing from workspace state.',
  'note-merge-images-failed': ({ detail }) => `Unable to merge notes: their images could not be copied (${detail ?? 'unknown error'}).`,
  'note-clone-images-failed': ({ detail }) => `The clone's images could not be copied: ${detail ?? 'unknown error'}`,
}

/** The codes whose row puts the cause's detail inside its own sentence; for every other code the detail is the error's own text and replaces the row. */
const appErrorDetailSlotCodes: ReadonlySet<AppErrorCode> = new Set(['vault-setup-failed', 'note-merge-images-failed', 'note-clone-images-failed'])

/**
 * The sentence for an app error: a known errno cause gets the clear write-failure copy with its
 * code at the end; text another owner built is shown as it is; anything else is the code's own row.
 */
export function appErrorText(entry: { code: AppErrorCode; subject: AppErrorSubject; cause?: AppErrorCause }): string {
  const { code, subject, cause } = entry
  const known = cause !== undefined && 'errno' in cause ? knownWriteFailureCopy(cause.errno) : undefined
  if (known !== undefined && cause !== undefined && 'errno' in cause) return `${known} (${cause.errno})`
  const detail = cause !== undefined && 'detail' in cause ? cause.detail : undefined
  if (detail !== undefined && !appErrorDetailSlotCodes.has(code)) return detail
  const row = appErrorCopyTable[code]
  return typeof row === 'function' ? row({ kind: subject.kind, detail }) : row
}

/**
 * A notice main raised over the notice channel (`app:notice`). The words live here, never in the
 * event. A code with copy of its own builds its notice from the event's subject and cause; every
 * other code's sentence comes from `noticeCopy`, and the code and cause go to Copy details only.
 * `canRevealFile`: this platform can show a vault file in the Finder.
 */
const noRevealPlatform: { readonly canRevealFile: boolean } = Object.freeze({ canRevealFile: false })

export function mainNoticeInput(
  event: Pick<NoticeEvent, 'key' | 'code' | 'subject' | 'cause' | 'retry' | 'count' | 'ref' | 'osPosted'>,
  platform: { readonly canRevealFile: boolean } = noRevealPlatform,
): AppNoticeInput {
  const { root, path } = event.subject ?? {}
  if (event.code === 'text-recognition-preparing') return textRecognitionPreparingNotice(event.key)
  if (event.code === 'vault-read-failed' && root && path) {
    return vaultReadErrorNotice(root, path, plainErrorCause(event.cause ?? ''), { canRevealFile: platform.canRevealFile })
  }
  if (event.code === 'restore-recovered' && root && path && event.count !== undefined) {
    const revealPath = platform.canRevealFile ? restoreLeftoversVaultPath(root, path) : null
    return restoreRecoveredNotice(root, { folder: path, count: event.count }, revealPath ?? undefined)
  }
  if (event.code === 'vault-commit-failed' && root) {
    const reason = event.cause ?? ''
    const notice = vaultCommitHealthNotice(root, event.retry ? { state: 'retrying', ...event.retry, reason } : { state: 'failed', reason })
    if (notice) return notice
  }
  return {
    key: event.key,
    noticeClass: 'operation',
    title: runtimeErrorNoticeTitle,
    message: noticeCopy(event.code, event.cause),
    details: event.cause ? `${event.code}: ${event.cause}` : event.code,
    ...(event.ref ? { ref: event.ref } : {}),
    ...(event.osPosted ? { osPosted: true as const } : {}),
  }
}
