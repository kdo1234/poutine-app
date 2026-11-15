import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../domain/types'
import { modelResponsePreview } from '../domain/modelResponseLog'
import { ModelInvocationTracker, usageRecordLogEntry } from './modelInvocationTracking'

const messages: ChatMessage[] = [{
  id: 'msg_1',
  role: 'user',
  content: 'Summarize the meeting.',
  createdAt: '2026-05-18T10:00:00.000Z',
}]

describe('ModelInvocationTracker', () => {
  it('records timing, tokens, request options, and parallel request counts', () => {
    let ms = 1_000
    let tick = 0
    const tracker = new ModelInvocationTracker({
      ms: () => ms,
      iso: () => `2026-05-18T10:00:0${tick++}.000Z`,
    })

    const first = tracker.begin({
      source: 'eval',
      config: { provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://localhost:11434' },
      messages,
      requestOptions: { ollamaOptions: { temperature: 0, num_ctx: 2048 } },
      sessionId: 'session_1',
    })
    ms += 25
    const second = tracker.begin({
      source: 'pairs',
      config: { provider: 'ollama', model: 'qwen3.6:27b' },
      messages,
    })

    ms += 75
    const secondRecord = second.finish({ content: 'ok', inputTokens: 12, outputTokens: 3, latencyMs: 70 })
    ms += 100
    const firstRecord = first.finish({ content: 'done', inputTokens: 20, outputTokens: 4, cachedTokens: 2, latencyMs: 180 })

    expect(secondRecord.openParallelRequestsAtStart).toBe(1)
    expect(secondRecord.openParallelRequestsPeak).toBe(2)
    expect(secondRecord.openParallelRequestsAtEnd).toBe(1)
    expect(secondRecord.durationMs).toBe(75)

    expect(firstRecord.source).toBe('eval')
    expect(firstRecord.baseUrl).toBe('http://localhost:11434')
    expect(firstRecord.inputTokens).toBe(20)
    expect(firstRecord.outputTokens).toBe(4)
    expect(firstRecord.cachedTokens).toBe(2)
    expect(firstRecord.promptCharacters).toBeGreaterThan(0)
    expect(firstRecord.responseCharacters).toBe(4)
    expect(firstRecord.openParallelRequestsAtStart).toBe(0)
    expect(firstRecord.openParallelRequestsAtEnd).toBe(0)
    expect(firstRecord.requestOptions).toEqual({ ollamaOptions: { temperature: 0, num_ctx: 2048 } })

    expect(usageRecordLogEntry(firstRecord)).toMatchObject({
      event: 'model.invocation',
      model: 'qwen3.6:27b',
      durationMs: 200,
      openParallelRequestsPeak: 1,
    })
  })

  it('records failed invocations and closes the open request count', () => {
    let ms = 50
    const tracker = new ModelInvocationTracker({
      ms: () => ms,
      iso: () => '2026-05-18T10:00:00.000Z',
    })
    const invocation = tracker.begin({
      source: 'chat',
      config: { provider: 'ollama', model: 'qwen3.6:27b' },
      messages,
    })
    ms += 30
    const record = invocation.fail(new Error('fetch failed'))

    expect(record.status).toBe('error')
    expect(record.error).toBe('fetch failed')
    expect(record.outputTokens).toBe(0)
    expect(record.durationMs).toBe(30)
    expect(record.openParallelRequestsAtEnd).toBe(0)
    expect(tracker.openParallelRequests).toBe(0)
  })

  it('returns the original record if completion is reported twice', () => {
    const tracker = new ModelInvocationTracker({
      ms: () => 100,
      iso: () => '2026-05-18T10:00:00.000Z',
    })
    const invocation = tracker.begin({
      source: 'chat',
      config: { provider: 'ollama', model: 'qwen3.6:27b' },
      messages,
    })

    const first = invocation.finish({ content: 'done', inputTokens: 8, outputTokens: 2, latencyMs: 12 })
    const second = invocation.fail(new Error('late cancellation'))

    expect(second).toBe(first)
    expect(second.status).toBe('ok')
    expect(tracker.openParallelRequests).toBe(0)
  })
})

describe('modelResponsePreview', () => {
  it('carries the same sanitized request options as the finished log, never tool definitions (B19)', () => {
    const preview = modelResponsePreview(
      { provider: 'anthropic', model: 'claude-sonnet-4-6' },
      { content: 'x', inputTokens: 1, outputTokens: 1, latencyMs: 1 } as Parameters<typeof modelResponsePreview>[1],
      { ollamaThink: true, anthropicTools: [{ name: 'secret_tool' }] } as unknown as Parameters<typeof modelResponsePreview>[2],
    )
    expect(preview.request_options).toEqual({ ollamaThink: true })
    expect(JSON.stringify(preview)).not.toContain('secret_tool')
  })
})
