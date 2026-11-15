/**
 * The tray's app-error entries and the clear cause of a vault file-system WRITE failure (a full
 * disk, a read-only vault, a permissions problem). An entry is a code with a typed subject and
 * cause; its words are `appErrorText` in the notice-copy owner (src/domain/appNotices.ts). A failure of an IPC call that
 * is not a vault file call never gets this copy (IN1): the preload invoke wrapper tags the
 * rejection with its channel (src/platform/ipcErrorTransport.ts).
 */
import { appErrorText, knownWriteFailureCopy, type AppErrorCause, type AppErrorCode, type AppErrorSubject } from '../domain/appNotices'
import { errorCode } from '../domain/errorText/errorCore'
import { ipcChannelOf } from '../platform/ipcErrorTransport'
import { VaultSaveConflictError, vaultSaveErrorText } from './vaultSaveErrors'

/**
 * An app error producers publish with showAppError, built only by the entry functions below (concern
 * app-error-entry): a closed code, what it is about and why it happened. It carries no sentence; the
 * tray shows `appErrorText(entry)`.
 */
export type AppErrorEntry = { code: AppErrorCode; subject: AppErrorSubject; cause?: AppErrorCause }

/**
 * How an app error relates to earlier ones. `supersedes` names the operation the error reports
 * (a save, the speech-recognition status): the notice that operation last showed at the same
 * path resolves first, so its latest state replaces the earlier one. Without it the error is an
 * independent failure and stacks with the others.
 */
export type AppErrorOptions = { supersedes?: string }

/** Publishes one app error as its own notice (X6); see AppErrorOptions. */
export type ShowAppError = (entry: AppErrorEntry, options?: AppErrorOptions) => void

function detailOf(error: unknown): AppErrorCause | undefined {
  return error instanceof Error && error.message ? { detail: error.message } : undefined
}

/**
 * Why a vault write failed. A save conflict keeps its own text (it carries the only copy of the
 * edit); another errno failure is the errno, which the copy owner turns into the clear text;
 * anything else is the error's own message, already unwrapped when it crossed IPC. A failure of an
 * IPC call that is not a vault file call is never read as a failed save (IN1).
 */
function vaultWriteCause(error: unknown): AppErrorCause | undefined {
  if (error instanceof VaultSaveConflictError) {
    const text = vaultSaveErrorText(error, '')
    return text ? { detail: text } : undefined
  }
  const channel = ipcChannelOf(error)
  if (channel !== undefined && !channel.startsWith('vault:')) return detailOf(error)
  // The errno code decides (Node's fs error, carried across IPC by ipcTransportError), never the text (READ-2).
  const code = errorCode(error)
  if (code !== undefined && knownWriteFailureCopy(code) !== undefined) return { errno: code }
  return detailOf(error)
}

/** The tray entry for a failed vault write at `path`: the errno cause or the error's own text, else `code`'s row (`kind` fills its slot). */
export function vaultWriteErrorEntry(path: string, error: unknown, code: AppErrorCode, kind?: string): AppErrorEntry {
  return { code, subject: kind === undefined ? { path } : { path, kind }, cause: vaultWriteCause(error) }
}

/** The tray entry for a failed save a mutation report carries (the write error's own text and code). */
export function vaultWriteFailureEntry(path: string, failure: { message: string; code?: string }): AppErrorEntry {
  return vaultWriteErrorEntry(path, Object.assign(new Error(failure.message), failure.code ? { code: failure.code } : {}), 'vault-write-failed')
}

/** The tray entry for a failure that is not a vault write: the error's own text, else `code`'s row. */
export function appErrorEntry(path: string, error: unknown, code: AppErrorCode): AppErrorEntry {
  return { code, subject: { path }, cause: detailOf(error) }
}

/** The tray entry for a failure with a fixed sentence of its own (`kind` and `detail` fill its slots). */
export function appErrorCodeEntry(code: AppErrorCode, path: string, slots: { kind?: string; detail?: string } = {}): AppErrorEntry {
  return { code, subject: slots.kind === undefined ? { path } : { path, kind: slots.kind }, ...(slots.detail === undefined ? {} : { cause: { detail: slots.detail } }) }
}

/** The tray entry for text another owner built (an editor's message, a load error from main, a refusal's sentence): shown as it is. */
export function appErrorDetailEntry(path: string, detail: string): AppErrorEntry {
  return appErrorCodeEntry('error-detail', path, { detail })
}

/** The entry for a failed first vault setup: the write cause's text inside the code's sentence. */
export function vaultSetupFailedEntry(error: unknown): AppErrorEntry {
  const subject = { path: 'Vault setup' }
  const cause = vaultWriteCause(error)
  return appErrorCodeEntry('vault-setup-failed', subject.path, cause === undefined ? {} : { detail: appErrorText({ code: 'error-detail', subject, cause }) })
}
