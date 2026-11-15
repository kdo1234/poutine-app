import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useMissingTranscriptBackends, usableTranscriptBackend } from './transcriptBackendAvailability'

const published = vi.hoisted(() => vi.fn())
vi.mock('./appNoticeStore', () => ({ publishAppNotice: published }))

function bridge(states: Record<string, string>) {
  const listeners = new Set<() => void>()
  Object.defineProperty(window, 'poutine', {
    configurable: true,
    value: {
      componentFeatureStatus: vi.fn(async (feature: { backend: string }) => ({ state: states[feature.backend] ?? 'installed' })),
      onComponentsChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    },
  })
  return { changed: () => listeners.forEach((listener) => listener()) }
}

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  published.mockClear()
})

describe('transcript backend availability (ST5)', () => {
  it('uses an installed backend, and a failed or missing registry read counts as usable', async () => {
    bridge({ 'whisper-cpp': 'installed', 'mlx-whisper': 'installing' })
    expect(await usableTranscriptBackend('whisper-cpp')).toBe('whisper-cpp')
    expect(await usableTranscriptBackend('mlx-whisper')).toBe('mlx-whisper')
    Reflect.deleteProperty(window, 'poutine')
    expect(await usableTranscriptBackend('canary')).toBe('canary')
    expect(published).not.toHaveBeenCalled()
  })

  it.each(['not-installed', 'unsupported'])('falls back to Apple Speech with a notice when the selected backend is %s', async (state) => {
    bridge({ 'whisper-cpp': state })
    expect(await usableTranscriptBackend('whisper-cpp')).toBe('apple-speech')
    expect(published).toHaveBeenCalledWith(expect.objectContaining({ key: 'transcript-backend-fallback', title: expect.stringContaining('not installed') }))
  })

  it('probes the registry once per backend until a component changes', async () => {
    const states: Record<string, string> = { 'whisper-cpp': 'not-installed' }
    const { changed } = bridge(states)
    const probe = (window as unknown as { poutine: { componentFeatureStatus: ReturnType<typeof vi.fn> } }).poutine.componentFeatureStatus
    expect(await usableTranscriptBackend('whisper-cpp')).toBe('apple-speech')
    expect(await usableTranscriptBackend('whisper-cpp')).toBe('apple-speech')
    expect(probe).toHaveBeenCalledTimes(1)
    states['whisper-cpp'] = 'installed'
    changed()
    expect(await usableTranscriptBackend('whisper-cpp')).toBe('whisper-cpp')
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('marks the missing backends for the picker and re-reads when a component changes', async () => {
    const states: Record<string, string> = { 'whisper-cpp': 'not-installed' }
    const { changed } = bridge(states)
    const { result } = renderHook(() => useMissingTranscriptBackends(['apple-speech', 'whisper-cpp', 'canary']))
    await waitFor(() => expect([...result.current]).toEqual(['whisper-cpp']))
    states['whisper-cpp'] = 'installed'
    states.canary = 'not-installed'
    act(() => changed())
    await waitFor(() => expect([...result.current]).toEqual(['canary']))
  })
})
