// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { permissionDeniedError } from '../domain/permissions'
import type { DesktopSpeechHelperBridge, DesktopSpeechHelperEvent } from './desktopSpeechTypes'
import type { PlatformApi } from './platformApiTypes'
import { speechAnalyzerAssetsNotReadyMessage, withDesktopSpeech, type PcmCaptureFactory } from './desktopSpeech'
import { at } from '../test/at';

function fakeBridge() {
  const listeners = new Set<(event: DesktopSpeechHelperEvent) => void>()
  const pushed: Array<{ id: string; bytes: number[] }> = []
  const emit = (event: DesktopSpeechHelperEvent) => listeners.forEach((listener) => listener(event))
  const bridge: DesktopSpeechHelperBridge = {
    start: vi.fn(async () => ({ ok: true as const, engine: 'apple-speechanalyzer' })),
    pushPcm: vi.fn((id: string, bytes: Uint8Array) => { pushed.push({ id, bytes: Array.from(bytes) }) }),
    stop: vi.fn(async (id: string) => {
      emit({ kind: 'final', id, text: 'Last words.' })
      emit({ kind: 'ended', id })
      return { ok: true as const }
    }),
    cancel: vi.fn(async () => ({ ok: true as const })),
    availability: vi.fn(async () => ({ engine: 'apple-speechanalyzer', state: 'ready', languages: ['en-US'], managedBySystem: true })),
    prepare: vi.fn(async (options: { progressId?: string }) => {
      emit({ kind: 'progress', id: options.progressId, fraction: 0.4 })
      return { ok: true as const }
    }),
    onEvent: (callback) => {
      listeners.add(callback)
      return () => { listeners.delete(callback) }
    },
  }
  return { bridge, emit, pushed, listeners }
}

function fakeCapture() {
  const state: { onChunk?: (bytes: Uint8Array) => void; onLevel?: (level: number) => void; stopped: boolean } = { stopped: false }
  const factory: PcmCaptureFactory = vi.fn(async (handlers) => {
    state.onChunk = handlers.onChunk
    state.onLevel = handlers.onLevel
    return { stop: () => { state.stopped = true; handlers.onChunk(new Uint8Array([9, 0])) } }
  })
  return { factory, state }
}

describe('desktop speech (Mac helper, E2)', () => {
  it('leaves platforms without the helper bridge unchanged', () => {
    const api = { transcribeAudio: vi.fn() } as unknown as PlatformApi
    expect(withDesktopSpeech(api)).toBe(api)
  })

  it('streams microphone PCM to the helper and delivers ghost text, finals and levels', async () => {
    const { bridge, emit, pushed } = fakeBridge()
    const capture = fakeCapture()
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: capture.factory })
    const results: Array<{ text: string; isFinal: boolean }> = []
    const levels: number[] = []
    api.onSpeechRecognitionResult?.((data) => results.push({ text: data.text, isFinal: data.isFinal }))
    api.onSpeechAudioLevel?.((data) => levels.push(data.level))

    await api.startSpeechRecognition?.({ language: 'en', requireOnDevice: true })
    const id = at((bridge.start as ReturnType<typeof vi.fn>).mock.calls, 0)[0].id as string
    expect(bridge.start).toHaveBeenCalledWith({ id, language: 'en-US', partials: true })
    capture.state.onChunk?.(new Uint8Array([1, 0, 2, 0]))
    capture.state.onLevel?.(0.3)
    emit({ kind: 'volatile', id, text: 'Hello' })
    emit({ kind: 'final', id, text: 'Hello there.' })
    emit({ kind: 'final', id: 'someone-else', text: 'ignored' })
    await api.stopSpeechRecognition?.()

    expect(capture.state.stopped).toBe(true)
    expect(pushed).toEqual([{ id, bytes: [1, 0, 2, 0] }, { id, bytes: [9, 0] }])
    expect(levels).toContain(0.3)
    expect(results).toEqual([
      { text: 'Hello', isFinal: false },
      { text: 'Hello there.', isFinal: true },
      { text: 'Last words.', isFinal: true },
    ])
  })

  it('waits for the helper session to end on the event channel before stop resolves (IPC replies can overtake events)', async () => {
    const { bridge, emit } = fakeBridge()
    let endLater: (() => void) | undefined
    bridge.stop = vi.fn(async (id: string) => {
      // The invoke reply arrives first; the final + ended events come later.
      endLater = () => {
        emit({ kind: 'final', id, text: 'Late final.' })
        emit({ kind: 'ended', id })
      }
      return { ok: true as const }
    })
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: fakeCapture().factory })
    const results: string[] = []
    api.onSpeechRecognitionResult?.((data) => results.push(data.text))
    await api.startSpeechRecognition?.()
    let stopped = false
    const stopping = api.stopSpeechRecognition?.().then(() => { stopped = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(stopped).toBe(false)
    endLater?.()
    await stopping
    expect(results).toEqual(['Late final.'])
  })

  it('shows the renderer copy for the helper reason code and publishes the code', async () => {
    const { bridge } = fakeBridge()
    bridge.availability = vi.fn(async () => ({
      engine: 'apple-speechanalyzer',
      state: 'needsDownload',
      languages: ['en-US'],
      managedBySystem: true,
      reasonCode: 'assets-needed' as const,
    }))
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: fakeCapture().factory })
    await expect(api.speechEngineAvailability?.()).resolves.toMatchObject({ state: 'needsDownload', reasonCode: 'assets-needed' })
    await expect(api.startSpeechRecognition?.()).rejects.toMatchObject({ message: speechAnalyzerAssetsNotReadyMessage, code: 'asset-missing' })
    expect(bridge.start).not.toHaveBeenCalled()
  })

  it('does not start the microphone when speech assets are still downloading', async () => {
    const { bridge } = fakeBridge()
    bridge.availability = vi.fn(async () => ({ engine: 'apple-speechanalyzer', state: 'downloading', languages: ['en-US'], managedBySystem: true, reasonCode: 'assets-downloading' as const }))
    const capture = fakeCapture()
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: capture.factory })
    await expect(api.startSpeechRecognition?.()).rejects.toMatchObject({
      message: speechAnalyzerAssetsNotReadyMessage,
      code: 'asset-missing',
    })
    expect(bridge.start).not.toHaveBeenCalled()
    expect(capture.factory).not.toHaveBeenCalled()
  })

  it('passes a denied microphone on and cancels the helper session', async () => {
    const { bridge } = fakeBridge()
    const denied: PcmCaptureFactory = async () => { throw permissionDeniedError('microphone', 'mac') }
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: denied })
    await expect(api.startSpeechRecognition?.()).rejects.toMatchObject({
      message: expect.stringMatching(/Microphone access is off for Poutine.*System Settings/),
      code: 'permission-microphone',
    })
    expect(bridge.cancel).toHaveBeenCalled()
  })

  it('surfaces helper errors (with code) and stops capture on a fatal one', async () => {
    const { bridge, emit } = fakeBridge()
    const capture = fakeCapture()
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: capture.factory })
    const errors: Array<{ message: string; fatal?: boolean; code?: string }> = []
    api.onSpeechRecognitionError?.((data) => errors.push(data))
    await api.startSpeechRecognition?.()
    const id = at((bridge.start as ReturnType<typeof vi.fn>).mock.calls, 0)[0].id as string
    emit({ kind: 'error', id, message: 'The speech helper exited with code 6. Recording stopped; try again.', fatal: true, code: 'helper-crashed' })
    expect(errors).toEqual([{ message: 'The speech helper exited with code 6. Recording stopped; try again.', fatal: true, code: 'helper-crashed' }])
    expect(capture.state.stopped).toBe(true)
  })

  it('keeps the message and code a helper error carried over IPC', async () => {
    const { bridge } = fakeBridge()
    // What the preload invoke wrapper delivers for a SpeechHelperError:unsupported-locale throw.
    bridge.start = vi.fn(async () => { throw Object.assign(new Error('On-device speech recognition does not support xx yet.'), { name: 'SpeechHelperError', code: 'unsupported-locale' }) })
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: fakeCapture().factory })
    await expect(api.startSpeechRecognition?.({ language: 'xx' })).rejects.toMatchObject({ message: 'On-device speech recognition does not support xx yet.', code: 'unsupported-locale' })
  })

  it('exposes engine availability and consented prepare with progress', async () => {
    const { bridge } = fakeBridge()
    const api = withDesktopSpeech({ speechHelper: bridge } as PlatformApi, { capture: fakeCapture().factory })
    await expect(api.speechEngineAvailability?.({ language: 'en' })).resolves.toMatchObject({ state: 'ready' })
    expect(bridge.availability).toHaveBeenCalledWith('en-US')
    const progress = vi.fn()
    await api.prepareSpeechEngine?.({ language: 'en', consentToSystemDownload: true }, progress)
    expect(progress).toHaveBeenCalledWith({ phase: 'download', fraction: 0.4 })
  })
})
