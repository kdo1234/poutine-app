import { afterEach, describe, expect, it, vi } from 'vitest'
import { appleFoundationModelsChatProvider } from './appleFoundationModelsChatProvider'
import { createAppleFoundationModelsLlmEngine } from './engines/appleFoundationModelsLlmEngine'
import { registerLlmEngine } from './engines/engineRegistry'
import { chatProviderFor, registerChatProvider } from './chatProvider'
import { harnessRegistry } from '../domain/harnessRegistry'

const config = { provider: 'apple-fm', model: 'apple-fm' } as const
const messages = [{ id: 'm1', role: 'user', content: 'hi', createdAt: '' }] as never

const cleanups: Array<() => void> = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

function withEngine(availability: { available: boolean; reason?: string }) {
  const respond = vi.fn(async () => ({ text: 'hello' }))
  cleanups.push(registerLlmEngine(createAppleFoundationModelsLlmEngine({ availability: async () => availability, respond })))
  return respond
}

describe('appleFoundationModelsChatProvider', () => {
  it('is the local adapter for apple-fm, described in the harness registry', () => {
    cleanups.push(registerChatProvider(appleFoundationModelsChatProvider))
    expect(chatProviderFor('apple-fm')).toBe(appleFoundationModelsChatProvider)
    expect(appleFoundationModelsChatProvider.local).toBe(true)
    expect(harnessRegistry['apple-fm'].locality).toBe('local')
  })

  it('completes through the registered engine when the device can run it', async () => {
    const respond = withEngine({ available: true })
    const reply = await appleFoundationModelsChatProvider.complete({ config, messages })
    expect(reply.content).toBe('hello')
    expect(respond).toHaveBeenCalledOnce()
  })

  it('says why the device cannot run it, without calling the model', async () => {
    const respond = withEngine({ available: false, reason: 'deviceNotEligible' })
    await expect(appleFoundationModelsChatProvider.complete({ config, messages })).rejects.toThrow('Apple Intelligence is not supported on this device.')
    expect(respond).not.toHaveBeenCalled()
  })

  it('refuses when no engine is registered', async () => {
    await expect(appleFoundationModelsChatProvider.complete({ config, messages })).rejects.toThrow('not available on this device')
  })
})
