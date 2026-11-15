import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { testReadModelReader } from '../test/readModelTestClient'
import { noteHostPower, resetPowerSourceForTests } from '../domain/powerState'
import { useEmbeddingIndexSync, type UseEmbeddingIndexSyncDeps } from './useEmbeddingIndexSync'
import { testPlatformApi } from '../test/testPlatformApi'
import { createServicePortTransport } from '../services/readModel/client/servicePortTransport'

const pipeline = vi.hoisted(() => ({
  schedule: vi.fn(),
  pause: vi.fn(),
  stop: vi.fn(),
  rebuild: vi.fn(async () => ({ embedded: 0, total: 0 })),
}))

vi.mock('../services/embeddingPipeline', () => ({
  createEmbeddingPipeline: () => pipeline,
}))

// The vectors live in the device index: the window embeds only where it has one.
vi.mock(import('../services/deviceIndexService'), async (importOriginal) => ({
  ...(await importOriginal()),
  deviceIndexTransport: () => createServicePortTransport(),
}))

function deps(): UseEmbeddingIndexSyncDeps {
  return {
    readModel: testReadModelReader(null),
    workspaceReady: true,
    vaultPath: '/vault',
    embeddingModel: 'nomic-embed-text',
    ollamaBaseUrl: 'http://localhost:11434',
  }
}

function installSettings(settings: Record<string, unknown>) {
  const writeAppSettings = vi.fn(async () => ({ ok: true as const }))
  initPlatformApi(testPlatformApi({ readAppSettings: vi.fn(async () => settings), writeAppSettings }))
  return { writeAppSettings }
}

function installBattery(charging: boolean) {
  noteHostPower(charging ? 'ac' : 'battery')
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

describe('useEmbeddingIndexSync background gating', () => {
  beforeEach(() => {
    pipeline.schedule.mockClear()
    pipeline.pause.mockClear()
    pipeline.stop.mockClear()
  })

  afterEach(() => {
    initPlatformApi(undefined as never)
    resetPowerSourceForTests()
  })

  it('indexes automatically on AC power when the embedding Ollama is on this device (no consent)', async () => {
    installSettings({})
    installBattery(true)
    const { result } = renderHook(() => useEmbeddingIndexSync(deps()))
    await waitFor(() => expect(pipeline.schedule).toHaveBeenCalled())
    expect(result.current.embeddingGate).toMatchObject({ state: 'run', loopback: true })
    expect(result.current.embeddingStatus.state).toBe('idle')
  })

  it('ignores the legacy opt-in flag and still needs host consent for a LAN Ollama', async () => {
    installSettings({ backgroundEmbeddingConsent: true })
    installBattery(true)
    const { result } = renderHook(() => useEmbeddingIndexSync({ ...deps(), ollamaBaseUrl: 'http://192.168.1.20:11434' }))
    await settle()
    expect(pipeline.schedule).not.toHaveBeenCalled()
    expect(result.current.embeddingGate).toMatchObject({ state: 'needs-consent', host: '192.168.1.20:11434' })
    expect(result.current.embeddingStatus.state).toBe('needs-consent')
  })

  it('does not start background embedding on battery power', async () => {
    installSettings({})
    installBattery(false)
    const { result } = renderHook(() => useEmbeddingIndexSync(deps()))
    await settle()
    expect(pipeline.schedule).not.toHaveBeenCalled()
    expect(result.current.embeddingGate.state).toBe('paused-battery')
    expect(result.current.embeddingStatus.state).toBe('paused-battery')
  })

  it('pauses (not stops) a running local index when unplugged', async () => {
    installSettings({})
    installBattery(true)
    renderHook(() => useEmbeddingIndexSync(deps()))
    await waitFor(() => expect(pipeline.schedule).toHaveBeenCalled())
    pipeline.pause.mockClear()
    await act(async () => {
      noteHostPower('battery')
    })
    expect(pipeline.pause).toHaveBeenCalled()
    // Pausing must not permanently stop the pipeline (explicit rebuild still works).
    expect(pipeline.stop).not.toHaveBeenCalled()
  })

  it('persists consent naming the remote host, then starts; a different host asks again', async () => {
    const { writeAppSettings } = installSettings({})
    installBattery(true)
    const lanDeps = { ...deps(), ollamaBaseUrl: 'http://192.168.1.20:11434' }
    const { result, rerender } = renderHook((props: UseEmbeddingIndexSyncDeps) => useEmbeddingIndexSync(props), { initialProps: lanDeps })
    await settle()
    expect(result.current.backgroundEmbeddingConsent).toBe(false)
    await act(async () => {
      result.current.setBackgroundEmbeddingConsent(true)
    })
    expect(writeAppSettings).toHaveBeenCalledWith({ remoteEmbeddingConsentHost: '192.168.1.20:11434' })
    await waitFor(() => expect(pipeline.schedule).toHaveBeenCalled())
    rerender({ ...lanDeps, ollamaBaseUrl: 'http://192.168.1.99:11434' })
    expect(result.current.backgroundEmbeddingConsent).toBe(false)
    expect(result.current.embeddingGate.state).toBe('needs-consent')
  })

  it('withdrawing consent clears the stored host', async () => {
    const { writeAppSettings } = installSettings({ remoteEmbeddingConsentHost: '192.168.1.20:11434' })
    installBattery(true)
    const { result } = renderHook(() => useEmbeddingIndexSync({ ...deps(), ollamaBaseUrl: 'http://192.168.1.20:11434' }))
    await waitFor(() => expect(result.current.backgroundEmbeddingConsent).toBe(true))
    await act(async () => {
      result.current.setBackgroundEmbeddingConsent(false)
    })
    expect(writeAppSettings).toHaveBeenCalledWith({ remoteEmbeddingConsentHost: null })
  })
})
