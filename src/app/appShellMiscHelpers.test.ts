// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makeReloadVaultFromDisk } from './appShellMiscHelpers'

const mocks = vi.hoisted(() => ({
  loadVault: vi.fn(),
  loadVaultSettings: vi.fn(),
  loadOfficialTaskExtractorConfig: vi.fn(),
}))

vi.mock('../services/vault', () => ({
  loadFullVaultForReindex: mocks.loadVault,
}))

vi.mock('../services/vaultSettings', () => ({
  loadVaultSettings: mocks.loadVaultSettings,
}))

vi.mock('../services/taskExtractorConfig', () => ({
  loadOfficialTaskExtractorConfig: mocks.loadOfficialTaskExtractorConfig,
}))

describe('makeReloadVaultFromDisk', () => {
  it('flushes pending saves before loading the vault from disk', async () => {
    const calls: string[] = []
    mocks.loadVault.mockImplementation(async () => {
      calls.push('load')
      return { sessions: [], objects: [], errors: [] }
    })
    mocks.loadVaultSettings.mockResolvedValue({ systemPrompt: '', currentUserId: '' })
    mocks.loadOfficialTaskExtractorConfig.mockResolvedValue({})
    const flushUnsavedData = vi.fn(async () => {
      calls.push('flush')
    })
    const applyLoadedVault = vi.fn()
    const reloadVaultFromDisk = makeReloadVaultFromDisk({
      vaultPath: '/vault',
      vaultOpsRef: { current: { applyLoadedVault } },
      flushUnsavedData,
      setWorkspaceReady: vi.fn(),
    })

    await reloadVaultFromDisk()

    expect(flushUnsavedData).toHaveBeenCalledWith('reload-vault-from-disk')
    expect(calls).toEqual(['flush', 'load'])
    expect(applyLoadedVault).toHaveBeenCalled()
  })
})
