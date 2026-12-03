/**
 * Vault-open lock: only ONE app instance should MANAGE a vault (file-watch + git
 * snapshot/commit + reindex). Two instances on the same vault race the .git and the
 * SQLite index and double-drive LAN sync. An instance claims a vault by writing its pid
 * and its process start time to `.poutine/instance-owner.json`. A claim is stale, and
 * reclaimed, when its pid is gone or now belongs to a process that started later, as a
 * pid reused after a reboot does (SYNC-4). An owner whose start time can't be read on a
 * platform that can identify pids counts as alive (READ-2). win32 cannot identify a pid, so
 * a fresh heartbeat holds the claim and a stale one can be reclaimed (WN11).
 */
import { readFileSync, statSync } from 'node:fs'
import { errnoCode } from '../src/domain/errors'
import { logElectronError } from './logger'
import { createExclusiveSync, ensureDirectoryInsideVault, removePathSync, touchPathMtimeSync, writeFileAtomicSync } from './atomicWrite'
import { join } from 'node:path'
import { processStartIdentifiesPid, processStartSeconds } from './processStartTime'
import { mayRetry, type BackoffPolicy } from '../src/domain/backoff'
import { repoWriteLockHeartbeatMs, repoWriteLockStaleHeartbeatMs } from './repoWriteLock'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'

/** A claim gate left by a claimer that died is removed and the claim tried again, twice at most, at once. */
const claimRetry: BackoffPolicy = { retries: 2, baseMs: 0 }

export type VaultInstanceLockRecord = { pid?: number; startedAt?: string; processStartedAt?: string }

export type VaultInstanceLockDeps = {
  pid: number
  now: () => Date
  /** When this process started. */
  processStartedAt: () => Date
  /** Whether a process with this pid exists. */
  pidAlive: (pid: number) => boolean
  /** When the process with this pid started, or null when it can't be read. */
  processStartTime: (pid: number) => Date | null
  /**
   * False on win32, where a pid is not identified by a start time (WN11).
   * Default: the platform can (Mac, Linux).
   */
  startIdentifiesPid?: boolean
  /** Test seam. Production uses an unref'd interval at the repo-lock heartbeat. */
  scheduleHeartbeat?: (beat: () => void, intervalMs: number) => () => void
}

/** Kernel start times have second resolution; the recorded and the read value may straddle one. */
const startTimeToleranceMs = 2_000

/** The kernel start of `pid` (electron/processStartTime.ts, the one owner; no `ps`), or null (win32). */
export function defaultProcessStartTime(pid: number): Date | null {
  const seconds = processStartSeconds(pid)
  return seconds === null ? null : new Date(seconds * 1000)
}

export function vaultInstanceLockPath(root: string) {
  return join(root, '.poutine', 'instance-owner.json')
}

/** Held only while `claim` publishes the owner file, so two claimers cannot both write it. */
export function vaultInstanceClaimGatePath(root: string) {
  return join(root, '.poutine', 'instance-owner.claim')
}

/**
 * An empty gate younger than this may belong to a claimer between creating it and writing
 * its pid. Older than this, with no live pid, it is crash residue (SYNC-4).
 */
const claimGateFreshMs = 2_000

/** A missing lock file is no lock. Any other read or parse error is logged and still no lock. */
function absentLock(event: string, error: unknown): null {
  if (errnoCode(error) !== 'ENOENT') logElectronError(event, error)
  return null
}

/** The pid written into the gate, or null when the gate is empty or not a claim record. */
function readClaimGate(path: string): VaultInstanceLockRecord | null {
  try {
    const text = readFileSync(path, 'utf8').trim()
    if (!text) return null
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    if (typeof record.pid !== 'number' || !Number.isInteger(record.pid)) return null
    return {
      pid: record.pid,
      ...(typeof record.processStartedAt === 'string' ? { processStartedAt: record.processStartedAt } : {}),
    }
  } catch (error) {
    return absentLock('vault_instance_lock.claim_gate_unreadable', error)
  }
}

export function readVaultInstanceLock(root: string): VaultInstanceLockRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(vaultInstanceLockPath(root), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    return {
      ...(typeof record.pid === 'number' ? { pid: record.pid } : {}),
      ...(typeof record.startedAt === 'string' ? { startedAt: record.startedAt } : {}),
      ...(typeof record.processStartedAt === 'string' ? { processStartedAt: record.processStartedAt } : {}),
    }
  } catch (error) {
    return absentLock('vault_instance_lock.read_failed', error)
  }
}

function defaultScheduleHeartbeat(beat: () => void, intervalMs: number): () => void {
  const timer = setInterval(beat, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}

export function createVaultInstanceLocks(deps: VaultInstanceLockDeps) {
  /** Owned vaults by folder, each with the spelling it was claimed as: Windows spells one folder two ways (PORT-1). */
  const owned = new Map<string, string>()
  const keyOf = (root: string) => canonicalVaultRoot(root) || root
  const identifies = deps.startIdentifiesPid ?? processStartIdentifiesPid()
  const scheduleHeartbeat = deps.scheduleHeartbeat ?? defaultScheduleHeartbeat
  const stopHeartbeat = new Map<string, () => void>()

  function heartbeatFresh(path: string, maxAgeMs: number): boolean {
    try {
      return deps.now().getTime() - statSync(path).mtimeMs <= maxAgeMs
    } catch {
      // best-effort: a lock file that cannot be stated is not a fresh heartbeat
      return false
    }
  }

  function heldByAnother(existing: VaultInstanceLockRecord | null, path: string, maxAgeMs: number): existing is VaultInstanceLockRecord & { pid: number } {
    if (!existing || typeof existing.pid !== 'number' || existing.pid === deps.pid || !deps.pidAlive(existing.pid)) return false
    if (!identifies) return heartbeatFresh(path, maxAgeMs)
    const started = deps.processStartTime(existing.pid)
    if (!started) return true
    // The owner's recorded start time: a process with this pid that started at another
    // time is a different process (a pid reused after a reboot).
    const recorded = Date.parse(existing.processStartedAt ?? '')
    if (Number.isNaN(recorded)) return true
    return Math.abs(started.getTime() - recorded) <= startTimeToleranceMs
  }

  function startHeartbeat(root: string) {
    if (identifies || stopHeartbeat.has(keyOf(root))) return
    const path = vaultInstanceLockPath(root)
    const stop = scheduleHeartbeat(() => {
      if (!owned.has(keyOf(root))) return
      try { touchPathMtimeSync(path, deps.now()) } catch {
        // best-effort: a heartbeat on a lock that was released or whose path is gone is skipped
      }
    }, repoWriteLockHeartbeatMs)
    stopHeartbeat.set(keyOf(root), stop)
  }

  function clearHeartbeat(root: string) {
    stopHeartbeat.get(keyOf(root))?.()
    stopHeartbeat.delete(keyOf(root))
  }

  /** This process published the owner file and has not released it. */
  function owns(root: string) {
    return owned.has(keyOf(root))
  }

  /**
   * `{ ok: true }` when this process now owns the vault, or the pid of a still-alive
   * instance that holds it. A claim that cannot publish the owner file does not own
   * the vault: two instances must not both manage it (check-then-write is not a lock).
   */
  function claim(root: string, attempt = 0): { ok: true } | { ok: false; ownerPid: number } {
    const existing = readVaultInstanceLock(root)
    const ownerPath = vaultInstanceLockPath(root)
    if (heldByAnother(existing, ownerPath, repoWriteLockStaleHeartbeatMs)) return { ok: false, ownerPid: existing.pid }
    try {
      ensureDirectoryInsideVault(root, '.poutine')
    } catch {
      return { ok: false, ownerPid: 0 }
    }
    const gate = vaultInstanceClaimGatePath(root)
    try {
      createExclusiveSync(gate, JSON.stringify({ pid: deps.pid, processStartedAt: deps.processStartedAt().toISOString() }))
    } catch (error) {
      if (errnoCode(error) !== 'EEXIST') return { ok: false, ownerPid: 0 }
      const winner = readVaultInstanceLock(root)
      if (heldByAnother(winner, ownerPath, repoWriteLockStaleHeartbeatMs)) return { ok: false, ownerPid: winner.pid }
      if (winner?.pid === deps.pid) {
        owned.set(keyOf(root), root)
        startHeartbeat(root)
        return { ok: true }
      }
      // The gate is the critical section, not residue, while its claimer is still publishing.
      // Unlinking it here let a second process publish too, so both instances owned the vault.
      const gateClaim = readClaimGate(gate)
      if (gateClaim && heldByAnother(gateClaim, gate, claimGateFreshMs)) return { ok: false, ownerPid: gateClaim.pid ?? 0 }
      let gateIsFresh = false
      try {
        gateIsFresh = deps.now().getTime() - statSync(gate).mtimeMs < claimGateFreshMs
      } catch {
        // best-effort: the gate went away between the exclusive-create failure and this check.
      }
      if (!gateClaim && gateIsFresh) return { ok: false, ownerPid: 0 }
      // A claimer that died left the gate. One retry, after it is gone.
      if (!mayRetry(claimRetry, attempt)) return { ok: false, ownerPid: winner?.pid ?? 0 }
      try { removePathSync(gate) } catch { return { ok: false, ownerPid: winner?.pid ?? 0 } }
      return claim(root, attempt + 1)
    }
    try {
      const current = readVaultInstanceLock(root)
      if (heldByAnother(current, ownerPath, repoWriteLockStaleHeartbeatMs)) return { ok: false, ownerPid: current.pid }
      const record = { pid: deps.pid, startedAt: deps.now().toISOString(), processStartedAt: deps.processStartedAt().toISOString() }
      writeFileAtomicSync(vaultInstanceLockPath(root), JSON.stringify(record), { mode: 0o644 })
      const published = readVaultInstanceLock(root)
      if (published?.pid !== deps.pid) return { ok: false, ownerPid: published?.pid ?? 0 }
      owned.set(keyOf(root), root)
      startHeartbeat(root)
      return { ok: true }
    } catch {
      return { ok: false, ownerPid: 0 }
    } finally {
      // Only the gate this process published. A failed exclusive create returned above, and a
      // gate another claimer has since put here must stay (it is their critical section).
      if (readClaimGate(gate)?.pid === deps.pid) {
        try { removePathSync(gate) } catch {
          // best-effort: a claim gate this process published is removed, and the next claim reclaims one a crash left
        }
      }
    }
  }

  function release(root: string) {
    if (!owned.has(keyOf(root))) return
    clearHeartbeat(root)
    const existing = readVaultInstanceLock(root)
    if (existing && existing.pid === deps.pid) {
      try { removePathSync(vaultInstanceLockPath(root)) } catch {
        // best-effort: releasing the instance lock file this process owns
      }
      try { removePathSync(vaultInstanceClaimGatePath(root)) } catch {
        // best-effort: releasing the claim gate this process owns
      }
    }
    owned.delete(keyOf(root))
  }

  function releaseAll() {
    for (const root of [...owned.values()]) release(root)
  }

  return { claim, owns, release, releaseAll }
}
