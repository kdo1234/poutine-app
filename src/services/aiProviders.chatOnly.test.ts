import { describe, expect, it } from 'vitest'
import type { ChatMessage, ProviderKind } from '../domain/types'
import { runModel } from './aiProviders'

const hello: ChatMessage[] = [{ id: 'msg_golden01', role: 'user', content: 'hello', createdAt: '2026-01-01T00:00:00.000Z' }]

describe('runModel and chat-only models (A3a)', () => {
  it.each<ProviderKind>(['claude-code', 'copilot', 'codex'])('%s is refused with a message that names the provider and says chat only', async (provider) => {
    await expect(runModel({ provider, model: provider }, hello)).rejects.toThrow(new RegExp(`${provider} works in chat only`, 'u'))
  })
})
