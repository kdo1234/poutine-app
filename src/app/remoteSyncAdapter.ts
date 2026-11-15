/**
 * Remote Sync bridge — sibling to {@link ./lanSyncAdapter}.
 *
 * Remote sync rides the SAME helper process, command channel
 * (`app:lanSyncCommand`) and event stream (`lan-sync:event`) as LAN sync —
 * only the transport differs (git push/fetch to a remote instead of TCP to a
 * peer). This module adds the remote-specific command helpers: applying the
 * device-local config to the helper and awaiting a command's terminal
 * `remote_sync_status` event.
 */
import { lanSyncCommand, type LanSyncCommand, type LanSyncEvent } from './lanSyncBridge'
import { lanSyncCommandBridge, subscribeLanSyncEvents } from './lanSyncAdapter'
import type { RemoteSyncConfig } from '../services/remoteSyncConfig'
import { errorMessageOr } from '../domain/errors.ts'

export type RemoteSyncCommandResult = { ok: boolean; commandId?: string; reason?: string }

export async function sendRemoteSyncCommand(command: Omit<LanSyncCommand, 'id'> & { id?: string }): Promise<RemoteSyncCommandResult> {
  const send = lanSyncCommandBridge()
  if (!send) return { ok: false, reason: 'Remote sync is not available on this platform.' }
  const built = lanSyncCommand(command)
  // Listening starts before the send: a reply the helper sends at once ("not mounted in the
  // helper") can arrive before the send resolves, and awaitRemoteSyncStatus would miss it.
  keepEarlyReply(built.id)
  try {
    const result = await send(built)
    return result ?? { ok: false, reason: 'No response from the sync helper.' }
  } catch (error) {
    return { ok: false, reason: errorMessageOr(error, 'Unable to reach the sync helper.') }
  }
}

/**
 * Where the helper's token comes from: a token the user just typed (already in
 * the renderer), else the stored token for `vaultKey`, which the Electron main
 * process fills in — the renderer never reads a stored token back.
 */
export type RemoteSyncTokenSource = { typedToken?: string; vaultKey?: string }

export function remoteSyncTokenFields(source: RemoteSyncTokenSource | null | undefined): { remoteToken?: string; remoteTokenVaultKey?: string } {
  const typed = source?.typedToken?.trim()
  // The vault key goes along with a typed token too: on iOS the native side keeps the token in
  // the Keychain under it (Electron main ignores the key when a token is typed).
  return { ...(typed ? { remoteToken: typed } : {}), ...(source?.vaultKey ? { remoteTokenVaultKey: source.vaultKey } : {}) }
}

/**
 * Push the device-local remote config into the helper (memory-only there; the
 * Electron main process replays it across helper respawns). A null config
 * disables remote sync in the helper.
 */
export async function applyRemoteSyncConfigToHelper(config: RemoteSyncConfig | null, token: RemoteSyncTokenSource | null): Promise<RemoteSyncCommandResult> {
  return sendRemoteSyncCommand({
    command: 'set_remote_sync_config',
    remoteUrl: config?.remoteUrl ?? '',
    ...(config?.username ? { remoteUsername: config.username } : {}),
    ...(config ? remoteSyncTokenFields(token) : {}),
  })
}

/**
 * Await the terminal `remote_sync_status` event for `commandId` (or an `error`
 * event carrying it). Resolves null on timeout so callers degrade to a generic
 * "still running" message instead of hanging.
 */
/** How long a command's terminal event waits for awaitRemoteSyncStatus. */
const earlyReplyTtlMs = 10 * 60_000
const earlyReplies = new Map<string, LanSyncEvent>()

function isTerminalRemoteEvent(event: LanSyncEvent) {
  return event.kind === 'remote_sync_status' || event.kind === 'error'
}

function keepEarlyReply(commandId: string) {
  const stop = subscribeLanSyncEvents((event) => {
    if (event.commandId !== commandId || !isTerminalRemoteEvent(event)) return
    earlyReplies.set(commandId, event)
    stop?.()
    clearTimeout(expiry)
    setTimeout(() => earlyReplies.delete(commandId), earlyReplyTtlMs)
  })
  const expiry = setTimeout(() => stop?.(), earlyReplyTtlMs)
}

export function awaitRemoteSyncStatus(commandId: string, timeoutMs: number): Promise<LanSyncEvent | null> {
  const early = earlyReplies.get(commandId)
  if (early) {
    earlyReplies.delete(commandId)
    return Promise.resolve(early)
  }
  return new Promise((resolve) => {
    const finish = (event: LanSyncEvent | null) => {
      window.clearTimeout(timer)
      unsubscribe?.()
      resolve(event)
    }
    const timer = window.setTimeout(() => finish(null), timeoutMs)
    const unsubscribe = subscribeLanSyncEvents((event) => {
      if (event.commandId !== commandId || !isTerminalRemoteEvent(event)) return
      earlyReplies.delete(commandId)
      finish(event)
    })
    if (!unsubscribe) finish(null)
  })
}
