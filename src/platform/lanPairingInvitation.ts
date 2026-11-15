import type { PoutineLanSyncPairingInvitation } from './nativeContracts.generated'

/**
 * LAN QR pairing, renderer side. The pairing code (a 130-bit secret) is generated,
 * parsed and verified natively (`PoutineSyncCore` `PairingCode` / `PairingInvitation`);
 * the renderer only shows the invitation the native layer returns for `advertise`
 * and passes a scanned payload or typed code back to `pair`. It never stores or logs
 * either: the invitation lives in `useLanSync` React state for the session only.
 */
export type LanPairingInvitation = PoutineLanSyncPairingInvitation

/** The QR / pairing-code lifetime (native `LanTcpSyncTransport.pairingSessionLifetime`). */
export const LAN_PAIRING_SESSION_LIFETIME_MS = 120_000

/** The QR payload scheme (`PairingInvitation.scheme`). */
const LAN_PAIRING_URI_PREFIX = 'poutine-pair:'

/** Typed code: 30 Crockford base32 characters (`PairingCode.length`), six groups of five. */
const LAN_PAIRING_CODE_LENGTH = 30
export const LAN_PAIRING_CODE_PLACEHOLDER = 'XXXXX XXXXX XXXXX XXXXX XXXXX XXXXX'

/** An advertise reply's invitation, or undefined when it is missing or malformed. */
export function lanPairingInvitationFrom(value: unknown): LanPairingInvitation | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as Partial<LanPairingInvitation>
  if (typeof candidate.pairingSessionId !== 'string' || !candidate.pairingSessionId) return undefined
  if (typeof candidate.uri !== 'string' || !candidate.uri.startsWith(LAN_PAIRING_URI_PREFIX)) return undefined
  if (typeof candidate.code !== 'string' || !candidate.code) return undefined
  const rows = Array.isArray(candidate.qrModules) ? candidate.qrModules : []
  const qrModules = rows.every((row) => typeof row === 'string' && row.length === rows.length && /^[01]+$/.test(row)) ? rows : []
  return { pairingSessionId: candidate.pairingSessionId, uri: candidate.uri, code: candidate.code, qrModules }
}

export type LanPairingCodeEntry = 'empty' | 'incomplete' | 'complete' | 'invalid'

/**
 * How far a typed code has got, for enabling the Pair button. Mirrors the native
 * normalization (case, spaces, hyphens and the O/I/L look-alikes ignored); the native
 * side still verifies the check characters and reports a typo.
 */
export function lanPairingCodeEntry(raw: string): LanPairingCodeEntry {
  const trimmed = raw.trim()
  if (!trimmed) return 'empty'
  if (trimmed.toLowerCase().startsWith(LAN_PAIRING_URI_PREFIX)) return 'complete'
  const folded = trimmed.toUpperCase().replace(/[\s-]+/g, '')
  if (!/^[0-9A-HJKMNP-TV-Z OIL]*$/.test(folded)) return 'invalid'
  if (folded.length < LAN_PAIRING_CODE_LENGTH) return 'incomplete'
  return folded.length === LAN_PAIRING_CODE_LENGTH ? 'complete' : 'invalid'
}

/** A typed code for display while typing: upper case, grouped in fives. */
export function formatLanPairingCodeInput(raw: string): string {
  if (raw.trim().toLowerCase().startsWith(LAN_PAIRING_URI_PREFIX)) return raw.trim()
  const folded = raw.toUpperCase().replace(/[\s-]+/g, '').slice(0, LAN_PAIRING_CODE_LENGTH)
  return folded.replace(/(.{5})(?=.)/g, '$1 ')
}
