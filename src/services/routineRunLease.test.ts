import { afterEach, describe, expect, it, vi } from 'vitest'
import { routineLeaseTtlMs, serializeRoutineLease } from '../domain/routineLease'
import type { PlatformApi } from '../platform/platformApiTypes'
import { createRoutineRunLease } from './routineRunLease'

let storage = new Map<string, string>()
afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  storage = new Map()
})

/** This device's localStorage, shared by every window/scene of the app. */
function deviceStorage() {
  return { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } }
}

/** A mobile platform (no main process) whose vault file calls are observable. */
function mobileApi(files: Record<string, string> = {}) {
  const writeFile = vi.fn(async (path: string, text: string) => { files[path] = text })
  const deleteFile = vi.fn(async (path: string) => { Reflect.deleteProperty(files, path); return { ok: true as const } })
  const readFile = vi.fn(async (path: string) => {
    if (!(path in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return files[path]
  })
  return { api: { readFile, writeFile, deleteFile } as unknown as PlatformApi, files, writeFile, deleteFile, readFile }
}

describe('createRoutineRunLease', () => {
  it('desktop: delegates to the main-process lease owner', async () => {
    const acquireRoutineLease = vi.fn(async () => ({ granted: true }))
    const releaseRoutineLease = vi.fn(async () => undefined)
    const lease = createRoutineRunLease('/vault', { api: { acquireRoutineLease, releaseRoutineLease } as unknown as PlatformApi })

    await expect(lease.acquire()).resolves.toBe(true)
    await lease.release()
    expect(acquireRoutineLease).toHaveBeenCalledWith('/vault')
    expect(releaseRoutineLease).toHaveBeenCalledWith('/vault')
  })

  it('mobile: two windows on one device — one runner until its lease expires', async () => {
    const { api } = mobileApi()
    let now = Date.parse('2026-07-06T05:00:00.000Z')
    const first = createRoutineRunLease('/vault', { api, deviceId: 'device_ipad', holderId: 'scene-1', now: () => now, storage: deviceStorage() })
    const second = createRoutineRunLease('/vault', { api, deviceId: 'device_ipad', holderId: 'scene-2', now: () => now, storage: deviceStorage() })

    await expect(first.acquire()).resolves.toBe(true)
    await expect(second.acquire()).resolves.toBe(false)
    now += routineLeaseTtlMs
    await expect(second.acquire()).resolves.toBe(true)
    await expect(first.acquire()).resolves.toBe(false)
  })

  it('mobile: releasing the lease lets the other window take over at once', async () => {
    const { api } = mobileApi()
    const now = () => Date.parse('2026-07-06T05:00:00.000Z')
    const first = createRoutineRunLease('/vault', { api, deviceId: 'device_ipad', holderId: 'scene-1', now, storage: deviceStorage() })
    const second = createRoutineRunLease('/vault', { api, deviceId: 'device_ipad', holderId: 'scene-2', now, storage: deviceStorage() })

    await expect(first.acquire()).resolves.toBe(true)
    await first.release()
    await expect(second.acquire()).resolves.toBe(true)
  })

  it('mobile: the lease is device-local — nothing is written to the synced vault', async () => {
    const { api, writeFile } = mobileApi()
    let now = Date.parse('2026-07-06T05:00:00.000Z')
    const lease = createRoutineRunLease('/vault', { api, deviceId: 'device_phone', holderId: 'app', now: () => now, storage: deviceStorage() })

    for (let minute = 0; minute < 60; minute += 1) {
      await expect(lease.acquire()).resolves.toBe(true)
      now += 60_000
    }
    await lease.release()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('mobile: leases for different vaults are independent', async () => {
    const { api } = mobileApi()
    const now = () => Date.parse('2026-07-06T05:00:00.000Z')
    await expect(createRoutineRunLease('/vault-a', { api, deviceId: 'd', holderId: 'one', now, storage: deviceStorage() }).acquire()).resolves.toBe(true)
    await expect(createRoutineRunLease('/vault-b', { api, deviceId: 'd', holderId: 'two', now, storage: deviceStorage() }).acquire()).resolves.toBe(true)
  })

  it('keyed by vault id: one vault reached through two folder paths still has one runner; two vaults are independent', async () => {
    const { api } = mobileApi()
    const now = () => Date.parse('2026-07-06T05:00:00.000Z')
    const viaPath = createRoutineRunLease('/vaults/Work', { api, vaultId: 'vault_work', deviceId: 'd', holderId: 'one', now, storage: deviceStorage() })
    const viaMovedPath = createRoutineRunLease('/moved/Work', { api, vaultId: 'vault_work', deviceId: 'd', holderId: 'two', now, storage: deviceStorage() })
    const otherVault = createRoutineRunLease('/vaults/Work', { api, vaultId: 'vault_home', deviceId: 'd', holderId: 'three', now, storage: deviceStorage() })

    await expect(viaPath.acquire()).resolves.toBe(true)
    await expect(viaMovedPath.acquire()).resolves.toBe(false)
    await expect(otherVault.acquire()).resolves.toBe(true)
  })

  it('desktop: passes the vault id so the main process keys the lease by it', async () => {
    const acquireRoutineLease = vi.fn(async () => ({ granted: true }))
    const releaseRoutineLease = vi.fn(async () => undefined)
    const lease = createRoutineRunLease('/vault', { api: { acquireRoutineLease, releaseRoutineLease } as unknown as PlatformApi, vaultId: 'vault_x' })

    await lease.acquire()
    await lease.release()
    expect(acquireRoutineLease).toHaveBeenCalledWith('/vault', 'vault_x')
    expect(releaseRoutineLease).toHaveBeenCalledWith('/vault', 'vault_x')
  })

  it('the tracker mirror asks main for its own lease, and keeps a separate one on mobile', async () => {
    const acquireRoutineLease = vi.fn(async () => ({ granted: true }))
    const releaseRoutineLease = vi.fn(async () => undefined)
    const desktop = createRoutineRunLease('/vault', { api: { acquireRoutineLease, releaseRoutineLease } as unknown as PlatformApi, vaultId: 'vault_x', purpose: 'tracker-mirror' })
    await desktop.acquire()
    await desktop.release()
    expect(acquireRoutineLease).toHaveBeenCalledWith('/vault', 'vault_x', 'tracker-mirror')
    expect(releaseRoutineLease).toHaveBeenCalledWith('/vault', 'vault_x', 'tracker-mirror')

    const { api } = mobileApi()
    const now = () => Date.parse('2026-07-06T05:00:00.000Z')
    const routine = createRoutineRunLease('/vault', { api, vaultId: 'vault_x', deviceId: 'd', holderId: 'one', now, storage: deviceStorage() })
    const mirrorOne = createRoutineRunLease('/vault', { api, vaultId: 'vault_x', deviceId: 'd', holderId: 'two', now, storage: deviceStorage(), purpose: 'tracker-mirror' })
    const mirrorTwo = createRoutineRunLease('/vault', { api, vaultId: 'vault_x', deviceId: 'd', holderId: 'three', now, storage: deviceStorage(), purpose: 'tracker-mirror' })
    await expect(routine.acquire()).resolves.toBe(true)
    await expect(mirrorOne.acquire()).resolves.toBe(true)
    await expect(mirrorTwo.acquire()).resolves.toBe(false)
  })

  it('mobile without device-local storage: nothing runs (fail closed)', async () => {
    const { api } = mobileApi()
    await expect(createRoutineRunLease('/vault', { api, storage: null }).acquire()).resolves.toBe(false)
  })

  it('mobile does not read or delete a vault lease file an older build left behind', async () => {
    const now = Date.parse('2026-07-06T05:00:00.000Z')
    const body = (expiresAt: number) => serializeRoutineLease({ format: 'poutine.routine-lease.v1', deviceId: 'device_old', holderId: 'old', acquiredAt: new Date(now - 60_000).toISOString(), expiresAt: new Date(expiresAt).toISOString() })
    const path = '/vault/settings/routine-lease.json'
    for (const text of [body(now + 60_000), body(now - 1), '{"note":"not a lease"}']) {
      const mobile = mobileApi({ [path]: text })
      await expect(createRoutineRunLease('/vault', { api: mobile.api, deviceId: 'd', holderId: 'h', now: () => now, storage: deviceStorage() }).acquire()).resolves.toBe(true)
      expect(mobile.readFile).not.toHaveBeenCalled()
      expect(mobile.deleteFile).not.toHaveBeenCalled()
      expect(mobile.files[path]).toBe(text)
    }
  })
})
