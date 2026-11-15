import { describe, expect, it, vi } from 'vitest'
import { engineReply, type LlmEngine } from './engineTypes'
import { createLoadedModelGuard } from './loadedModelGuard'

function fakeEngine(id: string): LlmEngine & { prepare: ReturnType<typeof vi.fn>; unload: ReturnType<typeof vi.fn> } {
  return {
    id,
    label: id,
    local: true,
    availability: async () => ({ state: 'ready' }),
    prepare: vi.fn(async () => undefined),
    // eslint-disable-next-line require-yield
    stream: async function* () { return engineReply('', 0) },
    unload: vi.fn(async () => undefined),
    estimateMemory: () => null,
  }
}

describe('createLoadedModelGuard', () => {
  it('keeps one on-device LLM resident: unloads the previous model (any engine) before preparing another', async () => {
    const guard = createLoadedModelGuard()
    const mlx = fakeEngine('mlx-swift')
    const fm = fakeEngine('apple-fm')
    await guard.load(mlx, 'qwen-2b')
    expect(mlx.prepare).toHaveBeenCalledWith('qwen-2b', undefined)
    await guard.load(mlx, 'qwen-2b')
    expect(mlx.prepare).toHaveBeenCalledTimes(1)
    await guard.load(mlx, 'gemma-e2b')
    expect(mlx.unload).toHaveBeenCalledWith('qwen-2b')
    await guard.load(fm, 'system')
    expect(mlx.unload).toHaveBeenLastCalledWith('gemma-e2b')
    expect(guard.current()).toEqual({ engineId: 'apple-fm', modelId: 'system' })
  })

  it('does not track remote engines and forgets a model after unloadAll', async () => {
    const guard = createLoadedModelGuard()
    const remote = { ...fakeEngine('ollama'), local: false }
    const mlx = fakeEngine('mlx-swift')
    await guard.load(mlx, 'a')
    await guard.load(remote, 'qwen3.6:27b')
    expect(mlx.unload).not.toHaveBeenCalled()
    await guard.unloadAll()
    expect(mlx.unload).toHaveBeenCalledWith('a')
    expect(guard.current()).toBeNull()
  })
})
