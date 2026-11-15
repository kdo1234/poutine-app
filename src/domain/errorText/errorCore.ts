/**
 * The user-facing error core (CW4, folded into R14). What a person reads is
 * "Couldn't {action}. {plain cause}". Raw text (an IPC wrapper, an errno line,
 * git stderr, a developer build command) never reaches the screen. Area sentences
 * live in the tables next to this file; this module looks them up and does not
 * re-export the tables.
 */
import { httpErrorText } from './http'
import { ipcErrorText } from './ipc'
import { vaultErrorText } from './vault'
import { networkUnreachablePattern } from '../networkReachability'

/** Electron's wrapper around an error a main-process handler threw. */
const ipcErrorPrefix = /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/u

const plainCauses: ReadonlyArray<{ pattern: RegExp; text: string }> = [
  { pattern: /\bnpm run\b|\bReinstall Poutine\b|helper (?:is )?(?:missing|not found|not built)|Build the \w+ target/iu, text: ipcErrorText['ipc.incomplete-install'] },
  { pattern: /\bENOENT\b|no such file or directory/iu, text: vaultErrorText['vault.missing'] },
  { pattern: /\b(?:EACCES|EPERM)\b|permission denied|operation not permitted/iu, text: vaultErrorText['vault.permission'] },
  { pattern: /\b(?:ENOSPC|EDQUOT)\b|no space left on device|disk quota exceeded/iu, text: vaultErrorText['vault.disk-full'] },
  { pattern: /\bEROFS\b|read-only file system/iu, text: vaultErrorText['vault.read-only'] },
  { pattern: /\bENOTDIR\b|not a directory/iu, text: vaultErrorText['vault.not-directory'] },
  { pattern: /\bEIO\b|input\/output error/iu, text: vaultErrorText['vault.io'] },
  { pattern: /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT)\b|timed out/iu, text: httpErrorText['http.timeout'] },
  { pattern: networkUnreachablePattern, text: httpErrorText['http.network-unreachable'] },
]

function rawText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : ''
}

/**
 * The plain cause of `error`: a known failure in plain words, else the error's own text without
 * the IPC wrapper (a parse error such as "`urgent` must be true/false" is already plain), else
 * a generic line. Always ends with a full stop.
 */
export function plainErrorCause(error: unknown): string {
  const text = rawText(error).replace(ipcErrorPrefix, '').trim()
  const known = plainCauses.find((cause) => cause.pattern.test(text))
  if (known) return known.text
  if (!text) return 'Something went wrong.'
  return /[.!?]$/u.test(text) ? text : `${text}.`
}

/** "Couldn't {action}. {plain cause}" for `error` (CW4). */
export function userFacingError(error: unknown, options: { action: string }): string {
  return `Couldn't ${options.action}. ${plainErrorCause(error)}`
}

/** The string `code` an error carries (a Node errno or crypto code, an IPC-carried code, a plugin reject code), or undefined. */
export function errorCode(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' ? code : undefined
}

/** The platform code for "no such file" (POSIX `ENOENT`): Node's fs errors carry it, Electron IPC
 *  carries it across (src/platform/ipcErrorTransport.ts), and the iOS PoutineVault plugin rejects a
 *  missing file with it (`VaultMissingFile.code` in PoutineSyncCore). */
const missingFileErrorCode = 'ENOENT'

/**
 * Whether `error` says the file is not there: its code is `ENOENT`, never its text. Every other
 * error, including English "not found" wording, is unreadable, never absent (READ-2).
 */
export function isMissingFileError(error: unknown): boolean {
  return errorCode(error) === missingFileErrorCode
}

/** A coded failure. `message` is the sentence from that area's table. */
export class CodedError extends Error {
  readonly code: string

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'CodedError'
    this.code = code
  }
}
