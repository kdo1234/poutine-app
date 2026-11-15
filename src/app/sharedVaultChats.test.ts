import type { PlatformApi } from '../platform/platformApiTypes'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applySharedVaultChatPolicy } from './sharedVaultChats'

describe('applySharedVaultChatPolicy', () => {
  const keepChatsLocal = vi.fn(async () => ({ ok: true }))
  beforeEach(() => {
    keepChatsLocal.mockClear()
    window.poutine = { keepChatsLocal } as unknown as PlatformApi
  })

  it('keeps chats local only in a vault marked shared', async () => {
    await applySharedVaultChatPolicy('/vault', { sharedVault: true })
    expect(keepChatsLocal).toHaveBeenCalledWith('/vault')
    keepChatsLocal.mockClear()
    await applySharedVaultChatPolicy('/vault', {})
    await applySharedVaultChatPolicy('/vault', { sharedVault: false })
    expect(keepChatsLocal).not.toHaveBeenCalled()
  })

  it('lets a failure reach the caller', async () => {
    keepChatsLocal.mockRejectedValueOnce(new Error('read-only folder'))
    await expect(applySharedVaultChatPolicy('/vault', { sharedVault: true })).rejects.toThrow('read-only folder')
  })
})
