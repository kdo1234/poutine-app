import { describe, expect, it } from 'vitest'
import {
  engineReply,
  estimateLlmMemory,
  memoryFits,
  type EngineAvailability,
  type LlmEngine,
  type SpeechEngine,
  type SpeechStreamEvent,
} from './engineTypes'
import type { ChatStreamEvent } from '../chatProvider'

const GiB = 1024 ** 3

describe('engine interfaces', () => {
  it('estimates LLM memory as weights + KV cache at the chosen context + overhead', () => {
    const estimate = estimateLlmMemory({ weightsBytes: 2 * GiB, kvBytesPerToken: 64 * 1024, contextTokens: 8192 })
    expect(estimate.weightsBytes).toBe(2 * GiB)
    expect(estimate.kvCacheBytes).toBe(64 * 1024 * 8192)
    expect(estimate.overheadBytes).toBeGreaterThan(0)
    expect(estimate.totalBytes).toBe(estimate.weightsBytes + estimate.kvCacheBytes + estimate.overheadBytes)
  })

  it('only fits when available memory covers the estimate plus a safety margin', () => {
    const estimate = estimateLlmMemory({ weightsBytes: 2 * GiB, kvBytesPerToken: 0, contextTokens: 0, overheadBytes: 0 })
    expect(memoryFits(estimate, 4 * GiB)).toBe(true)
    expect(memoryFits(estimate, 2 * GiB)).toBe(false)
    expect(memoryFits(estimate, 2.4 * GiB, { marginBytes: 512 * 1024 * 1024 })).toBe(false)
    expect(memoryFits(estimate, 2.6 * GiB, { marginBytes: 512 * 1024 * 1024 })).toBe(true)
  })

  it('lets a fake speech engine and LLM engine satisfy the interfaces', async () => {
    const ready: EngineAvailability = { state: 'ready', languages: ['en-US'] }
    const events: SpeechStreamEvent[] = []
    const speech: SpeechEngine = {
      id: 'fake-speech',
      label: 'Fake speech',
      local: true,
      availability: async () => ready,
      prepare: async ({ onProgress }) => onProgress?.({ phase: 'download', fraction: 1 }),
      startStream: async ({ onEvent }) => {
        onEvent({ type: 'volatile', text: 'hel' })
        onEvent({ type: 'final', text: 'Hello.' })
        return { stop: async () => onEvent({ type: 'end' }), cancel: async () => undefined }
      },
      unload: async () => undefined,
      estimateMemory: () => null,
    }
    const handle = await speech.startStream({ language: 'en-US', onEvent: (event) => events.push(event) })
    await handle.stop()
    expect(events.map((event) => event.type)).toEqual(['volatile', 'final', 'end'])

    const llm: LlmEngine = {
      id: 'fake-llm',
      label: 'Fake LLM',
      local: true,
      availability: async () => ready,
      prepare: async () => undefined,
      async *stream() {
        yield engineReply('H', 0)
        const final = engineReply('Hi', 0)
        yield final
        return final
      },
      unload: async () => undefined,
      estimateMemory: (_modelId, contextTokens) => estimateLlmMemory({ weightsBytes: GiB, kvBytesPerToken: 1024, contextTokens }),
    }
    const chunks: ChatStreamEvent[] = []
    for await (const chunk of llm.stream([{ role: 'user', content: 'hi' }], { modelId: 'x' })) chunks.push(chunk)
    expect(chunks.map((chunk) => chunk.content)).toEqual(['H', 'Hi'])
    expect(llm.estimateMemory('x', 2048)?.kvCacheBytes).toBe(2048 * 1024)
  })
})
