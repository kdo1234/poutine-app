import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const applyRemoteSyncConfigToHelper = vi.fn(async () => ({ ok: true }))
const loadRemoteSyncConfig = vi.fn()
vi.mock('./remoteSyncAdapter', () => ({ applyRemoteSyncConfigToHelper: (...args: unknown[]) => applyRemoteSyncConfigToHelper(...(args as [])) }))
vi.mock('../services/remoteSyncConfig', () => ({
  loadRemoteSyncConfig: (...args: unknown[]) => loadRemoteSyncConfig(...args),
  remoteSyncAvailable: () => true,
}))

import { useRemoteSyncBoot } from './useRemoteSyncBoot'

describe('useRemoteSyncBoot', () => {
  beforeEach(() => {
    applyRemoteSyncConfigToHelper.mockClear()
    loadRemoteSyncConfig.mockReset()
  })

  it('sends an explicit disable when the opened vault has no remote config', async () => {
    loadRemoteSyncConfig.mockResolvedValue(null)
    renderHook(() => useRemoteSyncBoot({ enabled: true, vaultPath: '/vaults/B', vaultId: 'vault_b' }))
    await waitFor(() => expect(applyRemoteSyncConfigToHelper).toHaveBeenCalledWith(null, null))
  })

  it('applies the configured remote for the opened vault; main fills in the stored token by vault key', async () => {
    loadRemoteSyncConfig.mockResolvedValue({ remoteUrl: 'https://example.com/a.git' })
    renderHook(() => useRemoteSyncBoot({ enabled: true, vaultPath: '/vaults/A', vaultId: 'vault_a' }))
    await waitFor(() => expect(applyRemoteSyncConfigToHelper).toHaveBeenCalledWith({ remoteUrl: 'https://example.com/a.git' }, { vaultKey: 'vault_a' }))
  })
})
