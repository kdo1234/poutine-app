import { afterEach, describe, expect, it, vi } from 'vitest'
import { platformMountedVaultSyncRegistry } from './mountedVaultSyncRegistry'

afterEach(() => { Reflect.deleteProperty(window, 'poutine') })

describe('platformMountedVaultSyncRegistry', () => {
  it('registers each mounted vault with the platform LAN sync (a sync context per vault)', async () => {
    const lanSyncMountRepo = vi.fn(async () => ({ ok: true }))
    const lanSyncUnmountRepo = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { lanSyncMountRepo, lanSyncUnmountRepo } })

    const registry = platformMountedVaultSyncRegistry()
    await registry?.register({ vaultId: 'vault_b', path: '/vaults/B' })
    await registry?.unregister({ vaultId: 'vault_b', path: '/vaults/B' })
    expect(lanSyncMountRepo).toHaveBeenCalledExactlyOnceWith('/vaults/B')
    expect(lanSyncUnmountRepo).toHaveBeenCalledExactlyOnceWith('/vaults/B')
  })

  it('is absent where the platform has no per-vault sync', () => {
    Object.defineProperty(window, 'poutine', { configurable: true, value: {} })
    expect(platformMountedVaultSyncRegistry()).toBeUndefined()
  })
})
