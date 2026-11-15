import { describe, expect, it, vi } from 'vitest'
import { createMlxLlmEngine, type MlxLlmEngineBridge, type MlxLlmEngineDiagnosticsBridge } from './mlxLlmEngine'

vi.mock('../../platform/capacitorPlatformApi', () => ({
  PoutineMLX: {
    getModelState: vi.fn(),
    downloadModel: vi.fn(),
    warmModel: vi.fn(),
    unloadModel: vi.fn(),
    runPrompt: vi.fn(),
  },
  PoutineDiagnostics: {
    snapshotMemory: vi.fn(async () => ({ ok: true as const })),
  },
}))

function fakeBridge(overrides: Partial<MlxLlmEngineBridge> = {}): MlxLlmEngineBridge {
  return {
    getModelState: vi.fn(async () => ({ modelId: 'x', state: 'installed' })),
    downloadModel: vi.fn(async () => ({ ok: true as const, state: 'installed' })),
    warmModel: vi.fn(async () => ({ ok: true as const, state: 'loaded' })),
    unloadModel: vi.fn(async () => ({ ok: true as const })),
    runPrompt: vi.fn(async () => ({ text: 'hi', modelId: 'x', durationSeconds: 1 })),
    ...overrides,
  }
}

function fakeDiagnostics(overrides: Partial<MlxLlmEngineDiagnosticsBridge> = {}): MlxLlmEngineDiagnosticsBridge {
  return { snapshotMemory: vi.fn(async () => ({ ok: true as const })), ...overrides }
}

describe('createMlxLlmEngine', () => {
  it('is a local engine', () => {
    expect(createMlxLlmEngine(fakeBridge(), fakeDiagnostics()).local).toBe(true)
  })

  it.each([
    ['notInstalled', 'needsDownload'],
    ['downloading', 'downloading'],
    ['installed', 'ready'],
    ['loading', 'ready'],
    ['loaded', 'ready'],
    ['error', 'unavailable'],
  ] as const)('maps model state %s to availability %s', async (modelState, expectedState) => {
    const getModelState = vi.fn(async () => ({ modelId: 'x', state: modelState }))
    const engine = createMlxLlmEngine(fakeBridge({ getModelState }), fakeDiagnostics())
    const availability = await engine.availability('x')
    expect(availability.state).toBe(expectedState)
  })

  it('availability() with no modelId is ready without calling the bridge', async () => {
    const getModelState = vi.fn()
    const engine = createMlxLlmEngine(fakeBridge({ getModelState }), fakeDiagnostics())
    await expect(engine.availability()).resolves.toEqual({ state: 'ready' })
    expect(getModelState).not.toHaveBeenCalled()
  })

  it('prepare refuses a catalog model that does not fit before any download or warm', async () => {
    const downloadModel = vi.fn()
    const warmModel = vi.fn()
    const getModelState = vi.fn()
    const engine = createMlxLlmEngine(
      fakeBridge({ downloadModel, warmModel, getModelState }),
      fakeDiagnostics({ snapshotMemory: vi.fn(async () => ({ availableMemoryBytes: 1 })) }),
    )
    await expect(engine.prepare('mlx-community/Qwen3-4B-4bit')).rejects.toThrow('Out of memory.')
    expect(getModelState).not.toHaveBeenCalled()
    expect(downloadModel).not.toHaveBeenCalled()
    expect(warmModel).not.toHaveBeenCalled()
  })

  it('prepare downloads only when not already installed, then always warms', async () => {
    const downloadModel = vi.fn(async () => ({ ok: true as const, state: 'installed' }))
    const warmModel = vi.fn(async () => ({ ok: true as const, state: 'loaded' }))
    const notInstalled = createMlxLlmEngine(
      fakeBridge({ getModelState: vi.fn(async () => ({ modelId: 'x', state: 'notInstalled' })), downloadModel, warmModel }),
      fakeDiagnostics(),
    )
    await notInstalled.prepare('x')
    expect(downloadModel).toHaveBeenCalledWith({ modelId: 'x' })
    expect(warmModel).toHaveBeenCalledWith({ modelId: 'x' })

    downloadModel.mockClear()
    warmModel.mockClear()
    const installed = createMlxLlmEngine(
      fakeBridge({ getModelState: vi.fn(async () => ({ modelId: 'x', state: 'installed' })), downloadModel, warmModel }),
      fakeDiagnostics(),
    )
    await installed.prepare('x')
    expect(downloadModel).not.toHaveBeenCalled()
    expect(warmModel).toHaveBeenCalledWith({ modelId: 'x' })
  })

  it('stream() checks the per-model memory floor before running, then yields one done chunk', async () => {
    const snapshotMemory = vi.fn(async () => ({ availableMemoryBytes: 4 * 1024 * 1024 * 1024 }))
    const runPrompt = vi.fn(async () => ({ text: 'hello there', modelId: 'mlx-community/Qwen2.5-1.5B-Instruct-4bit', durationSeconds: 1 }))
    const engine = createMlxLlmEngine(fakeBridge({ runPrompt }), fakeDiagnostics({ snapshotMemory }))
    const chunks: unknown[] = []
    for await (const chunk of engine.stream(
      [{ role: 'user', content: 'hi' }],
      { modelId: 'mlx-community/Qwen2.5-1.5B-Instruct-4bit' },
    )) chunks.push(chunk)
    expect(snapshotMemory).toHaveBeenCalled()
    expect((chunks as Array<{ content: string }>).map((chunk) => chunk.content)).toEqual(['hello there'])
  })

  it('stream() rejects when available memory is below the model floor, without calling runPrompt', async () => {
    const snapshotMemory = vi.fn(async () => ({ availableMemoryBytes: 1 }))
    const runPrompt = vi.fn()
    const engine = createMlxLlmEngine(fakeBridge({ runPrompt }), fakeDiagnostics({ snapshotMemory }))
    const iterate = async () => {
      for await (const _chunk of engine.stream([{ role: 'user', content: 'hi' }], { modelId: 'mlx-community/Qwen3-4B-4bit' })) {
        // draining
      }
    }
    await expect(iterate()).rejects.toThrow('Out of memory.')
    expect(runPrompt).not.toHaveBeenCalled()
  })

  it('unload() forwards a specific model id, or {} to unload everything', async () => {
    const unloadModel = vi.fn(async () => ({ ok: true as const }))
    const engine = createMlxLlmEngine(fakeBridge({ unloadModel }), fakeDiagnostics())
    await engine.unload('x')
    expect(unloadModel).toHaveBeenCalledWith({ modelId: 'x' })
    await engine.unload()
    expect(unloadModel).toHaveBeenCalledWith({})
  })

  it('estimateMemory reads the on-device model catalog and is null for an unknown model', () => {
    const engine = createMlxLlmEngine(fakeBridge(), fakeDiagnostics())
    expect(engine.estimateMemory('mlx-community/Qwen3.5-2B-4bit', 2048)).not.toBeNull()
    expect(engine.estimateMemory('does-not-exist', 2048)).toBeNull()
  })
})
