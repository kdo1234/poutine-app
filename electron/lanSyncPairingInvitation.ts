import type { SyncErrorClass } from '../src/platform/nativeContracts.generated'

/**
 * The helper's `advertise` reply carries the QR pairing invitation, which contains the
 * pairing code (a 130-bit secret). Main takes it off the event before anything else
 * sees the line — the debug log, the broadcast to every window, the renderer's
 * persisted event log — and returns it only to the window that asked
 * (`app:lanSyncCommand` for `advertise`).
 */
export type HelperPairingInvitation = { pairingSessionId: string; uri: string; code: string; qrModules: string[] }

/** Removes `pairingInvitation` from a parsed helper event and returns it (if well formed). */
export function takePairingInvitation(event: Record<string, unknown>): HelperPairingInvitation | undefined {
  if (!('pairingInvitation' in event)) return undefined
  const raw = event.pairingInvitation
  delete event.pairingInvitation
  if (!raw || typeof raw !== 'object') return undefined
  const candidate = raw as Partial<HelperPairingInvitation>
  if (typeof candidate.pairingSessionId !== 'string' || typeof candidate.uri !== 'string' || typeof candidate.code !== 'string') return undefined
  const qrModules = Array.isArray(candidate.qrModules) ? candidate.qrModules.filter((row): row is string => typeof row === 'string') : []
  return { pairingSessionId: candidate.pairingSessionId, uri: candidate.uri, code: candidate.code, qrModules }
}

/**
 * One helper stdout line, split for main: the parsed event with any invitation taken off,
 * the invitation, and the line main may log. When the line carried an invitation (even a
 * malformed one, which may still hold a code) the loggable line is the event re-serialized
 * without it; `event` is null for a line that is not a JSON object.
 */
export function splitHelperLine(line: string): { event: Record<string, unknown> | null; invitation?: HelperPairingInvitation; loggableLine: string } {
  let event: Record<string, unknown> | null = null
  try {
    const value: unknown = JSON.parse(line)
    if (value && typeof value === 'object' && !Array.isArray(value)) event = value as Record<string, unknown>
  } catch {
    event = null
  }
  if (!event) return { event: null, loggableLine: line }
  const carried = 'pairingInvitation' in event
  const invitation = takePairingInvitation(event)
  return { event, invitation, loggableLine: carried ? JSON.stringify(event) : line }
}

/** How long the window waits for the helper to open the session and reply. */
const ADVERTISE_REPLY_TIMEOUT_MS = 20_000

/**
 * Waits for one `advertise` command's invitation. `register` wires the resolver into
 * main's per-command routing; an `error` event for the command (routed to `fail`) or the
 * timeout rejects.
 */
export function awaitPairingInvitation(options: {
  register: (handlers: { resolve: (invitation: HelperPairingInvitation) => void; fail: (message: string, errorClass?: SyncErrorClass) => void }) => () => void
  send: () => void
  timeoutMs?: number
}): Promise<HelperPairingInvitation> {
  return new Promise((resolve, reject) => {
    let settled = false
    let unregister: () => void = () => undefined
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unregister()
      fn()
    }
    const timer = setTimeout(() => finish(() => reject(new Error('The pairing code could not be created in time.'))), options.timeoutMs ?? ADVERTISE_REPLY_TIMEOUT_MS)
    unregister = options.register({
      resolve: (invitation) => finish(() => resolve(invitation)),
      fail: (message, errorClass) => finish(() => reject(Object.assign(new Error(message), errorClass ? { errorClass } : {}))),
    })
    try {
      options.send()
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error('Unable to start LAN sync helper.')))
    }
  })
}
