import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { routineLeaseTtlMs, serializeRoutineLease } from '../src/domain/routineLease'
import { RoutineLeaseOwner } from './routineLeaseOwner'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string) {
  const dir = temp.make(prefix)
  dirs.push(dir)
  return dir
}

function clock(start = Date.parse('2026-07-06T05:00:00.000Z')) {
  let now = start
  return { now: () => now, advance: (ms: number) => { now += ms } }
}

/** One app process on one device; `leaseDir` is that device's app-data folder (never the vault). */
function owner(deviceId: string, time: ReturnType<typeof clock>, leaseDir: string, alive: Set<number> = new Set([1, 2]), instance = `${deviceId}-process`) {
  return new RoutineLeaseOwner({
    deviceId: () => deviceId,
    instanceId: instance,
    leaseDir: () => leaseDir,
    isHolderAlive: (windowId) => alive.has(windowId),
    now: time.now,
  })
}

/** A lease file an older build left in the vault. The owner must not read or delete it. */
function writeOldVaultLease(vault: string, body: string) {
  const path = join(vault, 'settings/routine-lease.json')
  mkdirSync(join(vault, 'settings'), { recursive: true })
  writeFileSync(path, body)
  return path
}

describe('RoutineLeaseOwner — one runner per vault per device', () => {
  it('two windows on one Mac: only the first window runs; the second takes over when the first closes', () => {
    const vault = tempDir('poutine-lease-vault-')
    const mac = owner('device_mac', clock(), tempDir('poutine-lease-appdata-'))

    expect(mac.acquire(vault, 1).granted).toBe(true)
    expect(mac.acquire(vault, 2).granted).toBe(false)
    expect(mac.acquire(vault, 1).granted).toBe(true)

    mac.releaseWindow(1)
    expect(mac.acquire(vault, 2).granted).toBe(true)
    expect(mac.acquire(vault, 1).granted).toBe(false)
  })

  it('the tracker mirror has its own lease: one window per vault runs it, independent of the routine', () => {
    const vault = tempDir('poutine-lease-vault-')
    const mac = owner('device_mac', clock(), tempDir('poutine-lease-appdata-'))

    expect(mac.acquire(vault, 1, 'vault_a').granted).toBe(true)
    expect(mac.acquire(vault, 2, 'vault_a', 'tracker-mirror').granted).toBe(true)
    expect(mac.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(false)
    expect(mac.acquire(vault, 2, 'vault_a').granted).toBe(false)

    mac.releaseWindow(2)
    expect(mac.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(true)
  })

  it('two app processes on one Mac share the tracker mirror lease through app data', () => {
    const vault = tempDir('poutine-lease-vault-')
    const appData = tempDir('poutine-lease-appdata-')
    const time = clock()
    const one = owner('device_mac', time, appData, new Set([1]), 'process-one')
    const two = owner('device_mac', time, appData, new Set([1]), 'process-two')
    expect(one.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(true)
    expect(two.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(false)
    one.releaseAll()
    expect(two.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(true)
  })

  it('keys the lease by vault id: one vault reached through two folder paths has one runner', () => {
    const appData = tempDir('poutine-lease-appdata-')
    const mac = owner('device_mac', clock(), appData)
    const pathA = tempDir('poutine-lease-vault-')
    const pathB = tempDir('poutine-lease-vault-')

    expect(mac.acquire(pathA, 1, 'vault_work').granted).toBe(true)
    expect(mac.acquire(pathB, 2, 'vault_work').granted).toBe(false)
    expect(mac.acquire(pathB, 2, 'vault_home').granted).toBe(true)
    expect(readdirSync(appData)).toHaveLength(2)

    // Another process on this Mac sees the same vault-id lease file.
    const other = owner('device_mac', clock(), appData, new Set([1, 2]), 'second-process')
    expect(other.acquire(pathB, 7, 'vault_work').granted).toBe(false)

    mac.release(pathA, 1, 'vault_work')
    expect(mac.acquire(pathB, 2, 'vault_work').granted).toBe(true)
  })

  it('a destroyed holder window does not block the other window', () => {
    const vault = tempDir('poutine-lease-vault-')
    const alive = new Set([1, 2])
    const mac = owner('device_mac', clock(), tempDir('poutine-lease-appdata-'), alive)

    expect(mac.acquire(vault, 1).granted).toBe(true)
    alive.delete(1)
    expect(mac.acquire(vault, 2).granted).toBe(true)
  })

  it('the lease lives in device-local app data, never in the synced vault (no lease commits)', () => {
    const vault = tempDir('poutine-lease-vault-')
    const time = clock()
    const mac = owner('device_mac', time, tempDir('poutine-lease-appdata-'))

    for (let minute = 0; minute < 120; minute += 1) {
      expect(mac.acquire(vault, 1).granted).toBe(true)
      time.advance(60_000)
    }
    mac.releaseAll()
    expect(readdirSync(vault)).toEqual([])
  })

  it('two app processes sharing one device: one runner until the holder releases or its lease runs out', () => {
    const vault = tempDir('poutine-lease-vault-')
    const appData = tempDir('poutine-lease-appdata-')
    const time = clock()
    const first = owner('device_mac', time, appData, new Set([1]), 'process-a')
    const second = owner('device_mac', time, appData, new Set([1]), 'process-b')

    expect(first.acquire(vault, 1).granted).toBe(true)
    expect(second.acquire(vault, 1).granted).toBe(false)
    time.advance(routineLeaseTtlMs)
    expect(second.acquire(vault, 1).granted).toBe(true)
    second.releaseAll()
    expect(first.acquire(vault, 1).granted).toBe(true)
  })

  it('a lease whose process has exited is taken over at once, not after its TTL', () => {
    const vault = tempDir('poutine-lease-vault-')
    const appData = tempDir('poutine-lease-appdata-')
    const time = clock()
    const running = new Set([101, 202])
    const withPid = (instance: string, pid: number) => new RoutineLeaseOwner({
      deviceId: () => 'device_mac',
      instanceId: instance,
      leaseDir: () => appData,
      isHolderAlive: () => true,
      pid,
      isProcessAlive: (candidate) => running.has(candidate),
      now: time.now,
    })
    const first = withPid('process-a', 101)
    const relaunch = withPid('process-b', 202)
    expect(first.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(true)
    // Still running: the other process waits as before.
    expect(relaunch.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(false)
    // Quit without releasing (a kill, a crash, an exit that skips 'will-quit').
    running.delete(101)
    expect(relaunch.acquire(vault, 1, 'vault_a', 'tracker-mirror').granted).toBe(true)
    expect(readdirSync(appData).map((name) => JSON.parse(readFileSync(join(appData, name), 'utf8')) as { pid?: number }).map((lease) => lease.pid)).toEqual([202])
  })

  it('devices do not block each other — which device runs a routine is its "Runs on" field', () => {
    const vault = tempDir('poutine-lease-vault-')
    const time = clock()
    const mac = owner('device_mac', time, tempDir('poutine-lease-appdata-mac-'))
    const phone = owner('device_phone', time, tempDir('poutine-lease-appdata-phone-'))

    expect(mac.acquire(vault, 1).granted).toBe(true)
    expect(phone.acquire(vault, 1).granted).toBe(true)
  })

  it('does not read or delete a vault lease file an older build left behind', () => {
    const time = clock()
    const liveBody = serializeRoutineLease({
      format: 'poutine.routine-lease.v1', deviceId: 'device_old_build', holderId: 'old-process',
      acquiredAt: new Date(time.now() - 60_000).toISOString(), expiresAt: new Date(time.now() + 10 * 60_000).toISOString(),
    })
    const expiredBody = serializeRoutineLease({
      format: 'poutine.routine-lease.v1', deviceId: 'device_old_build', holderId: 'old-process',
      acquiredAt: new Date(time.now() - 120_000).toISOString(), expiresAt: new Date(time.now() - 1).toISOString(),
    })
    for (const body of [liveBody, expiredBody, '{"note":"not a lease"}']) {
      const vault = tempDir('poutine-lease-vault-')
      const path = writeOldVaultLease(vault, body)
      const mac = owner('device_mac', time, tempDir('poutine-lease-appdata-'))
      expect(mac.acquire(vault, 1).granted).toBe(true)
      expect(readFileSync(path, 'utf8')).toBe(body)
    }
  })
})
