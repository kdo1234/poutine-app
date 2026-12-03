/**
 * Recovery for git lock files left behind when Poutine (or a git it ran) was killed
 * mid-write — the TS twin of PoutineGitCore's GitIndexLockRecovery.
 *
 * - `removeAbandonedGitLocks`: every `.lock` under `.git/refs/` (e.g. `refs/heads/main.lock`
 *   from a killed commit), `HEAD.lock`, `packed-refs.lock` and `index.lock`, past a short
 *   grace AND with evidence that its writer is gone (SD4). Call ONLY while holding the repo
 *   write lock (`withRepoWriteLock`, shared with the LAN helper): it proves no Poutine writer
 *   is live, but not that no other git is (a terminal's or an editor's `git add`, `gc`,
 *   `rebase` in the vault). Without this a leftover `main.lock` failed every later commit
 *   ("cannot lock ref") forever.
 * - `recoverInterruptedGitInit`: a `.git` a killed `git init` left half made. Only under
 *   `withRepoWriteLock`.
 */
import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { removePathIfPresent } from './atomicWrite'
import { gitLockIsAbandoned } from './gitLockAbandoned.generated.ts'
import { scanOpenFiles, type OpenFileScan } from './openFileHolders'
import { nowMs } from '../src/domain/dateKeys'

/** A git lock younger than this may belong to a live git outside the write lock (a `git
 *  status` refreshing the index); git holds one for milliseconds. Same as the helper's. */
const abandonedGitLockGraceMs = 2_000

export type GitLockSweepOptions = {
  graceMs?: number
  now?: number
  /** The repo write lock this sweep runs under was just reclaimed from a dead owner: the
   *  Poutine writer recorded in `.poutine/sync/.writer.lock/owner` died mid-write. */
  reclaimedDeadOwner?: boolean
  /** One walk of every process (electron/openFileHolders.ts): who has each lock open and which
   *  live gits may be working in the repository; null when unknown. */
  scan?: (locks: string[], repo: string) => Promise<OpenFileScan | null>
}

/** What a sweep did: the locks it removed and the ones past the grace it left in place. */
export type GitLockSweep = { removed: string[]; kept: string[] }

async function refLockFiles(dir: string): Promise<string[]> {
  // `readdir` follows a directory symlink. A `.git/refs` link must not be walked,
  // or this sweep deletes lock files outside the vault.
  // best-effort: a path that cannot be stated is not walked
  const info = await lstat(dir).catch(() => null)
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    // best-effort: a ref directory that cannot be listed has no lock to sweep
    return []
  }
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return refLockFiles(path)
    return entry.isFile() && entry.name.endsWith('.lock') ? [path] : []
  }))
  return nested.flat()
}

function isAbandoned(scan: OpenFileScan | null, lock: string, mtimeMs: number, reclaimedDeadOwner: boolean) {
  return gitLockIsAbandoned({
    scanMissing: scan === null,
    holders: scan?.holders[lock],
    gitStarts: scan?.repoGits.map((git) => git.startSeconds) ?? [],
    writtenSeconds: Math.floor(mtimeMs / 1000),
    nilScanRemoves: reclaimedDeadOwner,
  })
}

/**
 * Removes the ref, HEAD, packed-refs and index lock files a killed writer left. Only under
 * `withRepoWriteLock`. A lock is removed only when it is older than `graceMs` and there is
 * evidence its writer is gone (SD4), from one walk of every process for all the candidates:
 * - no process has it open (git keeps a lock open while it writes it), and no live git that
 *   started before the lock was written may be working in the repository (git closes a ref lock
 *   once written and renames it only when its transaction commits; another user's git counts), or
 * - this platform can't tell (the scan answers null), and the repo write lock was just reclaimed
 *   from a dead Poutine owner (`reclaimedDeadOwner`).
 * Any other lock is kept: the git that holds it finishes and removes it, and until then a
 * commit that needs it fails and the write queue retries it (SD3, `VaultCommitHealth`).
 */
export async function removeAbandonedGitLocks(root: string, options: GitLockSweepOptions = {}): Promise<GitLockSweep> {
  const git = join(root, '.git')
  const candidates = [
    ...['HEAD.lock', 'packed-refs.lock', 'index.lock'].map((name) => join(git, name)),
    ...await refLockFiles(join(git, 'refs')),
  ]
  const now = options.now ?? nowMs()
  const graceMs = options.graceMs ?? abandonedGitLockGraceMs
  const aged = (await Promise.all(candidates.map(async (lock) => {
    // best-effort: a lock that cannot be stated is not swept
    const info = await stat(lock).catch(() => null)
    return info?.isFile() && now - info.mtimeMs > graceMs ? [{ lock, mtimeMs: info.mtimeMs }] : []
  }))).flat()
  const sweep: GitLockSweep = { removed: [], kept: [] }
  if (aged.length === 0) return sweep
  const locks = aged.map(({ lock }) => lock)
  const scanWith = options.scan ?? scanOpenFiles
  let scan = await scanWith(locks, root)
  // One more default walk when the first answer is unknown. A caller-supplied scan is not retried:
  // a platform that cannot tell passes null and the lock stays.
  if (scan === null && options.scan === undefined) scan = await scanOpenFiles(locks, root)
  const failures: { lock: string; error: unknown }[] = []
  for (const { lock, mtimeMs } of aged) {
    if (!isAbandoned(scan, lock, mtimeMs, options.reclaimedDeadOwner === true)) {
      sweep.kept.push(lock)
      continue
    }
    try {
      await removePathIfPresent(lock)
      sweep.removed.push(lock)
    } catch (error) {
      // An abandoned lock git cannot lock around is a real failure (permission, I/O), not an outcome
      // to hide: every later commit would fail "cannot lock ref". The rest are still tried first.
      failures.push({ lock, error })
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures.map(({ error }) => error), `could not remove the abandoned git lock ${failures.map(({ lock }) => lock).join(', ')}`)
  }
  return sweep
}

async function isDirectory(path: string) {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    // best-effort: a path that cannot be stated is not a directory
    return false
  }
}

async function isFile(path: string) {
  try {
    return (await stat(path)).isFile()
  } catch {
    // best-effort: a path that cannot be stated is not a file
    return false
  }
}

/**
 * True when `root/.git` is a directory a killed `git init` left half made: it lacks one of
 * what makes a directory a repository to git (`HEAD`, `objects/`, `refs/`), so every git call
 * in the vault fails with "not a git repository" while the `.git` it finds keeps a fresh init
 * from running. Clears the `config.lock` that init may have held, so the caller can run
 * `git init` again, which completes the directory and keeps what is there. False for a
 * complete repository, no `.git`, or a `.git` file (a linked worktree). Only under
 * `withRepoWriteLock` (it proves no Poutine git is running there).
 */
export async function recoverInterruptedGitInit(root: string): Promise<boolean> {
  const git = join(root, '.git')
  if (!await isDirectory(git)) return false
  const complete = await isFile(join(git, 'HEAD')) && await isDirectory(join(git, 'objects')) && await isDirectory(join(git, 'refs'))
  if (complete) return false
  await removePathIfPresent(join(git, 'config.lock'))
  return true
}
