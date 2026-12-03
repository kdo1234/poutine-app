import { existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { poutineElectronLogger } from './logger'
import { createVaultInstanceLocks, readVaultInstanceLock, vaultInstanceClaimGatePath, vaultInstanceLockPath } from './vaultInstanceLock'
import { useTempDirs } from '../src/test/tempDirs'
import { slashPath } from '../src/domain/vaultPathIdentity'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

let root = ''
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })

const bootAt = new Date('2026-10-13T08:00:00.000Z')

function vault(owner?: Record<string, unknown>) {
  root = temp.make('poutine-instance-lock-')
  if (owner) {
    mkdirSync(join(root, '.poutine'), { recursive: true })
    writeFileSync(vaultInstanceLockPath(root), JSON.stringify(owner))
  }
  return root
}

/** Another live process with pid 4242 that started at `startedAt`. */
function locks(other: { startedAt: Date | null }) {
  return createVaultInstanceLocks({
    pid: 100,
    now: () => new Date('2026-10-13T09:00:00.000Z'),
    processStartedAt: () => new Date('2026-10-13T08:59:00.000Z'),
    pidAlive: (pid) => pid === 4242,
    processStartTime: (pid) => (pid === 4242 ? other.startedAt : null),
    // These cases inject a start time. win32's default is the heartbeat, covered below (WN11).
    startIdentifiesPid: true,
  })
}

describe('vault instance lock (SYNC-4)', () => {
  it('does not re-create a vault folder that is gone when claiming it (SE2)', () => {
    root = temp.make('poutine-instance-lock-')
    const missing = join(root, 'Moved Vault')
    expect(locks({ startedAt: null }).claim(missing).ok).toBe(false)
    expect(existsSync(missing)).toBe(false)
  })

  it('refuses a vault another live instance holds', () => {
    vault({ pid: 4242, startedAt: '2026-10-13T08:00:05.000Z', processStartedAt: bootAt.toISOString() })
    expect(locks({ startedAt: bootAt }).claim(root)).toEqual({ ok: false, ownerPid: 4242 })
  })

  it('reclaims a lock whose pid now belongs to a process that started later (pid reused after a reboot)', () => {
    vault({ pid: 4242, startedAt: '2026-10-12T22:00:00.000Z', processStartedAt: '2026-10-12T21:59:00.000Z' })
    expect(locks({ startedAt: bootAt }).claim(root)).toEqual({ ok: true })
    expect(readVaultInstanceLock(root)).toMatchObject({ pid: 100, processStartedAt: '2026-10-13T08:59:00.000Z' })
  })

  it('treats an owner whose start time cannot be read as alive (fails closed)', () => {
    vault({ pid: 4242, startedAt: '2026-10-12T22:00:00.000Z', processStartedAt: '2026-10-12T21:59:00.000Z' })
    expect(locks({ startedAt: null }).claim(root)).toEqual({ ok: false, ownerPid: 4242 })
  })

  it('reclaims a win32 claim whose heartbeat is stale even though the pid is alive (WN11)', () => {
    vault({ pid: 4242, startedAt: '2026-10-12T22:00:00.000Z', processStartedAt: '2026-10-12T21:59:00.000Z' })
    const stale = new Date('2026-10-13T08:00:00.000Z')
    utimesSync(vaultInstanceLockPath(root), stale, stale)
    const instance = createVaultInstanceLocks({
      pid: 100,
      now: () => new Date('2026-10-13T09:00:00.000Z'),
      processStartedAt: () => new Date('2026-10-13T08:59:00.000Z'),
      pidAlive: (pid) => pid === 4242,
      processStartTime: () => null,
      startIdentifiesPid: false,
    })
    expect(instance.claim(root)).toEqual({ ok: true })
    instance.releaseAll()
  })

  it('a fresh win32 heartbeat holds the claim while the pid is alive (WN11)', () => {
    vault({ pid: 4242, startedAt: '2026-10-12T22:00:00.000Z', processStartedAt: '2026-10-12T21:59:00.000Z' })
    const now = new Date('2026-10-13T09:00:00.000Z')
    utimesSync(vaultInstanceLockPath(root), now, now)
    const instance = createVaultInstanceLocks({
      pid: 100,
      now: () => now,
      processStartedAt: () => new Date('2026-10-13T08:59:00.000Z'),
      pidAlive: (pid) => pid === 4242,
      processStartTime: () => null,
      startIdentifiesPid: false,
    })
    expect(instance.claim(root)).toEqual({ ok: false, ownerPid: 4242 })
  })

  it('touches the owner file while a win32 claim is held and stops on release (WN11)', () => {
    root = temp.make('poutine-instance-lock-')
    const scheduled: { beat: (() => void) | null } = { beat: null }
    let stopped = 0
    const now = new Date('2026-10-13T09:00:00.000Z')
    const instance = createVaultInstanceLocks({
      pid: 100,
      now: () => now,
      processStartedAt: () => new Date('2026-10-13T08:59:00.000Z'),
      pidAlive: () => false,
      processStartTime: () => null,
      startIdentifiesPid: false,
      scheduleHeartbeat: (fn) => {
        scheduled.beat = fn
        return () => { stopped += 1 }
      },
    })
    expect(instance.claim(root).ok).toBe(true)
    const path = vaultInstanceLockPath(root)
    utimesSync(path, new Date('2020-01-01T00:00:00.000Z'), new Date('2020-01-01T00:00:00.000Z'))
    scheduled.beat?.()
    expect(statSync(path).mtimeMs).toBe(now.getTime())
    instance.release(root)
    expect(stopped).toBe(1)
  })

  it('does not heartbeat a claim the platform can identify by start time', () => {
    root = temp.make('poutine-instance-lock-')
    let scheduled = 0
    const instance = createVaultInstanceLocks({
      pid: 100,
      now: () => new Date('2026-10-13T09:00:00.000Z'),
      processStartedAt: () => bootAt,
      pidAlive: () => false,
      processStartTime: () => bootAt,
      startIdentifiesPid: true,
      scheduleHeartbeat: () => {
        scheduled += 1
        return () => undefined
      },
    })
    expect(instance.claim(root).ok).toBe(true)
    expect(scheduled).toBe(0)
    instance.release(root)
  })

  it('reclaims a dead owner and releases only its own claim', () => {
    vault({ pid: 7, startedAt: '2026-10-12T22:00:00.000Z' })
    const instance = locks({ startedAt: bootAt })
    expect(instance.claim(root)).toEqual({ ok: true })
    expect(instance.owns(root)).toBe(true)
    instance.release(root)
    expect(instance.owns(root)).toBe(false)
    expect(readVaultInstanceLock(root)).toBeNull()
  })

  it('owns the folder under any spelling of its path, so its writes are still committed (PORT-1)', () => {
    vault()
    const instance = locks({ startedAt: bootAt })
    expect(instance.claim(root)).toEqual({ ok: true })
    // A trailing slash everywhere; on Windows, the forward-slash spelling the window sends too.
    const otherSpelling = `${slashPath(root)}/`
    expect(instance.owns(otherSpelling)).toBe(true)
    instance.release(otherSpelling)
    expect(instance.owns(root)).toBe(false)
    expect(readVaultInstanceLock(root)).toBeNull()
  })

  it('lets only one of two live claimers own the vault', () => {
    vault()
    const first = createVaultInstanceLocks({
      pid: 100,
      now: () => new Date('2026-10-13T09:00:00.000Z'),
      processStartedAt: () => new Date('2026-10-13T08:59:00.000Z'),
      pidAlive: (pid) => pid === 100 || pid === 200,
      processStartTime: (pid) => pid === 100 ? new Date('2026-10-13T08:59:00.000Z') : pid === 200 ? new Date('2026-10-13T08:59:01.000Z') : null,
    })
    const second = createVaultInstanceLocks({
      pid: 200,
      now: () => new Date('2026-10-13T09:00:01.000Z'),
      processStartedAt: () => new Date('2026-10-13T08:59:01.000Z'),
      pidAlive: (pid) => pid === 100 || pid === 200,
      processStartTime: (pid) => pid === 100 ? new Date('2026-10-13T08:59:00.000Z') : pid === 200 ? new Date('2026-10-13T08:59:01.000Z') : null,
    })
    expect(first.claim(root)).toEqual({ ok: true })
    expect(second.claim(root)).toEqual({ ok: false, ownerPid: 100 })
    expect(second.owns(root)).toBe(false)
    expect(readVaultInstanceLock(root)?.pid).toBe(100)
  })

  it('does not take a gate a live claimer has not finished publishing', () => {
    vault()
    mkdirSync(join(root, '.poutine'), { recursive: true })
    const gate = vaultInstanceClaimGatePath(root)
    writeFileSync(gate, JSON.stringify({ pid: 4242, processStartedAt: bootAt.toISOString() }))
    expect(locks({ startedAt: bootAt }).claim(root)).toEqual({ ok: false, ownerPid: 4242 })
    expect(existsSync(gate)).toBe(true)
    expect(readVaultInstanceLock(root)).toBeNull()
  })

  it('reclaims a gate whose claimer is dead', () => {
    vault()
    mkdirSync(join(root, '.poutine'), { recursive: true })
    writeFileSync(vaultInstanceClaimGatePath(root), JSON.stringify({ pid: 7, processStartedAt: '2020-01-01T00:00:00.000Z' }))
    expect(locks({ startedAt: bootAt }).claim(root)).toEqual({ ok: true })
    expect(existsSync(vaultInstanceClaimGatePath(root))).toBe(false)
    expect(readVaultInstanceLock(root)?.pid).toBe(100)
  })

  it('leaves a fresh empty gate alone and reclaims one a crash left', () => {
    vault()
    mkdirSync(join(root, '.poutine'), { recursive: true })
    const gate = vaultInstanceClaimGatePath(root)
    writeFileSync(gate, '')
    expect(locks({ startedAt: bootAt }).claim(root)).toEqual({ ok: false, ownerPid: 0 })
    expect(existsSync(gate)).toBe(true)
    utimesSync(gate, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    expect(locks({ startedAt: bootAt }).claim(root)).toEqual({ ok: true })
    expect(existsSync(gate)).toBe(false)
  })

  it('logs an unreadable instance lock and still answers null', () => {
    vault()
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      expect(readVaultInstanceLock(root)).toBeNull()
      expect(logged.mock.calls.map((call) => call[0])).not.toContain('vault_instance_lock.read_failed')
      mkdirSync(join(root, '.poutine'), { recursive: true })
      writeFileSync(vaultInstanceLockPath(root), '{')
      expect(readVaultInstanceLock(root)).toBeNull()
      expect(logged.mock.calls.map((call) => call[0])).toContain('vault_instance_lock.read_failed')
    } finally {
      logged.mockRestore()
    }
  })

  it('logs an unreadable claim gate and does not take a fresh one', () => {
    vault()
    mkdirSync(join(root, '.poutine'), { recursive: true })
    const gate = vaultInstanceClaimGatePath(root)
    writeFileSync(gate, '{')
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      expect(locks({ startedAt: bootAt }).claim(root)).toEqual({ ok: false, ownerPid: 0 })
      expect(existsSync(gate)).toBe(true)
      expect(logged.mock.calls.map((call) => call[0])).toContain('vault_instance_lock.claim_gate_unreadable')
    } finally {
      logged.mockRestore()
    }
  })
})
