// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const chats = vi.hoisted(() => ({ metadata: null as unknown, reason: null as string | null }))
vi.mock('../services/chatVault', () => ({
  loadVaultChatMetadata: async () => chats.metadata,
  chatLockReason: () => chats.reason,
}))

import { chatOwnerLock, sourceLockedMessage } from './chatSourceLock'

describe('the source lock keyed on its chat', () => {
  it('names the device that owns the chat, and says nothing for an own, absent or missing chat id', async () => {
    chats.metadata = { title: 'Chat' }
    chats.reason = 'Studio Mac'
    await expect(chatOwnerLock('/vault', 'chat_a')).resolves.toBe('Studio Mac')
    chats.reason = null
    await expect(chatOwnerLock('/vault', 'chat_a')).resolves.toBeNull()
    chats.metadata = null
    await expect(chatOwnerLock('/vault', 'chat_a')).resolves.toBeNull()
    await expect(chatOwnerLock('/vault', undefined)).resolves.toBeNull()
  })

  it('words the refusal for a source', () => {
    expect(sourceLockedMessage('Studio Mac')).toBe("This source belongs to a chat started on Studio Mac, so it's read-only here.")
  })
})
