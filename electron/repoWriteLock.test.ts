import type * as AtomicWriteModule from './atomicWrite'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'

import { delimiter, dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import protocol from '../shared/contracts/repo-write-lock/protocol.json' with { type: 'json' }
import {
  cachedProcessStartSeconds,
  formatRepoWriteLockOwner,
  parseRepoWriteLockOwner,
  repoWriteLockAcquireAttempts,
  repoWriteLockDir,
  resetRepoWriteLockAcquireAttempts,
  repoWriteLockHeartbeatMs,
  repoWriteLockHeldByLiveWriter,
  repoWriteLockIsStale,
  repoWriteLockOwnerAlive,
  repoWriteLockOwnerlessStaleMs,
  repoWriteLockStaleHeartbeatMs,
  withRecoveredRepoWriteLock,
  withRepoWriteLock,
} from './repoWriteLock'
import { hardenedGitArgs, hardenedGitEnv } from './gitCommand'
import { hostPlatform } from './platform/host'
import { processStartIdentifiesPid, processStartSeconds } from './processStartTime'
import { itOnOs, itUnlessMissing } from '../src/test/skipPolicy'
import { useTempDirs } from '../src/test/tempDirs'
import { gitBin } from '../scripts/lib/gitBin.mjs'

// Linux has no per-user way to make one rename fail (an unwritable parent also refuses the claim file), so
// the rename owner throws for the one path a test names.
const renameRefusal = vi.hoisted(() => ({ path: null as string | null }))
vi.mock('./atomicWrite', async (importOriginal) => {
  const actual = await importOriginal<typeof AtomicWriteModule>()
  return {
    ...actual,
    renamePathSync: (...args: Parameters<typeof actual.renamePathSync>) => {
      if (args[0] === renameRefusal.path) throw Object.assign(new Error('rename refused'), { code: 'EACCES' })
      return actual.renamePathSync(...args)
    },
  }
})

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const repoRoot = resolve(__dirname, '..')
// Start jiti through node itself (process.execPath), not a package bin shebang shim. On the
// Children of shebang launches once sat launch-suspended for several seconds (a
// one-off macOS stall); an execPath launch avoids it.
const jiti = join(repoRoot, 'node_modules/jiti/lib/jiti-cli.mjs')

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot() {
  const root = temp.make('poutine-repo-lock-')
  roots.push(root)
  return root
}

function ownerlessLock(root: string, ageMs: number) {
  const dir = repoWriteLockDir(root)
  mkdirSync(dir, { recursive: true })
  const at = new Date(Date.now() - ageMs)
  utimesSync(dir, at, at)
  return dir
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A lock held by `owner`, its directory `lockAgeMs` and its heartbeat `heartbeatAgeMs` old. */
function plantLock(root: string, owner: { pid: number; token?: string; start?: number | null }, ages: { lockAgeMs: number; heartbeatAgeMs: number }) {
  const dir = repoWriteLockDir(root)
  mkdirSync(dir, { recursive: true })
  const ownerPath = join(dir, protocol.ownerFile)
  writeFileSync(ownerPath, formatRepoWriteLockOwner({ pid: owner.pid, token: owner.token ?? 'planted', start: owner.start ?? null }))
  const beat = new Date(Date.now() - ages.heartbeatAgeMs)
  utimesSync(ownerPath, beat, beat)
  const made = new Date(Date.now() - ages.lockAgeMs)
  utimesSync(dir, made, made)
  return dir
}

/** The pid of a process that has exited. */
function deadPid() {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' })
  return Number(child.stdout)
}

async function acquiredWithin(root: string, ms: number, wait: (ms: number) => Promise<unknown> = settle) {
  let acquired = false
  const held = withRepoWriteLock(root, async (hold) => {
    acquired = true
    return hold
  })
  await wait(ms)
  return { acquired, held }
}

/**
 * Runs `body` with fake timers and a fake clock (the heartbeat interval, the 50 ms acquire
 * poll and Date.now), so a test of the 2 s heartbeat advances the clock instead of waiting it out.
 */
async function withFakeClock(body: (advance: (ms: number) => Promise<unknown>) => Promise<void>) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  try {
    await body((ms) => vi.advanceTimersByTimeAsync(ms))
  } finally {
    vi.useRealTimers()
  }
}

describe('repo write lock protocol (shared/contracts/repo-write-lock/protocol.json, SYNC-3)', () => {
  it('uses the contract\'s path and timings', () => {
    expect(repoWriteLockDir('/v')).toBe(join('/v', '.poutine', 'sync', '.writer.lock'))
    expect(repoWriteLockHeartbeatMs).toBe(protocol.heartbeatIntervalMs)
    expect(repoWriteLockStaleHeartbeatMs).toBe(protocol.staleHeartbeatMs)
    expect(repoWriteLockOwnerlessStaleMs).toBe(protocol.ownerlessStaleMs)
    expect(repoWriteLockHeartbeatMs * 3).toBeLessThan(repoWriteLockStaleHeartbeatMs)
  })

  for (const testCase of protocol.ownerCases) {
    it(`owner file: ${testCase.name}`, () => {
      expect(parseRepoWriteLockOwner(testCase.text)).toEqual(testCase.owner)
      if (testCase.owner) expect(parseRepoWriteLockOwner(formatRepoWriteLockOwner(testCase.owner))).toEqual(testCase.owner)
    })
  }

  for (const testCase of protocol.stalenessCases) {
    it(`staleness: ${testCase.name}`, () => {
      expect(repoWriteLockIsStale(testCase)).toBe(testCase.stale)
    })
  }

  it('is fresh at the exact stale bounds, and a missing heartbeat has already lapsed', () => {
    expect(repoWriteLockIsStale({
      ownerReadable: false,
      lockAgeMs: repoWriteLockOwnerlessStaleMs,
      heartbeatAgeMs: null,
      ownerAlive: false,
    })).toBe(false)
    expect(repoWriteLockIsStale({
      ownerReadable: true,
      lockAgeMs: 0,
      heartbeatAgeMs: repoWriteLockStaleHeartbeatMs,
      ownerAlive: false,
    })).toBe(false)
    expect(repoWriteLockIsStale({
      ownerReadable: true,
      lockAgeMs: 0,
      heartbeatAgeMs: null,
      ownerAlive: false,
    })).toBe(true)
  })

  it('ignores an owner line that has no equals sign', () => {
    expect(parseRepoWriteLockOwner('pid=12\ntoken=t\npidZ')).toEqual({ pid: 12, token: 't', start: null })
  })

  it('an owner is alive only while its pid runs the process that started when the owner file says', () => {
    const start = processStartSeconds(process.pid)
    if (!processStartIdentifiesPid()) {
      expect(start).toBeNull()
      expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start: null })).toBe(false)
      expect(repoWriteLockOwnerAlive({ pid: deadPid(), token: 't', start: null })).toBe(false)
      return
    }
    expect(start).not.toBeNull()
    expect(Math.abs((start as number) - Math.floor((Date.now() - process.uptime() * 1000) / 1000))).toBeLessThanOrEqual(2)
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start })).toBe(true)
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start: null })).toBe(true)
    // The pid was reused by a different process: the owner is gone.
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start: (start as number) - 3600 })).toBe(false)
    expect(repoWriteLockOwnerAlive({ pid: deadPid(), token: 't', start })).toBe(false)
  })

  it('does not trust a live pid when the platform cannot identify it (WN11)', () => {
    const start = processStartSeconds(process.pid)
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start: null }, () => null, false)).toBe(false)
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start }, () => start, false)).toBe(false)
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start: null }, () => null, true)).toBe(true)
  })

  it('returns null on win32 and does not ask the kernel', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      expect(processStartSeconds(process.pid)).toBeNull()
    } finally {
      if (descriptor) Object.defineProperty(process, 'platform', descriptor)
    }
  })
})

describe('repo write lock (SYNC-3)', () => {
  it('reclaims a lock without an owner file after 5 s, like the helper\'s MacRepoWriteLock', async () => {
    expect(repoWriteLockOwnerlessStaleMs).toBe(5_000)
    const root = tempRoot()
    ownerlessLock(root, 6_000)
    const started = Date.now()
    await expect(withRepoWriteLock(root, async () => 'held')).resolves.toBe('held')
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('rejects when the vault directory disappears while it is waiting, instead of spinning', async () => {
    const root = tempRoot()
    ownerlessLock(root, 0)
    const held = withRepoWriteLock(root, async () => 'held')
    rmSync(root, { recursive: true, force: true })
    const started = Date.now()
    await expect(held).rejects.toThrow(/could not be created/u)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('reads an owner\'s start once per stale-heartbeat window, not once per 50 ms poll', () => {
    let calls = 0
    const slowStart = () => { calls += 1; return null }
    const pid = 2_000_000_001
    for (let poll = 0; poll < 40; poll += 1) cachedProcessStartSeconds(pid, slowStart)
    expect(calls).toBe(1)
    expect(cachedProcessStartSeconds(process.pid, slowStart)).toBe(processStartSeconds(process.pid))
    expect(calls).toBe(1)
  })

  it('remembers at most 256 owners start times (Y13)', () => {
    let reads = 0
    const startOf = () => { reads += 1; return 1 }
    const base = 4_000_000
    for (let n = 0; n < 257; n += 1) cachedProcessStartSeconds(base + n, startOf)
    expect(reads).toBe(257)
    cachedProcessStartSeconds(base + 256, startOf)
    expect(reads).toBe(257) // newest is cached
    cachedProcessStartSeconds(base, startOf)
    expect(reads).toBe(258) // oldest was evicted
  })

  it('reads the start again once the cached answer is exactly one stale-heartbeat old', () => {
    const pid = 2_000_000_099
    let now = 1_000
    let calls = 0
    const startOf = () => {
      calls += 1
      return calls
    }
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      expect(cachedProcessStartSeconds(pid, startOf)).toBe(1)
      now = 1_000 + repoWriteLockStaleHeartbeatMs - 1
      expect(cachedProcessStartSeconds(pid, startOf)).toBe(1)
      expect(calls).toBe(1)
      now = 1_000 + repoWriteLockStaleHeartbeatMs
      expect(cachedProcessStartSeconds(pid, startOf)).toBe(2)
      expect(calls).toBe(2)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('passes with a ps on PATH that sleeps 5 s, without running it or spinning', async () => {
    const bin = temp.make('poutine-stalled-ps-')
    const marker = join(bin, 'called')
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(marker)}\nsleep 5\n`)
    chmodSync(join(bin, 'ps'), 0o755)
    const previous = process.env.PATH
    process.env.PATH = `${bin}${delimiter}${previous ?? ''}`
    const root = tempRoot()
    resetRepoWriteLockAcquireAttempts()
    const started = Date.now()
    try {
      const start = processStartSeconds(process.pid)
      if (processStartIdentifiesPid()) {
        expect(start).not.toBeNull()
        expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start })).toBe(true)
      } else {
        expect(start).toBeNull()
      }
      await expect(withRepoWriteLock(root, async () => 'held')).resolves.toBe('held')
      expect(Date.now() - started).toBeLessThan(1_000)
      expect(repoWriteLockAcquireAttempts()).toBeLessThan(5)
      expect(existsSync(marker)).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.PATH
      else process.env.PATH = previous
      rmSync(bin, { recursive: true, force: true })
    }
  })

  it('rejects when reclaim cannot rename the lock for a reason other than it being gone', async () => {
    const root = tempRoot()
    const dir = plantLock(root, { pid: deadPid() }, { lockAgeMs: 60_000, heartbeatAgeMs: repoWriteLockStaleHeartbeatMs + 5_000 })
    // Mac uchg makes the rename fail. Windows refuses the rename while a file in the directory is open.
    // On Linux the rename owner refuses it (above).
    const heldOpen = hostPlatform() === 'win32' ? openSync(join(dir, protocol.ownerFile), 'r') : null
    if (hostPlatform() === 'linux') renameRefusal.path = dir
    else if (heldOpen === null) {
      const flagged = spawnSync('/usr/bin/chflags', ['uchg', dir], { encoding: 'utf8' })
      expect(flagged.status, flagged.stderr).toBe(0)
    }
    resetRepoWriteLockAcquireAttempts()
    const started = Date.now()
    try {
      await expect(withRepoWriteLock(root, async () => 'held')).rejects.toThrow(/could not be reclaimed/u)
      expect(Date.now() - started).toBeLessThan(1_000)
      expect(repoWriteLockAcquireAttempts()).toBeLessThan(5)
    } finally {
      if (heldOpen !== null) closeSync(heldOpen)
      else if (hostPlatform() === 'darwin') spawnSync('/usr/bin/chflags', ['nouchg', dir], { encoding: 'utf8' })
      renameRefusal.path = null
    }
  })

  // An unwritable folder refuses the claim file itself. Windows ignores a folder's read-only mode.
  itOnOs(['darwin', 'linux'], 'a folder made read-only')('rejects, and does not wait forever, when the claim file cannot be created', async () => {
    const root = tempRoot()
    const dir = plantLock(root, { pid: deadPid() }, { lockAgeMs: 60_000, heartbeatAgeMs: repoWriteLockStaleHeartbeatMs + 5_000 })
    const parent = dirname(dir)
    const mode = statSync(parent).mode
    chmodSync(parent, 0o555)
    try {
      await expect(withRepoWriteLock(root, async () => 'held')).rejects.toThrow(/could not be reclaimed.*(?:EACCES|EPERM)/u)
    } finally {
      chmodSync(parent, mode)
    }
    await expect(withRepoWriteLock(root, async () => 'held')).resolves.toBe('held')
  }, 15_000)

  it('waits for a young ownerless lock (a writer between mkdir and writing its pid)', async () => {
    const root = tempRoot()
    const dir = ownerlessLock(root, 0)
    let acquired = false
    const held = withRepoWriteLock(root, async (hold) => {
    acquired = true
    return hold
  })
    await settle(300)
    expect(acquired).toBe(false)
    rmSync(dir, { recursive: true, force: true })
    await held
    expect(acquired).toBe(true)
  })

  it('never breaks a live holder on a timer, however old its lock (a long LAN exchange)', async () => {
    const root = tempRoot()
    const dir = plantLock(root, { pid: process.pid, start: processStartSeconds(process.pid) }, { lockAgeMs: 700_000, heartbeatAgeMs: 1_000 })
    const { acquired, held } = await acquiredWithin(root, 300)
    expect(acquired).toBe(false)
    rmSync(dir, { recursive: true, force: true })
    await held
  })

  it('never breaks a live holder whose heartbeat lapsed (its event loop was blocked)', async () => {
    const root = tempRoot()
    const dir = plantLock(root, { pid: process.pid, start: processStartSeconds(process.pid) }, { lockAgeMs: 700_000, heartbeatAgeMs: 700_000 })
    const { acquired, held } = await acquiredWithin(root, 300)
    // A platform that cannot identify the pid trusts the heartbeat, so a lapsed one is reclaimed (WN11).
    expect(acquired).toBe(!processStartIdentifiesPid())
    rmSync(dir, { recursive: true, force: true })
    await held
  })

  it('waits for a dead owner until its heartbeat ages out, then reclaims at once and says so to the holder', async () => {
    const pid = deadPid()
    const fresh = tempRoot()
    const dir = plantLock(fresh, { pid }, { lockAgeMs: 1_000, heartbeatAgeMs: 0 })
    const waiting = await acquiredWithin(fresh, 300)
    expect(waiting.acquired).toBe(false)
    rmSync(dir, { recursive: true, force: true })
    // The lock went away by itself: nothing says its writer died.
    expect(await waiting.held).toEqual({ reclaimedDeadOwner: false })

    const old = tempRoot()
    plantLock(old, { pid }, { lockAgeMs: 60_000, heartbeatAgeMs: repoWriteLockStaleHeartbeatMs + 5_000 })
    const started = Date.now()
    // Broken from a dead owner: the git locks it left are abandoned (SD4).
    await expect(withRepoWriteLock(old, async (hold) => hold)).resolves.toEqual({ reclaimedDeadOwner: true })
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(existsSync(repoWriteLockDir(old))).toBe(false)
  })

  it('reclaims a lock whose pid now runs a different process', async () => {
    const root = tempRoot()
    plantLock(root, { pid: process.pid, start: 1_000_000_000 }, { lockAgeMs: 60_000, heartbeatAgeMs: repoWriteLockStaleHeartbeatMs + 5_000 })
    await expect(withRepoWriteLock(root, async () => 'held')).resolves.toBe('held')
  })

  it('heartbeats its owner file while it holds the lock', async () => {
    const root = tempRoot()
    await withFakeClock(async (advance) => {
      await withRepoWriteLock(root, async () => {
        const ownerPath = join(repoWriteLockDir(root), protocol.ownerFile)
        const owner = parseRepoWriteLockOwner(readFileSync(ownerPath, 'utf8'))
        expect(owner?.pid).toBe(process.pid)
        expect(owner?.token).toMatch(/^[0-9a-f]{24}$/u)
        const old = new Date(Date.now() - 60_000)
        utimesSync(ownerPath, old, old)
        await advance(repoWriteLockHeartbeatMs + 500)
        expect(Date.now() - statSync(ownerPath).mtimeMs).toBeLessThan(repoWriteLockHeartbeatMs + 500)
      })
    })
  })

  it('releases only a lock that still names it', async () => {
    const root = tempRoot()
    const dir = repoWriteLockDir(root)
    await withRepoWriteLock(root, async () => {
      // Another writer took the lock over meanwhile: its lock must survive our release.
      writeFileSync(join(dir, protocol.ownerFile), formatRepoWriteLockOwner({ pid: process.pid, token: 'someone-else', start: null }))
    })
    expect(parseRepoWriteLockOwner(readFileSync(join(dir, protocol.ownerFile), 'utf8'))?.token).toBe('someone-else')
    await withRepoWriteLock(tempRoot(), async () => undefined)
  })

  it('lets exactly one of several processes racing to reclaim a stale lock hold it at a time', async () => {
    const root = tempRoot()
    plantLock(root, { pid: deadPid() }, { lockAgeMs: 60_000, heartbeatAgeMs: repoWriteLockStaleHeartbeatMs + 5_000 })
    const log = join(root, 'holds.log')
    writeFileSync(log, '')
    const children = ['a', 'b', 'c', 'd'].map((label) => new Promise<number | null>((done) => {
      const child = spawn(process.execPath, [jiti, join(__dirname, 'chaos/repoWriteLockChild.ts'), JSON.stringify({ root, log, label, holdMs: 150 })], { stdio: 'ignore' })
      child.once('exit', (code) => done(code))
    }))
    expect(await Promise.all(children)).toEqual([0, 0, 0, 0])
    const events = readFileSync(log, 'utf8').trim().split('\n').map((line) => line.split(' '))
    expect(events).toHaveLength(8)
    // Holds never overlap: every enter is followed by the same holder's exit.
    for (let index = 0; index < events.length; index += 2) {
      expect(events[index]?.[0]).toBe('enter')
      expect(events[index + 1]?.[0]).toBe('exit')
      expect(events[index + 1]?.[1]).toBe(events[index]?.[1])
    }
    expect(new Set(events.map((event) => event[1]))).toEqual(new Set(['a', 'b', 'c', 'd']))
    expect(existsSync(repoWriteLockDir(root))).toBe(false)
  }, 30_000)

  it('withRecoveredRepoWriteLock clears a ref lock a killed commit left, under the lock, so the next commit succeeds', async () => {
    const root = tempRoot()
    const env = hardenedGitEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' })
    const git = (...args: string[]) => spawnSync(gitBin, hardenedGitArgs(args), { cwd: root, env, encoding: 'utf8' })
    expect(git('init', '-q', '--initial-branch=main').status).toBe(0)
    writeFileSync(join(root, 'a.md'), 'a')
    expect(git('add', 'a.md').status).toBe(0)
    expect(git('commit', '-q', '-m', 'a').status).toBe(0)
    const refLock = join(root, '.git', 'refs', 'heads', 'main.lock')
    writeFileSync(refLock, '')
    const old = new Date(Date.now() - 60_000)
    utimesSync(refLock, old, old)
    writeFileSync(join(root, 'b.md'), 'b')
    const result = await withRecoveredRepoWriteLock(root, async () => {
      expect(existsSync(repoWriteLockDir(root))).toBe(true)
      expect(git('add', 'b.md').status).toBe(0)
      const commit = git('commit', '-q', '-m', 'b')
      return { status: commit.status, stderr: commit.stderr }
    })
    expect(result).toEqual({ status: 0, stderr: '' })
    expect(existsSync(refLock)).toBe(false)
    expect(existsSync(repoWriteLockDir(root))).toBe(false)
  })
})

describe('repo write lock: a live holder, a reclaim claim and the owner file', () => {
  const stale = { lockAgeMs: 60_000, heartbeatAgeMs: repoWriteLockStaleHeartbeatMs + 5_000 }

  it('reads a held lock as held, and a stale or missing one as free', async () => {
    const root = tempRoot()
    expect(repoWriteLockHeldByLiveWriter(root)).toBe(false)
    await withRepoWriteLock(root, async () => {
      expect(repoWriteLockHeldByLiveWriter(root)).toBe(true)
    })
    expect(repoWriteLockHeldByLiveWriter(root)).toBe(false)
    plantLock(root, { pid: deadPid() }, stale)
    expect(repoWriteLockHeldByLiveWriter(root)).toBe(false)
    expect(existsSync(repoWriteLockDir(root))).toBe(true)
  })

  it('another waiter\'s fresh claim keeps the stale lock in place, and the lock goes once the claim is gone', async () => {
    const root = tempRoot()
    const dir = plantLock(root, { pid: deadPid() }, stale)
    const claim = `${dir}${protocol.claimSuffix}`
    writeFileSync(claim, '')
    let reclaimed: boolean | null = null
    const waiting = withRepoWriteLock(root, async (hold) => { reclaimed = hold.reclaimedDeadOwner })
    await settle(300)
    expect(reclaimed).toBeNull()
    expect(existsSync(claim)).toBe(true)
    expect(parseRepoWriteLockOwner(readFileSync(join(dir, protocol.ownerFile), 'utf8'))?.token).toBe('planted')
    rmSync(claim)
    await waiting
    expect(reclaimed).toBe(true)
    expect(existsSync(claim)).toBe(false)
  })

  it('a claim a dead reclaimer left is cleared once it is old, and the stale lock is then reclaimed', async () => {
    const root = tempRoot()
    const dir = plantLock(root, { pid: deadPid() }, stale)
    const claim = `${dir}${protocol.claimSuffix}`
    writeFileSync(claim, '')
    const old = new Date(Date.now() - protocol.claimStaleMs - 1_000)
    utimesSync(claim, old, old)
    await expect(withRepoWriteLock(root, async (hold) => hold.reclaimedDeadOwner)).resolves.toBe(true)
    expect(existsSync(claim)).toBe(false)
  })

  it('a reclaim removes the claim and the tombstone, and a release leaves no tombstone', async () => {
    const root = tempRoot()
    const dir = plantLock(root, { pid: deadPid() }, stale)
    await withRepoWriteLock(root, async (hold) => {
      expect(hold.reclaimedDeadOwner).toBe(true)
      expect(existsSync(`${dir}${protocol.claimSuffix}`)).toBe(false)
    })
    expect(readdirSync(dirname(dir)).filter((name) => name.includes(protocol.tombstoneSuffix))).toEqual([])
    expect(existsSync(dir)).toBe(false)
  })

  it('a lock with no stale owner is not reported as reclaimed', async () => {
    await expect(withRepoWriteLock(tempRoot(), async (hold) => hold.reclaimedDeadOwner)).resolves.toBe(false)
  })

  it('counts each attempt and resets the count', async () => {
    resetRepoWriteLockAcquireAttempts()
    expect(repoWriteLockAcquireAttempts()).toBe(0)
    await withRepoWriteLock(tempRoot(), async () => undefined)
    expect(repoWriteLockAcquireAttempts()).toBe(1)
    resetRepoWriteLockAcquireAttempts()
    expect(repoWriteLockAcquireAttempts()).toBe(0)
  })

  it('a failed mkdir names the code and keeps the cause', async () => {
    const root = tempRoot()
    writeFileSync(join(root, 'file'), 'x')
    const failure = await withRepoWriteLock(join(root, 'file'), async () => 'held').catch((error: unknown) => error as Error & { cause: { code: string } })
    expect(failure).toBeInstanceOf(Error)
    const code = hostPlatform() === 'win32' ? 'ENOENT' : 'ENOTDIR'
    expect((failure as Error).message).toContain(`: ${code}`)
    expect((failure as Error & { cause: { code: string } }).cause.code).toBe(code)
  })

  it('reads owner fields by the first equals sign, trimmed, ignoring a line with no name', () => {
    expect(parseRepoWriteLockOwner('=ignored\n pid = 12 \n token = a=b \nstart= 34 \n')).toEqual({ pid: 12, token: 'a=b', start: 34 })
    expect(parseRepoWriteLockOwner('=12\npid=12\n=x\ntoken=t\n')).toEqual({ pid: 12, token: 't', start: null })
    expect(formatRepoWriteLockOwner({ pid: 1, token: 't', start: null })).toBe('pid=1\ntoken=t\n')
    expect(formatRepoWriteLockOwner({ pid: 1, token: 't', start: 9 })).toBe('pid=1\ntoken=t\nstart=9\n')
  })

  itUnlessMissing(!processStartIdentifiesPid() && 'this platform does not report a process start time')('an owner within the start tolerance is alive and one beyond it is not', () => {
    const start = processStartSeconds(process.pid)
    expect(start).not.toBeNull()
    if (start === null) throw new Error('missing start')
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start: start + protocol.startToleranceSeconds }, () => start)).toBe(true)
    expect(repoWriteLockOwnerAlive({ pid: process.pid, token: 't', start: start + protocol.startToleranceSeconds + 1 }, () => start)).toBe(false)
  })
})
