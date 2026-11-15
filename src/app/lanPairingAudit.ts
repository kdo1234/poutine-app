/**
 * Pairing-flow audit trail (TS side). Mirrors the Swift `PairingAuditLog` JSON
 * format and lives at the same `.poutine/sync/pairing-audit.json` path so the
 * Mac/renderer and native sides share one trail. Pure append/cap logic here;
 * the file read/write is done by the caller via the platform API.
 */
export type LanPairingAuditAction = 'paired' | 'revoked' | 'keyRotated' | 'unpairNoticeSent' | 'unpairNoticeReceived'

export type LanPairingAuditEntry = {
  action: LanPairingAuditAction
  deviceId: string
  deviceName: string
  transport: string
  at: string
}

export const PAIRING_AUDIT_RELATIVE_PATH = '.poutine/sync/pairing-audit.json'
const PAIRING_AUDIT_MAX_ENTRIES = 500

export function appendPairingAuditEntry(
  existing: LanPairingAuditEntry[],
  entry: LanPairingAuditEntry,
  maxEntries: number = PAIRING_AUDIT_MAX_ENTRIES,
): LanPairingAuditEntry[] {
  const next = [...existing, entry]
  return next.length > maxEntries ? next.slice(next.length - maxEntries) : next
}

export function parsePairingAuditLog(raw: string | null | undefined): LanPairingAuditEntry[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isLanPairingAuditEntry)
  } catch {
    // best-effort: an unreadable pairing audit is an empty log
    return []
  }
}

function isLanPairingAuditEntry(value: unknown): value is LanPairingAuditEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<Record<keyof LanPairingAuditEntry, unknown>>
  return isLanPairingAuditAction(entry.action)
    && typeof entry.deviceId === 'string'
    && typeof entry.deviceName === 'string'
    && typeof entry.transport === 'string'
    && typeof entry.at === 'string'
}

function isLanPairingAuditAction(value: unknown): value is LanPairingAuditAction {
  return value === 'paired'
    || value === 'revoked'
    || value === 'keyRotated'
    || value === 'unpairNoticeSent'
    || value === 'unpairNoticeReceived'
}
