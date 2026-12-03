/**
 * Cross-process advisory lock over a vault's `.git`, shared with the LAN sync helper's
 * libgit2 writes (active + passive sync) and the soak's writer. One protocol for all of
 * them: `shared/contracts/repo-write-lock/protocol.json` (SYNC-3), whose cases this side's
 * tests run, as the helper's MacRepoWriteLockTests do.
 *
 * BLOCK-until-free: this serializes desktop git writes against the LAN helper's libgit2
 * writes so the two can never both reach git's index.lock. The holder touches its owner
 * file every couple of seconds while it holds the lock (the heartbeat), and a waiter
 * reclaims the lock only when that heartbeat is old AND the owner process is gone (its pid
 * is dead or now runs a different process) — never on a timer, so a long but live LAN
 * exchange is never broken. Reclaim is claim → re-check → atomic rename to a tombstone →
 * re-check, so two waiters can't both break it, and release deletes the lock only while it
 * still names this holder.
 *
 * NOTE: non-reentrant — do not nest withRepoWriteLock for the same root.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { createExclusiveSync, removePathSync, removeTreeSync, renamePathSync, touchPathMtimeSync, writeFileAtomicSync } from './atomicWrite'
import { dirname, join } from 'node:path'
import { removeAbandonedGitLocks } from './gitIndexLockRecovery'
import { ownProcessStartSeconds, pidAlive, processStartIdentifiesPid, processStartSeconds } from './processStartTime'
import {
  formatRepoWriteLockOwner,
  parseRepoWriteLockOwner,
  repoWriteLockClaimStaleMs,
  repoWriteLockClaimSuffix,
  repoWriteLockHeartbeatMs,
  repoWriteLockIsStale,
  repoWriteLockOwnerFile,
  repoWriteLockOwnerIsAlive,
  repoWriteLockOwnerlessStaleMs,
  repoWriteLockPath,
  repoWriteLockStaleHeartbeatMs,
  repoWriteLockTombstoneSuffix,
} from './repoWriteLockRule.generated.ts'
import type { RepoWriteLockOwnerFields } from './repoWriteLockRule.generated.ts'
import { errnoCode } from '../src/domain/errors.ts'
import { boundedCache } from '../src/domain/boundedCache.ts'
import { nowDate, nowMs } from '../src/domain/dateKeys'

/** Timings, parse, format, and staleness come from the shared lock rule (SYNC-3). */
export {
  formatRepoWriteLockOwner,
  parseRepoWriteLockOwner,
  repoWriteLockHeartbeatMs,
  repoWriteLockIsStale,
  repoWriteLockOwnerlessStaleMs,
  repoWriteLockStaleHeartbeatMs,
}
export type RepoWriteLockOwner = RepoWriteLockOwnerFields

const pollMs = 50

export function repoWriteLockDir(root: string) {
  return join(root, ...repoWriteLockPath.split('/'))
}

/** One start-time answer per owner per stale-heartbeat window, so a waiter polling every 50 ms
 *  never re-reads the same owner. */
const startCache = boundedCache<number, { at: number; start: number | null }>(256) // `at` is performance.now(): monotonic
/** Acquire-loop iterations since process start. The stall test bounds this; a spin never awaits. */
let acquireAttempts = 0
export function repoWriteLockAcquireAttempts() {
  return acquireAttempts
}
export function resetRepoWriteLockAcquireAttempts() {
  acquireAttempts = 0
}

export function cachedProcessStartSeconds(pid: number, startOf: (pid: number) => number | null = processStartSeconds) {
  if (pid === process.pid) return ownProcessStartSeconds()
  const hit = startCache.get(pid)
  if (hit && performance.now() - hit.at < repoWriteLockStaleHeartbeatMs) return hit.start
  const start = startOf(pid)
  startCache.set(pid, { at: performance.now(), start })
  return start
}

/**
 * The owner process is running: its pid is alive and (when both are known) started when the
 * owner file says. A platform that cannot read a start time (win32) does not trust the pid:
 * a lapsed heartbeat is then enough to call the lock stale (WN11). Mac still counts an
 * unreadable start as alive (READ-2).
 */
export function repoWriteLockOwnerAlive(
  owner: RepoWriteLockOwner,
  startOf: (pid: number) => number | null = cachedProcessStartSeconds,
  identifiesPid = processStartIdentifiesPid(),
) {
  const alive = pidAlive(owner.pid)
  if (!alive || !identifiesPid || owner.start === null) {
    return repoWriteLockOwnerIsAlive({ pidAlive: alive, recordedStart: owner.start, actualStart: null, identifiesPid })
  }
  return repoWriteLockOwnerIsAlive({ pidAlive: true, recordedStart: owner.start, actualStart: startOf(owner.pid), identifiesPid: true })
}

type Observed = { text: string; stale: boolean }

function observe(dir: string): Observed | null {
  let lockAgeMs: number
  try {
    lockAgeMs = nowMs() - statSync(dir).mtimeMs
  } catch {
    // best-effort: a lock directory that cannot be stated is gone and the acquire retries
    return null // gone: retry the mkdir at once
  }
  const ownerPath = join(dir, repoWriteLockOwnerFile)
  let text = ''
  let heartbeatAgeMs: number | null = null
  try {
    text = readFileSync(ownerPath, 'utf8')
    heartbeatAgeMs = nowMs() - statSync(ownerPath).mtimeMs
  } catch {
    // best-effort: an unreadable owner is ownerless, and the protocol reclaims it only once the lock is old
  }
  const owner = parseRepoWriteLockOwner(text)
  // Consult the process table only once the heartbeat has lapsed.
  const lapsed = (heartbeatAgeMs ?? Number.POSITIVE_INFINITY) > repoWriteLockStaleHeartbeatMs
  const stale = repoWriteLockIsStale({
    ownerReadable: owner !== null,
    lockAgeMs,
    heartbeatAgeMs,
    ownerAlive: owner !== null && (!lapsed || repoWriteLockOwnerAlive(owner)),
  })
  return { text, stale }
}

function readText(path: string) {
  try { return readFileSync(path, 'utf8') } catch {
    // best-effort: an owner file that cannot be read does not match the lock being reclaimed
    return null
  }
}

function errorCode(error: unknown) {
  return errnoCode(error)
}

/**
 * Break a lock observed stale, if it still is: claim it exclusively, re-check the owner
 * under the claim, rename it to a tombstone (atomic), re-check the tombstone, delete it.
 * The claim is a sibling file, so it never changes the lock directory's age. Returns
 * true only when it broke the stale lock (its owner died), false when the lock went away
 * by itself or isn't stale after all.
 */
function reclaim(dir: string, observed: Observed, token: string): boolean {
  const claimPath = `${dir}${repoWriteLockClaimSuffix}`
  try {
    createExclusiveSync(claimPath)
  } catch (error) {
    // Only an existing claim is another waiter's (ENOENT: the lock's folder went away, which the
    // next create reports). Any other refusal (an unwritable folder, a full disk) never clears
    // by waiting.
    if (errorCode(error) === 'ENOENT') return false
    if (errorCode(error) !== 'EEXIST') throw new Error(`repo write lock could not be reclaimed at ${dir}: ${errorCode(error) ?? 'unknown'}`, { cause: error })
    // Another waiter is reclaiming; a claim left by a dead reclaimer is cleared after a while.
    try {
      if (nowMs() - statSync(claimPath).mtimeMs > repoWriteLockClaimStaleMs) removePathSync(claimPath)
    } catch {
      // best-effort: a claim file that is already gone is not stale
    }
    return false
  }
  try {
    const again = observe(dir)
    if (!again) return false // the lock went away
    if (again.text !== observed.text || !again.stale) return false
    const tombstone = `${dir}${repoWriteLockTombstoneSuffix}${token}`
    try {
      renamePathSync(dir, tombstone)
    } catch (error) {
      // Only a missing lock means it went away. EACCES/EPERM must reject: treating
      // every rename error as "gone" retries synchronously and spins the waiter.
      if (errorCode(error) === 'ENOENT') return false
      throw new Error(`repo write lock could not be reclaimed at ${dir}: ${errorCode(error) ?? 'unknown'}`, { cause: error })
    }
    if ((readText(join(tombstone, repoWriteLockOwnerFile)) ?? '') !== observed.text) {
      // Not the lock we saw stale (cannot happen under the claim): put it back.
      try { renamePathSync(tombstone, dir) } catch {
        // best-effort: a tombstone whose path is taken again is left for review
      }
      return false
    }
    removeTreeSync(tombstone)
    return true
  } finally {
    try { removePathSync(claimPath) } catch {
      // best-effort: a claim removed by another waiter is already gone
    }
  }
}

/** Takes the lock; resolves whether it first broke a stale lock (a dead owner's). */
async function acquire(dir: string, token: string): Promise<boolean> {
  try { mkdirSync(dirname(dir), { recursive: true }) } catch {
    // best-effort: creating the lock parent is retried by the acquire loop
  }
  let reclaimedDeadOwner = false
  for (;;) {
    acquireAttempts += 1
    try {
      mkdirSync(dir) // atomic create; throws if the directory already exists
    } catch (error) {
      const code = errorCode(error)
      // EEXIST is the lock itself. Any other failure (the vault directory is gone,
      // or it cannot be created) must reject: retrying here is synchronous, so a
      // missing parent never reaches the test timeout.
      if (code !== 'EEXIST') throw new Error(`repo write lock could not be created at ${dir}: ${code ?? 'unknown'}`, { cause: error })
      const observed = observe(dir)
      if (observed !== null && observed.stale && reclaim(dir, observed, token)) reclaimedDeadOwner = true
      // A freed lock is retried after the same backoff. Continuing at once used to
      // spin when reclaim kept reporting the lock gone.
      await new Promise((resolve) => setTimeout(resolve, pollMs))
      continue
    }
    try {
      writeFileAtomicSync(join(dir, repoWriteLockOwnerFile), formatRepoWriteLockOwner({ pid: process.pid, token, start: ownProcessStartSeconds() }), { mode: 0o644 })
      return reclaimedDeadOwner
    } catch {
      // An ownerless lock reads as stale after 5 s: never hold one.
      try { removeTreeSync(dir) } catch {
        // best-effort: an ownerless lock is removed after the owner write failed, and the acquire retries
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
  }
}

/** Delete the lock only while its owner file still names `token`. */
function release(dir: string, token: string) {
  const owner = parseRepoWriteLockOwner(readText(join(dir, repoWriteLockOwnerFile)) ?? '')
  if (owner?.token !== token) return
  const tombstone = `${dir}${repoWriteLockTombstoneSuffix}${token}`
  try {
    renamePathSync(dir, tombstone)
    removeTreeSync(tombstone)
  } catch {
    // best-effort: a lock that is already gone is released
  }
}

/**
 * Whether a live writer (another process, such as the sync helper mid-exchange, or this one)
 * holds the vault's repo write lock right now. A stale lock reads as free: the next taker
 * reclaims it (SYNC-4). Lets the write queue defer an auto commit instead of making every
 * later write wait behind a sync (electron/vaultWriteQueue.ts).
 */
export function repoWriteLockHeldByLiveWriter(root: string) {
  const observed = observe(repoWriteLockDir(root))
  return observed !== null && !observed.stale
}

/** What `withRepoWriteLock` tells its callback about this acquisition. */
export type RepoWriteLockHold = {
  /** Taking the lock broke a stale one: the Poutine writer its owner file named died while it
   *  held it, so the git locks that writer left are abandoned (electron/gitIndexLockRecovery.ts). */
  reclaimedDeadOwner: boolean
}

export async function withRepoWriteLock<T>(root: string, fn: (hold: RepoWriteLockHold) => Promise<T>): Promise<T> {
  const dir = repoWriteLockDir(root)
  const token = randomBytes(12).toString('hex')
  const hold: RepoWriteLockHold = { reclaimedDeadOwner: await acquire(dir, token) }
  const ownerPath = join(dir, repoWriteLockOwnerFile)
  const heartbeat = setInterval(() => {
    const now = nowDate()
    try { touchPathMtimeSync(ownerPath, now) } catch {
      // best-effort: a heartbeat on a lock that was released or lost is skipped
    }
  }, repoWriteLockHeartbeatMs)
  heartbeat.unref?.()
  try {
    return await fn(hold)
  } finally {
    clearInterval(heartbeat)
    release(dir, token)
  }
}

/**
 * The repo write lock plus recovery of the git lock files (`refs/**.lock`, `HEAD.lock`,
 * `index.lock`, …) a killed writer left behind — only under the lock, which proves no
 * Poutine writer is live, and only a git lock no process holds (SD4,
 * electron/gitIndexLockRecovery.ts). Every main-process autocommit
 * runs through this, so a CLI commit never races the LAN helper (SYNC-3, SYNC-4).
 */
export async function withRecoveredRepoWriteLock<T>(root: string, fn: (hold: RepoWriteLockHold) => Promise<T>): Promise<T> {
  return withRepoWriteLock(root, async (hold) => {
    await removeAbandonedGitLocks(root, hold)
    return fn(hold)
  })
}
