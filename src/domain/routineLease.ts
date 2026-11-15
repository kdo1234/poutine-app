/**
 * Routine run lease: at most one runner per vault among the windows (and
 * app processes) of ONE device.
 *
 * Which device runs a routine is decided by the routine's "Runs on" field
 * (src/domain/routineRunnerDevice.ts), not by this lease. The lease only
 * stops two windows on the same device from running the same routine at
 * once, so it lives in device-local state — the Electron app-data folder on
 * desktop, browser storage on mobile — and never in the synced vault (older
 * builds kept it at `settings/routine-lease.json`, which produced a lease
 * commit roughly every 15 minutes).
 *
 * A holder renews it while it keeps running; another window/process may take
 * over once it has expired, so a crashed holder blocks for at most one TTL. On
 * desktop the lease also names the holder's process (`pid`), and a lease whose
 * process has exited is taken over at once (electron/routineLeaseOwner.ts).
 */
import { decodeJsonOrThrow, isPartialRecord } from './jsonDecode'

export const routineLeaseTtlMs = 5 * 60_000

/**
 * What a run lease is for: the routine, or the tracker mirror (one window per vault runs its
 * links — two would create every new item twice and race on the records file). Each purpose is
 * its own lease, so the routine and the mirror may run in different windows.
 */
export type RunLeasePurpose = 'routine' | 'tracker-mirror' | 'note-checkbox-ticks'
const runLeasePurposes: readonly RunLeasePurpose[] = ['routine', 'tracker-mirror', 'note-checkbox-ticks']

export function isRunLeasePurpose(value: unknown): value is RunLeasePurpose {
  return typeof value === 'string' && (runLeasePurposes as readonly string[]).includes(value)
}
/** Renew once less than this much time is left (device-local: cheap). */
export const routineLeaseRenewWithinMs = 4 * 60_000

const leaseFormat = 'poutine.routine-lease.v1'

export type RoutineLease = {
  format: typeof leaseFormat
  deviceId: string
  holderId: string
  acquiredAt: string
  expiresAt: string
  /** The holder's process on this device (desktop only). */
  pid?: number
}

export type RoutineLeaseClaimant = { deviceId: string; holderId: string }

export type RoutineLeaseDecision =
  | { granted: true; write: RoutineLease | null }
  | { granted: false; heldBy: RoutineLease }

export function parseRoutineLease(text: string | null | undefined): RoutineLease | null {
  if (!text) return null
  try {
    const value = decodeJsonOrThrow(text, (parsed): parsed is Partial<RoutineLease> | null => parsed === null || isPartialRecord<RoutineLease>(parsed))
    if (!value || value.format !== leaseFormat) return null
    if (typeof value.deviceId !== 'string' || typeof value.holderId !== 'string') return null
    if (typeof value.acquiredAt !== 'string' || typeof value.expiresAt !== 'string') return null
    if (Number.isNaN(Date.parse(value.expiresAt))) return null
    const pid = typeof value.pid === 'number' && Number.isInteger(value.pid) && value.pid > 0 ? value.pid : undefined
    return { format: leaseFormat, deviceId: value.deviceId, holderId: value.holderId, acquiredAt: value.acquiredAt, expiresAt: value.expiresAt, ...(pid ? { pid } : {}) }
  } catch {
    // best-effort: an unreadable lease is not held
    return null
  }
}

export function serializeRoutineLease(lease: RoutineLease): string {
  return `${JSON.stringify(lease)}\n`
}

export function isRoutineLeaseHolder(lease: RoutineLease | null, claimant: RoutineLeaseClaimant): boolean {
  return Boolean(lease && lease.deviceId === claimant.deviceId && lease.holderId === claimant.holderId)
}

function leaseIsLive(lease: RoutineLease, nowMs: number): boolean {
  const expiresAt = Date.parse(lease.expiresAt)
  // A lease far beyond one TTL ahead comes from a skewed clock or a bad write;
  // honoring it could block every other device for a long time.
  return expiresAt > nowMs && expiresAt - nowMs <= 2 * routineLeaseTtlMs
}

export function decideRoutineLease(
  current: RoutineLease | null,
  claimant: RoutineLeaseClaimant,
  nowMs: number,
): RoutineLeaseDecision {
  const expiresAt = new Date(nowMs + routineLeaseTtlMs).toISOString()
  if (current && leaseIsLive(current, nowMs)) {
    if (!isRoutineLeaseHolder(current, claimant)) return { granted: false, heldBy: current }
    const remaining = Date.parse(current.expiresAt) - nowMs
    return { granted: true, write: remaining > routineLeaseRenewWithinMs ? null : { ...current, expiresAt } }
  }
  return {
    granted: true,
    write: { format: leaseFormat, deviceId: claimant.deviceId, holderId: claimant.holderId, acquiredAt: new Date(nowMs).toISOString(), expiresAt },
  }
}

/** The holder's lease, expired now — written on release so another device can take over at once. */
export function expiredRoutineLease(lease: RoutineLease, nowMs: number): RoutineLease {
  return { ...lease, expiresAt: new Date(nowMs).toISOString() }
}
