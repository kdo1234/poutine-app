import { describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '../domain/types'
import { OllamaModelQueue } from './ollamaModelQueue'
import type { OllamaModelInventory } from './ai'
import { deferred } from '../test/recordFixtures'

const qwen25: ModelConfig = { provider: 'ollama', model: 'qwen2.5:32b', baseUrl: 'http://localhost:11434' }
const qwen36: ModelConfig = { provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://localhost:11434' }

function inventory(loaded: string[]): OllamaModelInventory {
  return {
    baseUrl: 'http://localhost:11434',
    installed: [
      { name: 'qwen2.5:32b', model: 'qwen2.5:32b' },
      { name: 'qwen3.6:27b', model: 'qwen3.6:27b' },
    ],
    loaded: loaded.map((name) => ({ name, model: name })),
    checkedAt: '2026-05-17T00:00:00.000Z',
  }
}



describe('OllamaModelQueue', () => {
  it('lets requests for the same loaded model run concurrently', async () => {
    const first = deferred<string>()
    const started: string[] = []
    const queue = new OllamaModelQueue({
      listModels: vi.fn(async () => inventory(['qwen2.5:32b'])),
      unloadModel: vi.fn(async () => undefined),
      warmModel: vi.fn(async () => undefined),
    })

    const one = queue.withModel(qwen25, async () => {
      started.push('one')
      return first.promise
    })
    await Promise.resolve()
    const two = queue.withModel(qwen25, async () => {
      started.push('two')
      return 'two'
    })

    await vi.waitFor(() => expect(started).toEqual(['one', 'two']))
    first.resolve('one')
    await expect(Promise.all([one, two])).resolves.toEqual(['one', 'two'])
  })

  it('waits for active requests, unloads the old model, and warms the new model before switching', async () => {
    const first = deferred<string>()
    const events: string[] = []
    const listModels = vi
      .fn()
      .mockResolvedValueOnce(inventory(['qwen2.5:32b']))
      .mockResolvedValueOnce(inventory(['qwen2.5:32b']))
    const unloadModel = vi.fn(async (model: ModelConfig) => {
      events.push(`unload:${model.model}`)
    })
    const warmModel = vi.fn(async (model: ModelConfig) => {
      events.push(`warm:${model.model}`)
    })
    const queue = new OllamaModelQueue({ listModels, unloadModel, warmModel })

    const one = queue.withModel(qwen25, async () => {
      events.push('start:first')
      return first.promise
    })
    await vi.waitFor(() => expect(events).toEqual(['warm:qwen2.5:32b', 'start:first']))
    const two = queue.withModel(qwen36, async () => {
      events.push('start:second')
      return 'second'
    })

    await vi.waitFor(() => expect(events).toEqual(['warm:qwen2.5:32b', 'start:first']))
    first.resolve('first')

    await expect(Promise.all([one, two])).resolves.toEqual(['first', 'second'])
    expect(events).toEqual(['warm:qwen2.5:32b', 'start:first', 'unload:qwen2.5:32b', 'warm:qwen3.6:27b', 'start:second'])
  })

  it('restarts Ollama and retries the switch when loading fails', async () => {
    const listModels = vi.fn(async () => inventory([]))
    const warmModel = vi
      .fn()
      .mockRejectedValueOnce(new Error('signal is aborted without reason'))
      .mockResolvedValueOnce(undefined)
    const restartOllama = vi.fn(async () => ({ ok: true as const }))
    const queue = new OllamaModelQueue({
      listModels,
      warmModel,
      unloadModel: vi.fn(async () => undefined),
      restartOllama,
      delay: vi.fn(async () => undefined),
    })

    await queue.ensureModel(qwen36)

    expect(restartOllama).toHaveBeenCalledOnce()
    expect(warmModel).toHaveBeenCalledTimes(2)
  })

  it('rechecks Ollama after idle so externally loaded models are unloaded', async () => {
    const listModels = vi
      .fn()
      .mockResolvedValueOnce(inventory([]))
      .mockResolvedValueOnce(inventory(['qwen2.5:32b', 'qwen3.6:27b']))
    const unloadModel = vi.fn(async () => undefined)
    const queue = new OllamaModelQueue({
      listModels,
      unloadModel,
      warmModel: vi.fn(async () => undefined),
    })

    await queue.withModel(qwen25, async () => 'first')
    await queue.withModel(qwen25, async () => 'second')

    expect(listModels).toHaveBeenCalledTimes(2)
    expect(unloadModel).toHaveBeenCalledWith(expect.objectContaining({ model: 'qwen3.6:27b' }))
  })
})
