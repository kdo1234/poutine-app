import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { itUnlessMissing } from '../src/test/skipPolicy'
import { hardenedGitEnv } from './gitCommand'
import { recoverInterruptedGitInit, removeAbandonedGitLocks, type GitLockSweepOptions } from './gitIndexLockRecovery'
import { scanOpenFiles } from './openFileHolders'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

let root = ''
const git = (...args: string[]) => spawnSync('/usr/bin/git', ['-c', 'user.name=T', '-c', 'user.email=t@l', ...args], { cwd: root, encoding: 'utf8', env: hardenedGitEnv(process.env) })

beforeEach(() => {
  root = temp.make('poutine-index-lock-')
  git('init', '-q')
  writeFileSync(join(root, 'a.md'), 'a\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/**
 * The real walk of every process for who has each lock open, with the live-git list left out.
 * That list covers every git this user runs, not only this test's: a git another test left
 * running in a directory it already deleted (its working directory unreadable, so it counts as
 * possibly working here) keeps the lock, and how long such a git lives depends on load. Whether a
 * git may be working in the vault is tested on its own (openFileHolders.test.ts, repo-git-cases);
 * these tests are about the open lock file, read from the real process state.
 */
const holdersOnly: NonNullable<GitLockSweepOptions['scan']> = async (locks, repo) => {
  const scan = await scanOpenFiles(locks, repo)
  return scan && { ...scan, repoGits: [] }
}

/** A lock at `.git/<relative>` whose mtime is past the sweep's grace. */
function oldLock(relative: string) {
  const lock = join(root, '.git', relative)
  writeFileSync(lock, '')
  const tenSecondsAgo = new Date(Date.now() - 10_000)
  utimesSync(lock, tenSecondsAgo, tenSecondsAgo)
  return lock
}

describe('ref and index locks a killed writer left, swept under the repo write lock (chaos)', () => {
  it('a leftover refs/heads/main.lock blocks every commit until the sweep removes it; a fresh one is left alone', async () => {
    expect(git('add', 'a.md').status).toBe(0)
    expect(git('commit', '-q', '-m', 'first').status).toBe(0)
    const branch = git('symbolic-ref', '--short', 'HEAD').stdout.trim()
    const locks = [join(root, '.git', 'refs', 'heads', `${branch}.lock`), join(root, '.git', 'HEAD.lock'), join(root, '.git', 'packed-refs.lock'), join(root, '.git', 'index.lock')]
    mkdirSync(join(root, '.git', 'refs', 'heads'), { recursive: true })
    for (const lock of locks) writeFileSync(lock, '')
    writeFileSync(join(root, 'a.md'), 'a changed\n')
    expect(git('commit', '-q', '-am', 'blocked').status).not.toBe(0)

    // Fresh (a live git may hold it for milliseconds): untouched.
    expect(await removeAbandonedGitLocks(root, { scan: holdersOnly })).toEqual({ removed: [], kept: [] })
    expect(locks.every((lock) => existsSync(lock))).toBe(true)

    const tenSecondsAgo = new Date(Date.now() - 10_000)
    for (const lock of locks) utimesSync(lock, tenSecondsAgo, tenSecondsAgo)
    // No process has them open: abandoned.
    expect((await removeAbandonedGitLocks(root, { scan: holdersOnly })).removed.sort()).toEqual([...locks].sort())
    expect(git('commit', '-q', '-am', 'after recovery').status).toBe(0)
    expect(git('log', '-1', '--format=%s').stdout.trim()).toBe('after recovery')
  })

  itUnlessMissing(process.platform === 'win32' && 'needs POSIX directory permissions (not Windows)')('throws when an abandoned lock cannot be removed, after removing the others (R14)', async () => {
    mkdirSync(join(root, '.git', 'refs', 'heads'), { recursive: true })
    const stuck = oldLock('refs/heads/stuck.lock')
    const removable = oldLock('index.lock')
    chmodSync(dirname(stuck), 0o555)
    try {
      await expect(removeAbandonedGitLocks(root, { scan: holdersOnly })).rejects.toThrow(/stuck\.lock/u)
    } finally {
      chmodSync(dirname(stuck), 0o755)
    }
    expect(existsSync(removable)).toBe(false)
    expect(existsSync(stuck)).toBe(true)
  })

  // SD4: an external git (a terminal's `git add` of large files, `gc`, `repack`) keeps its lock
  // open while it writes. Deleting it lets two writers write the index or a ref at once.
  itUnlessMissing(process.platform === 'win32' && 'needs POSIX open-file locks (not Windows)')('keeps a lock a live process holds open past the grace, and removes it once that process lets go', async () => {
    const lock = oldLock('index.lock')
    const fd = openSync(lock, 'r+')
    try {
      expect(await removeAbandonedGitLocks(root, { scan: holdersOnly })).toEqual({ removed: [], kept: [lock] })
      expect(existsSync(lock)).toBe(true)
      expect(git('add', 'a.md').stderr).toMatch(/index\.lock/u)
    } finally {
      closeSync(fd)
    }
    expect(await removeAbandonedGitLocks(root, { scan: holdersOnly })).toEqual({ removed: [lock], kept: [] })
    expect(git('add', 'a.md').status).toBe(0)
  })

  // A `git update-ref --stdin` transaction writes refs/heads/<branch>.lock at `prepare`, closes it
  // and renames it only at `commit`: past the grace, no process has it open, yet a live git
  // will still rename it. Sweeping it lets the next commit write its own lock and the waiting
  // git rename that over the branch (or fail its own update): a lost commit.
  itUnlessMissing(process.platform !== 'darwin' && process.platform !== 'linux' && 'needs macOS or Linux').each([
    { name: 'from the vault (its working directory)', fromVault: true },
    { name: 'from elsewhere, naming the vault on its command line', fromVault: false },
  ])('keeps a ref lock a live git closed but has not renamed yet, $name', async ({ fromVault }) => {
    expect(git('add', 'a.md').status).toBe(0)
    expect(git('commit', '-q', '-m', 'first').status).toBe(0)
    const branch = git('symbolic-ref', '--short', 'HEAD').stdout.trim()
    const first = git('rev-parse', 'HEAD').stdout.trim()
    writeFileSync(join(root, 'a.md'), 'a changed\n')
    expect(git('commit', '-q', '-am', 'second').status).toBe(0)
    const second = git('rev-parse', 'HEAD').stdout.trim()
    expect(git('update-ref', `refs/heads/${branch}`, first).status).toBe(0)

    const args = fromVault ? ['update-ref', '--stdin'] : ['--git-dir', join(root, '.git'), 'update-ref', '--stdin']
    const transaction = spawn('/usr/bin/git', args, { cwd: fromVault ? root : tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], env: hardenedGitEnv(process.env) })
    const replies: string[] = []
    transaction.stdout.on('data', (chunk: Buffer) => replies.push(chunk.toString('utf8')))
    const exited = new Promise<number | null>((resolve) => transaction.on('exit', resolve))
    try {
      transaction.stdin.write(`start\nupdate refs/heads/${branch} ${second} ${first}\nprepare\n`)
      for (let tries = 0; tries < 100 && !replies.join('').includes('prepare: ok'); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20))
      const lock = join(root, '.git', 'refs', 'heads', `${branch}.lock`)
      expect(existsSync(lock)).toBe(true)

      // git also locks HEAD, whose reflog the branch update writes.
      expect(await removeAbandonedGitLocks(root, { now: Date.now() + 10_000 })).toEqual({ removed: [], kept: [join(root, '.git', 'HEAD.lock'), lock] })
      transaction.stdin.end('commit\n')
      expect(await exited).toBe(0)
      expect(git('rev-parse', branch).stdout.trim()).toBe(second)
    } finally {
      transaction.kill()
    }
  })

  it.each([
    { name: 'keeps a lock when the platform cannot tell who holds it (win32)', reclaimedDeadOwner: false, scan: null, removed: false },
    { name: 'removes it then only when the repo write lock was reclaimed from a dead Poutine owner', reclaimedDeadOwner: true, scan: null, removed: true },
    { name: 'keeps a held lock even after a dead owner\'s write lock was reclaimed', reclaimedDeadOwner: true, scan: { holders: [4242] }, removed: false },
    { name: 'keeps a lock nobody has open while a git that started before it was written works in the vault', reclaimedDeadOwner: true, scan: { holders: [], gitStartedAfterLock: -60 }, removed: false },
    { name: 'keeps it while a vault git whose start is unknown runs', reclaimedDeadOwner: false, scan: { holders: [], gitStartedAfterLock: null }, removed: false },
    { name: 'removes it while only gits that started after it was written run in the vault', reclaimedDeadOwner: false, scan: { holders: [], gitStartedAfterLock: 5 }, removed: true },
  ])('$name', async ({ reclaimedDeadOwner, scan, removed }: { reclaimedDeadOwner: boolean; scan: { holders: number[]; gitStartedAfterLock?: number | null } | null; removed: boolean }) => {
    const lock = oldLock('HEAD.lock')
    const written = Math.floor(statSync(lock).mtimeMs / 1000)
    const repoGits = scan?.gitStartedAfterLock === undefined ? [] : [{ pid: 4242, startSeconds: scan.gitStartedAfterLock === null ? null : written + scan.gitStartedAfterLock }]
    const sweep = await removeAbandonedGitLocks(root, { reclaimedDeadOwner, scan: () => Promise.resolve(scan && { holders: { [lock]: scan.holders }, repoGits }) })
    expect(sweep).toEqual(removed ? { removed: [lock], kept: [] } : { removed: [], kept: [lock] })
    expect(existsSync(lock)).toBe(!removed)
  })

  it('is a no-op without a repository', async () => {
    expect(await removeAbandonedGitLocks(join(root, 'missing'))).toEqual({ removed: [], kept: [] })
  })

  it('does not follow a refs symlink and delete an outside lock', async () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    const secretLock = join(outside, 'secret.lock')
    writeFileSync(secretLock, '')
    const old = new Date(Date.now() - 60_000)
    utimesSync(secretLock, old, old)
    rmSync(join(root, '.git', 'refs'), { recursive: true })
    symlinkSync(outside, join(root, '.git', 'refs'))
    expect(await removeAbandonedGitLocks(root, { scan: holdersOnly })).toEqual({ removed: [], kept: [] })
    expect(existsSync(secretLock)).toBe(true)
  })
})

describe('a .git a killed first `git init` left half made (chaos)', () => {
  it('reads as interrupted, so init runs again and the vault commits; a complete repository is left alone', async () => {
    expect(await recoverInterruptedGitInit(root)).toBe(false)
    // What the e2e found after the app was killed during a vault's first open: a .git holding
    // only config, description, hooks and info (no HEAD, objects or refs), and init's config.lock.
    for (const part of ['HEAD', 'objects', 'refs', 'logs']) rmSync(join(root, '.git', part), { recursive: true, force: true })
    writeFileSync(join(root, '.git', 'config.lock'), '')
    expect(git('status').stderr).toMatch(/not a git repository/u)

    expect(await recoverInterruptedGitInit(root)).toBe(true)
    expect(existsSync(join(root, '.git', 'config.lock'))).toBe(false)
    expect(git('init', '-q', '--initial-branch=main').status).toBe(0)
    expect(await recoverInterruptedGitInit(root)).toBe(false)
    expect(git('add', 'a.md').status).toBe(0)
    expect(git('commit', '-q', '-m', 'after recovery').status).toBe(0)
    expect(git('log', '-1', '--format=%s').stdout.trim()).toBe('after recovery')
  })

  it('is false without a .git and for a .git file (a linked worktree)', async () => {
    expect(await recoverInterruptedGitInit(join(root, 'missing'))).toBe(false)
    const linked = join(root, 'linked')
    mkdirSync(linked)
    writeFileSync(join(linked, '.git'), 'gitdir: /elsewhere\n')
    expect(await recoverInterruptedGitInit(linked)).toBe(false)
  })
})
