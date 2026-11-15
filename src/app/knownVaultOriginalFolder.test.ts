// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from '../platform/platformApiTypes'
import { knownVaultOriginalFolder } from './knownVaultOriginalFolder'

const logged = vi.hoisted(() => [] as string[])
vi.mock('../services/logger', async () => {
  const actual = await vi.importActual<typeof import('../services/logger')>('../services/logger')
  return { ...actual, logRuntimeError: (event: string) => { logged.push(event) } }
})

const settings = { vaults: { vault_alpha: { id: 'vault_alpha', name: 'Alpha', path: '/vaults/Alpha' } } }

function api(trusted: boolean): PlatformApi {
  return {
    readAppSettings: vi.fn(async () => settings),
    trustKnownVault: vi.fn(async (root: string) => {
      if (!trusted) throw new Error('gone')
      return { root, vaultId: 'vault_alpha' }
    }),
  } as unknown as PlatformApi
}

describe('knownVaultOriginalFolder (M2 copied vaults)', () => {
  it('names the registered folder when it still carries the id', async () => {
    await expect(knownVaultOriginalFolder('vault_alpha', '/copies/Alpha', () => api(true))).resolves.toBe('/vaults/Alpha')
  })

  it('is null for the registered folder itself, an unknown id, or a folder that lost the id (moved vault)', async () => {
    await expect(knownVaultOriginalFolder('vault_alpha', '/vaults/Alpha/', () => api(true))).resolves.toBeNull()
    await expect(knownVaultOriginalFolder('vault_other', '/copies/Other', () => api(true))).resolves.toBeNull()
    await expect(knownVaultOriginalFolder('vault_alpha', '/moved/Alpha', () => api(false))).resolves.toBeNull()
    expect(logged).toContain('vault.trust_known_read_failed')
  })
})
