import { describe, expect, it, vi } from 'vitest'
import { drainChatStream } from './chatProvider'
import { mobileMlxChatProvider } from './mobileMlxChatProvider'

const runPrompt = vi.fn(async () => ({ text: 'hello there', modelId: 'm', durationSeconds: 2 }))

vi.mock('../platform/capacitorPlatformApi', () => ({
  PoutineDiagnostics: { snapshotMemory: vi.fn(async () => ({ availableMemoryBytes: 8 * 1024 ** 3 })) },
  PoutineMLX: { runPrompt: (...args: unknown[]) => runPrompt(...(args as [])) },
}))

const request = {
  config: { provider: 'mlx' as const, model: 'mlx-community/Qwen2.5-1.5B-Instruct-4bit' },
  messages: [{ id: 'm1', role: 'user' as const, content: 'hi', createdAt: '2000-01-01T00:00:00.000Z' }],
}

describe('mobileMlxChatProvider', () => {
  it('complete returns the plugin text with the metered duration', async () => {
    const response = await mobileMlxChatProvider.complete(request)
    expect(response.content).toBe('hello there')
    expect(response.latencyMs).toBe(2000)
    expect(runPrompt).toHaveBeenCalledTimes(1)
  })

  it('stream yields the one reply and returns it', async () => {
    const final = await drainChatStream(mobileMlxChatProvider.stream(request))
    expect(final.content).toBe('hello there')
  })
})
