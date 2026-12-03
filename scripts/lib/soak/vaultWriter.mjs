// The soak's stand-in for the desktop app's vault writes: saves a file and commits it
// with the git CLI under the same cross-process repo write lock Electron and the LAN
// helper share — the protocol in shared/contracts/repo-write-lock/protocol.json (SYNC-3):
// atomic mkdir of <repo>/.poutine/sync/.writer.lock, an owner file naming pid, token and
// process start, a heartbeat while held, reclaim only when the heartbeat is old AND the owner
// process is gone (claim → re-check → rename to a tombstone → re-check), release only while
// the owner file still names us (electron/repoWriteLock.ts, MacRepoWriteLock.swift) — so the
// soak never races the helper's libgit2 writes in a way the real app could not.
import { execFile } from 'node:child_process'
import { gitBin } from '../gitBin.mjs'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createExclusiveSync, renamePathSync, writeFileAtomicSync } from '../../../electron/atomicWrite.ts'
import { processStartIdentifiesPid, processStartSeconds } from '../../../electron/processStartTime.ts'
import {
  formatRepoWriteLockOwner,
  parseRepoWriteLockOwner,
  repoWriteLockClaimStaleMs,
  repoWriteLockClaimSuffix,
  repoWriteLockHeartbeatMs,
  repoWriteLockIsStale,
  repoWriteLockOwnerFile,
  repoWriteLockOwnerIsAlive,
  repoWriteLockPath,
  repoWriteLockStaleHeartbeatMs,
  repoWriteLockTombstoneSuffix,
} from '../../../electron/repoWriteLockRule.generated.ts'

const protocol = JSON.parse(readFileSync(join(import.meta.dirname, '../../../shared/contracts/repo-write-lock/protocol.json'), 'utf8'))
export const repoWriteLockProtocol = protocol

export const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Poutine Soak',
  GIT_AUTHOR_EMAIL: 'soak@poutine.invalid',
  GIT_COMMITTER_NAME: 'Poutine Soak',
  GIT_COMMITTER_EMAIL: 'soak@poutine.invalid',
  GIT_TERMINAL_PROMPT: '0',
}

/** Run git in `cwd`; resolves { code, stdout, stderr } (never rejects). */
export function git(cwd, args, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    execFile(gitBin, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: gitEnv, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

export async function gitOk(cwd, args, options) {
  const result = await git(cwd, args, options)
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.stderr.trim() || result.stdout.trim()}`)
  return result.stdout
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

export function writeLockDir(repo) { return join(repo, ...repoWriteLockPath.split('/')) }

/** The owner file's `key=value` lines; null unless it names a positive pid and a token. */
export function parseLockOwner(text) {
  return parseRepoWriteLockOwner(String(text))
}

export function lockIsStale(input) {
  return repoWriteLockIsStale(input)
}

let ownStart
function ownerAlive(owner) {
  const alive = pidAlive(owner.pid)
  const identifiesPid = processStartIdentifiesPid()
  if (!alive || !identifiesPid || owner.start === null) {
    return repoWriteLockOwnerIsAlive({ pidAlive: alive, recordedStart: owner.start, actualStart: null, identifiesPid })
  }
  return repoWriteLockOwnerIsAlive({ pidAlive: true, recordedStart: owner.start, actualStart: processStartSeconds(owner.pid), identifiesPid: true })
}

function readTextAt(path) {
  try { return readFileSync(path, 'utf8') } catch {
    // best-effort: a missing file reads as absent
    return null
  }
}

function observeLock(dir) {
  let lockAgeMs
  try { lockAgeMs = Date.now() - statSync(dir).mtimeMs } catch {
    // best-effort: a lock directory that cannot be stated is not held
    return null
  }
  const ownerPath = join(dir, repoWriteLockOwnerFile)
  const text = readTextAt(ownerPath) ?? ''
  let heartbeatAgeMs = null
  try { heartbeatAgeMs = Date.now() - statSync(ownerPath).mtimeMs } catch {
    // best-effort: an owner file that cannot be stated has no heartbeat
  }
  const owner = parseLockOwner(text)
  const lapsed = (heartbeatAgeMs ?? Number.POSITIVE_INFINITY) > repoWriteLockStaleHeartbeatMs
  return { text, stale: lockIsStale({ ownerReadable: owner !== null, lockAgeMs, heartbeatAgeMs, ownerAlive: owner !== null && (!lapsed || ownerAlive(owner)) }) }
}

function reclaimLock(dir, observed, token) {
  const claimPath = `${dir}${repoWriteLockClaimSuffix}`
  try {
    createExclusiveSync(claimPath)
  } catch {
    try { if (Date.now() - statSync(claimPath).mtimeMs > repoWriteLockClaimStaleMs) unlinkSync(claimPath) } catch {
      // best-effort: a claim file already removed is gone
    }
    return false
  }
  try {
    const again = observeLock(dir)
    if (!again) return true
    if (again.text !== observed.text || !again.stale) return false
    const tombstone = `${dir}${repoWriteLockTombstoneSuffix}${token}`
    try { renamePathSync(dir, tombstone) } catch {
      // best-effort: a tombstone rename that fails retries the lock
      return true
    }
    if ((readTextAt(join(tombstone, repoWriteLockOwnerFile)) ?? '') !== observed.text) {
      try { renamePathSync(tombstone, dir) } catch {
        // best-effort: a tombstone that cannot be restored stays for review
      }
      return false
    }
    rmSync(tombstone, { recursive: true, force: true })
    return true
  } finally {
    try { unlinkSync(claimPath) } catch {
      // best-effort: a claim file already removed is gone
    }
  }
}

/**
 * Hold the repo write lock around `fn`. Waits while a live owner holds it; gives up
 * after `timeoutMs` (the caller records a stuck-lock finding instead of breaking it).
 */
export async function withRepoWriteLock(repo, fn, { timeoutMs = 180_000 } = {}) {
  const dir = writeLockDir(repo)
  mkdirSync(dirname(dir), { recursive: true })
  const token = randomBytes(12).toString('hex')
  if (ownStart === undefined) ownStart = processStartSeconds(process.pid)
  const startedAt = Date.now()
  for (;;) {
    try {
      mkdirSync(dir)
    } catch {
      const observed = observeLock(dir)
      if (observed === null) continue
      if (observed.stale && reclaimLock(dir, observed, token)) continue
      if (Date.now() - startedAt > timeoutMs) {
        const error = new Error(`repo write lock in ${repo} held for more than ${Math.round(timeoutMs / 1000)} s`)
        error.code = 'LOCK_TIMEOUT'
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
      continue
    }
    try {
      writeFileAtomicSync(join(dir, repoWriteLockOwnerFile), formatRepoWriteLockOwner({ pid: process.pid, token, start: ownStart }), { mode: 0o644 })
      break
    } catch {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const ownerPath = join(dir, repoWriteLockOwnerFile)
  const heartbeat = setInterval(() => {
    const now = new Date()
    try { utimesSync(ownerPath, now, now) } catch {
      // best-effort: a lock released during the heartbeat is already gone
    }
  }, repoWriteLockHeartbeatMs)
  heartbeat.unref?.()
  try {
    return await fn()
  } finally {
    clearInterval(heartbeat)
    if (parseLockOwner(readTextAt(ownerPath) ?? '')?.token === token) {
      const tombstone = `${dir}${repoWriteLockTombstoneSuffix}${token}`
      try { renamePathSync(dir, tombstone); rmSync(tombstone, { recursive: true, force: true }) } catch {
        // best-effort: a lock directory already removed is gone
      }
    }
  }
}

export function readText(repo, path) {
  try { return readFileSync(join(repo, path), 'utf8') } catch {
    // best-effort: a missing file reads as absent
    return null
  }
}

export function writeText(repo, path, content) {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileAtomicSync(join(repo, path), content, { mode: 0o644 })
}

/**
 * Save `files` ({ path: content | null }, null deletes) and, unless `commit` is false,
 * commit exactly those paths. Resolves once the save (and commit) is durable — the
 * point the soak counts the write as acknowledged.
 */
export async function saveAndCommit(repo, files, { message, commit = true, lockTimeoutMs } = {}) {
  return withRepoWriteLock(repo, async () => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) rmSync(join(repo, path), { force: true })
      else writeText(repo, path, content)
    }
    if (!commit) return { committed: false }
    const paths = Object.keys(files)
    await gitOk(repo, ['add', '-A', '--', ...paths])
    const staged = await git(repo, ['diff', '--cached', '--quiet'])
    if (staged.code === 0) return { committed: false, noop: true }
    // Like the app's per-save commit (electron/main.ts commitWorkspaceFiles): only these paths.
    await gitOk(repo, ['commit', '-q', '-m', message ?? `soak: ${paths.join(', ')}`, '--', ...paths])
    return { committed: true }
  }, { timeoutMs: lockTimeoutMs })
}

/** Read-modify-write of one file under the lock: `update(current|null) → next|null|undefined`. */
export async function updateAndCommit(repo, path, update, { message, commit = true, lockTimeoutMs } = {}) {
  return withRepoWriteLock(repo, async () => {
    const current = readText(repo, path)
    const next = update(current)
    if (next === undefined) return { skipped: true, current }
    if (next === null) rmSync(join(repo, path), { force: true })
    else writeText(repo, path, next)
    if (!commit) return { committed: false, current, next }
    await gitOk(repo, ['add', '-A', '--', path])
    const staged = await git(repo, ['diff', '--cached', '--quiet'])
    if (staged.code === 0) return { committed: false, noop: true, current, next }
    await gitOk(repo, ['commit', '-q', '-m', message ?? `soak: ${path}`, '--', path])
    return { committed: true, current, next }
  }, { timeoutMs: lockTimeoutMs })
}

export function repoLeftovers(repo) {
  return ['.git/MERGE_HEAD', '.git/index.lock', '.git/REBASE_HEAD', '.poutine/sync/.writer.lock']
    .filter((path) => existsSync(join(repo, path)))
}
