import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import {
  decideRoutineLease,
  expiredRoutineLease,
  isRoutineLeaseHolder,
  parseRoutineLease,
  serializeRoutineLease,
  type RunLeasePurpose,
  type RoutineLease,
  type RoutineLeaseClaimant,
} from '../src/domain/routineLease'

/**
 * Main-process owner of the run leases — the routine's and the tracker mirror's, one per
 * purpose (see src/domain/routineLease.ts).
 *
 * - Windows of this process: only one window per vault is the runner; the
 *   others are refused until it closes, switches vault, or is destroyed.
 * - Other app processes on this device: this process holds a per-vault lease
 *   file in device-local app data (`leaseDir`, never the synced vault) and
 *   renews it on each acquire; another process takes over only after it has
 *   expired, or at once when the process that wrote it has exited (a quit that
 *   never reached 'will-quit', a crash, a kill: a relaunch would otherwise wait
 *   out the TTL with no other window running). Other devices are not arbitrated here at all — a routine's
 *   "Runs on" field decides which device runs it.
 *
 * File access is synchronous on purpose: each acquire/release runs to
 * completion in the main process, so two windows can never interleave a
 * read-decide-write, and the release on quit completes before exit.
 */
export type RoutineLeaseOwnerDeps = {
  deviceId: () => string
  /** Unique per app process (a restart is a new holder). */
  instanceId: string
  /** Device-local folder for lease files (Electron userData), outside any vault. */
  leaseDir: () => string
  /** Whether the window (webContents id) that holds a vault's lease still exists. */
  isHolderAlive: (windowId: number) => boolean
  /** This process's id, written into the lease, and whether another one still runs. */
  pid?: number
  isProcessAlive?: (pid: number) => boolean
  now?: () => number
}

export type RoutineLeaseAcquireResult =
  | { granted: true }
  | { granted: false; heldBy: { deviceId: string; expiresAt?: string; sameProcess: boolean } }

function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    // best-effort: an unreadable lease file is not a lease
    return null
  }
}

function writeTextAtomic(path: string, text: string) {
  writeFileAtomicSync(path, text, { mode: 0o600 })
}

/**
 * What a lease is keyed by: the vault's durable id when known (the same vault
 * reached through two folder paths, or moved, still has one runner), else its root.
 */
function routineLeaseKey(root: string, vaultId?: string | null, purpose: RunLeasePurpose = 'routine') {
  const id = typeof vaultId === 'string' ? vaultId.trim() : ''
  const vault = /^[A-Za-z0-9_-]{1,128}$/u.test(id) ? `vault:${id}` : root
  // The routine's key is unchanged; each other purpose is its own lease.
  return purpose === 'routine' ? vault : `${purpose}|${vault}`
}

export class RoutineLeaseOwner {
  private readonly windowByKey = new Map<string, number>()
  private readonly now: () => number
  private readonly deps: RoutineLeaseOwnerDeps

  constructor(deps: RoutineLeaseOwnerDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  private claimant(): RoutineLeaseClaimant {
    return { deviceId: this.deps.deviceId(), holderId: this.deps.instanceId }
  }

  acquire(root: string, windowId: number, vaultId?: string | null, purpose: RunLeasePurpose = 'routine'): RoutineLeaseAcquireResult {
    const key = routineLeaseKey(root, vaultId, purpose)
    const holderWindow = this.windowByKey.get(key)
    if (holderWindow !== undefined && holderWindow !== windowId && this.deps.isHolderAlive(holderWindow)) {
      return { granted: false, heldBy: { deviceId: this.deps.deviceId(), sameProcess: true } }
    }
    const path = this.leasePath(key)
    const claimant = this.claimant()
    const decision = decideRoutineLease(this.unlessHolderExited(parseRoutineLease(readTextOrNull(path)), claimant), claimant, this.now())
    if (!decision.granted) {
      this.windowByKey.delete(key)
      return { granted: false, heldBy: { deviceId: decision.heldBy.deviceId, expiresAt: decision.heldBy.expiresAt, sameProcess: false } }
    }
    if (decision.write) {
      try {
        writeTextAtomic(path, serializeRoutineLease(this.deps.pid ? { ...decision.write, pid: this.deps.pid } : decision.write))
      } catch {
        this.windowByKey.delete(key)
        return { granted: false, heldBy: { deviceId: claimant.deviceId, sameProcess: true } }
      }
      // Another process on this Mac may have written between our read and write.
      const written = parseRoutineLease(readTextOrNull(path))
      if (!isRoutineLeaseHolder(written, claimant)) {
        this.windowByKey.delete(key)
        return { granted: false, heldBy: { deviceId: written?.deviceId ?? '', expiresAt: written?.expiresAt, sameProcess: false } }
      }
    }
    this.windowByKey.set(key, windowId)
    return { granted: true }
  }

  /** Another process of this device whose process has exited no longer holds anything. */
  private unlessHolderExited(lease: RoutineLease | null, claimant: RoutineLeaseClaimant): RoutineLease | null {
    if (!lease || lease.deviceId !== claimant.deviceId || lease.holderId === claimant.holderId) return lease
    if (lease.pid === undefined || !this.deps.isProcessAlive || lease.pid === this.deps.pid) return lease
    return this.deps.isProcessAlive(lease.pid) ? lease : null
  }

  /** A window switched vault: give up its lease on that vault. */
  release(root: string, windowId: number, vaultId?: string | null, purpose: RunLeasePurpose = 'routine') {
    this.releaseKey(routineLeaseKey(root, vaultId, purpose), windowId)
  }

  private releaseKey(key: string, windowId: number) {
    if (this.windowByKey.get(key) !== windowId) return
    this.windowByKey.delete(key)
    this.expireFileLease(key)
  }

  /** A window closed: give up every lease it holds. */
  releaseWindow(windowId: number) {
    for (const [key, holder] of [...this.windowByKey]) {
      if (holder === windowId) this.releaseKey(key, windowId)
    }
  }

  /** App quit: expire every lease this process holds. */
  releaseAll() {
    for (const [key, windowId] of [...this.windowByKey]) this.releaseKey(key, windowId)
  }

  /** One lease file per vault (id, or root before stamping), named by a hash of the key. */
  private leasePath(key: string): string {
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 24)
    return join(this.deps.leaseDir(), `${hash}.json`)
  }

  private expireFileLease(key: string) {
    const path = this.leasePath(key)
    const current = parseRoutineLease(readTextOrNull(path))
    if (!current || !isRoutineLeaseHolder(current, this.claimant())) return
    try {
      writeTextAtomic(path, serializeRoutineLease(expiredRoutineLease(current, this.now())))
    } catch {
      // best-effort: the lease then simply runs out
    }
  }
}

/**
 * The device id written into lease files. The lease directory is device-local, so every
 * claimant there is this device; the one scheduler device id (src/services/routineDeviceId.ts)
 * lives in the renderer's device store and the main process keeps none of its own.
 */
export const LEASE_FILE_DEVICE_ID = 'device_local'
