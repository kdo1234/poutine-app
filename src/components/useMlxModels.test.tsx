import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setDeviceClass } from '../app/deviceClass'
import { modelAvailabilityError, resetMlxAvailabilityForTests } from '../domain/modelAvailability'
import { reportOsReachability, resetReachabilityForTests } from '../domain/networkReachability'
import { applyMlxModelStateEvent, useMlxModels } from './useMlxModels'
import { at } from '../test/at';

const mocks = vi.hoisted(() => ({
  listModels: vi.fn(),
  downloadModel: vi.fn(),
  deleteModel: vi.fn(),
  unloadModel: vi.fn(),
  cancelDownload: vi.fn(),
  addListener: vi.fn(),
  snapshotMemory: vi.fn(async () => ({ availableMemoryBytes: 6 * 1024 ** 3 })),
}))

vi.mock('../platform/capacitorPlatformApi', () => ({
  PoutineMLX: mocks,
  PoutineDiagnostics: { snapshotMemory: mocks.snapshotMemory },
}))

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(() => mocks),
}))

type Selection = { provider: string; model: string }
type ModelStateEvent = { modelId: string; state: string; errorMessage?: string }

let onModelState: ((data: ModelStateEvent) => void) | null = null

/** The selection after the hook's latest setSelectedModel call, applied to `current`. */
function appliedSelection(setSelectedModel: ReturnType<typeof vi.fn>, current: Selection): Selection {
  const next = setSelectedModel.mock.calls.at(-1)?.[0] as Selection | ((value: Selection) => Selection)
  return typeof next === 'function' ? next(current) : next
}

async function rejectDownloadThenList(secondState: 'notInstalled' | 'installed') {
  const modelId = 'mlx-community/Llama-3.2-3B-Instruct-4bit'
  mocks.downloadModel.mockRejectedValue(new Error('disk full'))
  mocks.listModels
    .mockResolvedValueOnce({ models: [{ id: modelId, displayName: 'Llama', state: 'notInstalled' }] })
    .mockResolvedValueOnce({ models: [{ id: modelId, displayName: 'Llama', state: secondState }] })
  const rendered = renderHook(() => useMlxModels({
    selectedModel: { provider: 'mlx', model: 'mlx-community/Qwen3.5-2B-4bit' },
    setSelectedModel: vi.fn(),
    selectedModelChangedBeforeSettingsLoadRef: { current: true },
  }))
  await waitFor(() => expect(rendered.result.current.mlxModels).toHaveLength(1))
  await act(async () => {
    await rendered.result.current.downloadMlxModel(modelId)
  })
  return rendered.result
}

function renderDesktopMlxCatalog(probe?: () => Promise<{ installed: boolean; detail?: string; models?: string[] }>) {
  vi.stubGlobal('__PLATFORM__', 'desktop')
  if (probe) window.poutine = { mlx: { ensureServer: vi.fn(), probe } } as unknown as Window['poutine']
  return renderHook(() => useMlxModels({
    selectedModel: { provider: 'ollama', model: 'llama3.2:3b' },
    setSelectedModel: vi.fn(),
    selectedModelChangedBeforeSettingsLoadRef: { current: true },
  }))
}

describe('useMlxModels', () => {
  beforeEach(() => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    setDeviceClass('iphone')
    mocks.listModels.mockResolvedValue({
      models: [
        { id: 'mlx-community/Llama-3.2-3B-Instruct-4bit', displayName: 'Llama', state: 'notInstalled' },
      ],
    })
    mocks.downloadModel.mockResolvedValue({ ok: true, state: 'installed' })
    onModelState = null
    mocks.addListener.mockImplementation(async (event: string, callback: (data: ModelStateEvent) => void) => {
      if (event === 'modelStateChanged') onModelState = callback
      return { remove: vi.fn() }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    resetMlxAvailabilityForTests()
    window.poutine = undefined
  })

  it('does not replace an Ollama selection when the first download finishes', async () => {
    const setSelectedModel = vi.fn()
    mocks.listModels
      .mockResolvedValueOnce({
        models: [
          { id: 'mlx-community/Llama-3.2-3B-Instruct-4bit', displayName: 'Llama', state: 'notInstalled' },
        ],
      })
      .mockResolvedValueOnce({
        models: [
          { id: 'mlx-community/Llama-3.2-3B-Instruct-4bit', displayName: 'Llama', state: 'installed' },
        ],
      })

    const { result } = renderHook(() => useMlxModels({
      selectedModel: { provider: 'ollama', model: 'qwen3.6:27b' },
      setSelectedModel,
      selectedModelChangedBeforeSettingsLoadRef: { current: true },
    }))

    await waitFor(() => expect(result.current.mlxModels).toHaveLength(1))
    await act(async () => {
      await result.current.downloadMlxModel('mlx-community/Llama-3.2-3B-Instruct-4bit')
    })

    expect(setSelectedModel).toHaveBeenCalledWith(expect.any(Function))
    expect(appliedSelection(setSelectedModel, { provider: 'ollama', model: 'qwen3.6:27b' })).toEqual({
      provider: 'ollama',
      model: 'qwen3.6:27b',
    })
  })

  it('keeps a paired Mac Ollama selection when modelStateChanged reports the model downloaded', async () => {
    let onState: ((data: { modelId: string; state: string }) => void) | null = null
    mocks.addListener.mockImplementation(async (event: string, callback: (data: { modelId: string; state: string }) => void) => {
      if (event === 'modelStateChanged') onState = callback
      return { remove: vi.fn() }
    })
    const setSelectedModel = vi.fn()
    const remote = { provider: 'ollama' as const, model: 'qwen3.6:27b', baseUrl: 'poutine-paired-ollama://mac_alex' }
    renderHook(() => useMlxModels({
      selectedModel: remote,
      setSelectedModel,
      selectedModelChangedBeforeSettingsLoadRef: { current: true },
    }))

    await waitFor(() => expect(onState).toEqual(expect.any(Function)))
    await act(async () => {
      onState?.({ modelId: 'mlx-community/Llama-3.2-3B-Instruct-4bit', state: 'installed' })
    })
    await waitFor(() => expect(setSelectedModel).toHaveBeenCalled())
    expect(appliedSelection(setSelectedModel, remote)).toEqual(remote)
  })

  it('adopts the first downloaded model while the selection is still the device default', async () => {
    let onState: ((data: { modelId: string; state: string }) => void) | null = null
    mocks.addListener.mockImplementation(async (event: string, callback: (data: { modelId: string; state: string }) => void) => {
      if (event === 'modelStateChanged') onState = callback
      return { remove: vi.fn() }
    })
    const setSelectedModel = vi.fn()
    const deviceDefault = { provider: 'mlx' as const, model: 'mlx-community/Qwen3.5-2B-4bit' }
    renderHook(() => useMlxModels({
      selectedModel: deviceDefault,
      setSelectedModel,
      selectedModelChangedBeforeSettingsLoadRef: { current: true },
    }))

    await waitFor(() => expect(onState).toEqual(expect.any(Function)))
    await act(async () => {
      onState?.({ modelId: 'mlx-community/Llama-3.2-3B-Instruct-4bit', state: 'installed' })
    })
    await waitFor(() => expect(setSelectedModel).toHaveBeenCalled())
    expect(appliedSelection(setSelectedModel, deviceDefault)).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Llama-3.2-3B-Instruct-4bit',
    })
  })

  it('uses the Settings sentence when listModels fails', async () => {
    mocks.listModels.mockRejectedValue(new Error('MLX plugin missing'))
    const { result } = renderHook(() => useMlxModels({
      selectedModel: { provider: 'mlx', model: 'mlx-community/Qwen3.5-2B-4bit' },
      setSelectedModel: vi.fn(),
      selectedModelChangedBeforeSettingsLoadRef: { current: true },
    }))

    await waitFor(() => {
      expect(modelAvailabilityError(
        { provider: 'mlx', model: 'mlx-community/Qwen3.5-2B-4bit' },
        result.current.mlxModels,
        vi.fn(),
      )).toBe('On-device MLX is not available on this device or simulator.')
    })
  })

  it('does not mark desktop catalog rows installed before the mlx-lm probe', async () => {
    const { result } = renderDesktopMlxCatalog()

    expect(result.current.mlxModels.length).toBeGreaterThan(0)
    expect(result.current.mlxModels.every((model) => model.state !== 'installed')).toBe(true)
    const first = at(result.current.mlxModels, 0)
    expect(modelAvailabilityError({ provider: 'mlx', model: first.id }, result.current.mlxModels, vi.fn())).not.toBe('')
    await act(async () => { await Promise.resolve() })
    expect(result.current.mlxModels.every((model) => model.state !== 'installed')).toBe(true)
  })

  it('marks a desktop catalog row installed only when the owner installed mlx-lm and that model\'s weights', async () => {
    const probe = vi.fn(async () => ({ installed: true, models: ['mlx-community/Qwen3.5-2B-4bit'] }))
    const { result } = renderDesktopMlxCatalog(probe)

    await waitFor(() => expect(result.current.mlxModels.some((model) => model.state === 'installed')).toBe(true))
    const ready = result.current.mlxModels.find((model) => model.id === 'mlx-community/Qwen3.5-2B-4bit')!
    expect(ready).toMatchObject({ state: 'installed', runtimeReady: true })
    expect(modelAvailabilityError({ provider: 'mlx', model: ready.id }, result.current.mlxModels, vi.fn())).toBe('')
    const other = result.current.mlxModels.find((model) => model.id !== ready.id)!
    expect(other.state).toBe('notInstalled')
    expect(modelAvailabilityError({ provider: 'mlx', model: other.id }, result.current.mlxModels, vi.fn())).toMatch(/weights of this MLX model are not installed/)
  })

  it('stays up when the probe reports that MLX chat is not installed', async () => {
    const probe = vi.fn(async () => ({ installed: false, detail: 'MLX chat is not installed on this device. Install it in Settings → Components.' }))
    const { result } = renderDesktopMlxCatalog(probe)

    await waitFor(() => expect(probe).toHaveBeenCalled())
    await act(async () => { await Promise.resolve() })
    expect(result.current.mlxModels.every((model) => model.state !== 'installed')).toBe(true)
    const first = at(result.current.mlxModels, 0)
    expect(modelAvailabilityError({ provider: 'mlx', model: first.id }, result.current.mlxModels, vi.fn())).toMatch(/MLX chat is not installed on this device/)
  })

  it('keeps a paired Mac Ollama selection when the native model list loads', async () => {
    const setSelectedModel = vi.fn()
    const remote = { provider: 'ollama' as const, model: 'gemma4:12b', baseUrl: 'poutine-paired-ollama://mac_alex' }
    renderHook(() => useMlxModels({
      selectedModel: remote,
      setSelectedModel,
      selectedModelChangedBeforeSettingsLoadRef: { current: false },
    }))

    await waitFor(() => expect(setSelectedModel).toHaveBeenCalled())
    expect(appliedSelection(setSelectedModel, remote)).toEqual(remote)
  })

  it('keeps a download rejection when a later list still says the model is not installed', async () => {
    const modelId = 'mlx-community/Llama-3.2-3B-Instruct-4bit'
    const result = await rejectDownloadThenList('notInstalled')
    expect(result.current.mlxModels[0]).toMatchObject({ state: 'error', statusDetail: 'disk full' })
    await waitFor(() => expect(onModelState).toEqual(expect.any(Function)))
    await act(async () => { onModelState?.({ modelId, state: 'notInstalled' }) })
    expect(result.current.mlxModels[0]).toMatchObject({ state: 'notInstalled', statusDetail: 'disk full' })
    await act(async () => { onModelState?.({ modelId, state: 'installed' }) })
    expect(result.current.mlxModels[0]).toMatchObject({ state: 'installed' })
    expect(result.current.mlxModels[0]?.statusDetail).toBeUndefined()
  })

  it('keeps a failure string on notInstalled and clears it when the model is installed', () => {
    const row = { id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3 4B', state: 'notInstalled' }
    expect(applyMlxModelStateEvent(row, { state: 'notInstalled', errorMessage: 'disk full' })).toMatchObject({
      state: 'notInstalled',
      statusDetail: 'disk full',
    })
    const failed = { ...row, state: 'error', statusDetail: 'disk full' }
    expect(applyMlxModelStateEvent(failed, { state: 'notInstalled' }).statusDetail).toBe('disk full')
    expect(applyMlxModelStateEvent(failed, { state: 'installed' }).statusDetail).toBeUndefined()
    expect(applyMlxModelStateEvent(failed, { state: 'installed', errorMessage: 'cache kept' }).statusDetail).toBe('cache kept')
    expect(applyMlxModelStateEvent(failed, { state: 'downloading' }).statusDetail).toBeUndefined()
  })

  it('keeps an installed model when a download rejection is followed by a list that says it is installed', async () => {
    const result = await rejectDownloadThenList('installed')
    expect(result.current.mlxModels[0]).toMatchObject({ state: 'installed' })
    expect(result.current.mlxModels[0]?.statusDetail).toBeUndefined()
  })

  it('keeps a delete or cancel rejection unless a later list says that action landed', async () => {
    const modelId = 'mlx-community/Llama-3.2-3B-Instruct-4bit'
    mocks.deleteModel.mockRejectedValueOnce(new Error('still in use'))
    mocks.cancelDownload.mockRejectedValueOnce(new Error('cancel refused'))
    mocks.listModels
      .mockResolvedValueOnce({ models: [{ id: modelId, displayName: 'Llama', state: 'installed' }] })
      .mockResolvedValueOnce({ models: [{ id: modelId, displayName: 'Llama', state: 'installed' }] })
      .mockResolvedValueOnce({ models: [{ id: modelId, displayName: 'Llama', state: 'downloading' }] })
    const { result } = renderHook(() => useMlxModels({
      selectedModel: { provider: 'mlx', model: modelId },
      setSelectedModel: vi.fn(),
      selectedModelChangedBeforeSettingsLoadRef: { current: true },
    }))

    await waitFor(() => expect(result.current.mlxModels[0]?.state).toBe('installed'))
    await act(async () => {
      await result.current.deleteMlxModel(modelId)
    })
    expect(result.current.mlxModels[0]).toMatchObject({ state: 'error', statusDetail: 'still in use' })

    await act(async () => {
      await result.current.cancelMlxDownload(modelId)
    })
    expect(result.current.mlxModels[0]).toMatchObject({ state: 'error', statusDetail: 'cancel refused' })
  })

  it('keeps a valid saved MLX selection when the native model list loads', async () => {
    const setSelectedModel = vi.fn()
    mocks.listModels.mockResolvedValue({
      models: [
        { id: 'mlx-community/Qwen3.5-2B-4bit', displayName: 'Qwen3.5-2B-4bit', state: 'installed' },
        { id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3-4B-4bit', state: 'installed' },
      ],
    })

    const { result } = renderHook(() => useMlxModels({
      selectedModel: { provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' },
      setSelectedModel,
      selectedModelChangedBeforeSettingsLoadRef: { current: false },
    }))

    await waitFor(() => expect(result.current.mlxModels).toHaveLength(2))
    await waitFor(() => expect(setSelectedModel).toHaveBeenCalled())
    const saved = { provider: 'mlx' as const, model: 'mlx-community/Qwen3-4B-4bit' }
    expect(appliedSelection(setSelectedModel, saved)).toEqual(saved)
  })

  it('falls back to the iPad default, not the iPhone default, when no MLX model is selected or downloaded', async () => {
    setDeviceClass('ipad')
    const setSelectedModel = vi.fn()
    mocks.listModels.mockResolvedValue({
      models: [
        { id: 'mlx-community/Qwen3.5-2B-4bit', displayName: 'Qwen3.5-2B-4bit', state: 'notInstalled' },
        { id: 'mlx-community/Qwen3.5-4B-4bit', displayName: 'Qwen3.5-4B-4bit', state: 'notInstalled' },
        { id: 'mlx-community/Qwen3-4B-4bit', displayName: 'Qwen3-4B-4bit', state: 'notInstalled' },
      ],
    })

    renderHook(() => useMlxModels({
      selectedModel: { provider: 'ollama', model: 'qwen3.6:27b' },
      setSelectedModel,
      selectedModelChangedBeforeSettingsLoadRef: { current: false },
    }))

    await waitFor(() => expect(setSelectedModel).toHaveBeenCalled())
    expect(appliedSelection(setSelectedModel, { provider: 'ollama', model: 'qwen3.6:27b' })).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3.5-4B-4bit',
    })
  })

  it('unloads the previous mobile MLX model when selection changes', async () => {
    const setSelectedModel = vi.fn()
    const { rerender } = renderHook(
      ({ selectedModel }) => useMlxModels({
        selectedModel,
        setSelectedModel,
        selectedModelChangedBeforeSettingsLoadRef: { current: true },
      }),
      {
        initialProps: {
          selectedModel: { provider: 'mlx' as const, model: 'mlx-community/Llama-3.2-3B-Instruct-4bit' },
        },
      },
    )

    rerender({
      selectedModel: { provider: 'mlx' as const, model: 'mlx-community/Qwen2.5-1.5B-Instruct-4bit' },
    })

    await waitFor(() => expect(mocks.unloadModel).toHaveBeenCalledWith({
      modelId: 'mlx-community/Llama-3.2-3B-Instruct-4bit',
    }))
  })

  it('offline: the download is not asked of the plugin, and it starts when the connection comes back', async () => {
    reportOsReachability('offline')
    const rendered = renderHook(() => useMlxModels({
      selectedModel: { provider: 'mlx', model: 'mlx-community/Llama-3.2-3B-Instruct-4bit' },
      setSelectedModel: vi.fn(),
      selectedModelChangedBeforeSettingsLoadRef: { current: true },
    }))
    await waitFor(() => expect(rendered.result.current.mlxModels).toHaveLength(1))
    let download: Promise<void> = Promise.resolve()
    await act(async () => {
      download = rendered.result.current.downloadMlxModel('mlx-community/Llama-3.2-3B-Instruct-4bit')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(mocks.downloadModel).not.toHaveBeenCalled()
    await act(async () => {
      reportOsReachability('online')
      await download
    })
    expect(mocks.downloadModel).toHaveBeenCalledTimes(1)
    resetReachabilityForTests()
  })
})
