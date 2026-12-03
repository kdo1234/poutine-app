import { describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from '../../platform/platformApiTypes'
import type { SpeechStreamEvent } from './engineTypes'
import { clearEngineRegistryForTests, speechEngine } from './engineRegistry'
import { speechSystemDownloadMessage } from '../../domain/speechModelDownload'
import { appleSpeechAnalyzerEngine, registerPlatformSpeechEngines, speechEnginesForPlatform, whisperCppSpeechEngine } from './speechEngines'

function fakeApi() {
  const listeners: {
    result?: (data: { text: string; isFinal: boolean; confidence?: number }) => void
    error?: (data: { message: string; fatal?: boolean; code?: string }) => void
    level?: (data: { level: number }) => void
  } = {}
  const api = {
    speechEngineAvailability: vi.fn(async () => ({ engine: 'apple-speechanalyzer', state: 'needsDownload', languages: ['en-US', 'fr-FR'], managedBySystem: true })),
    prepareSpeechEngine: vi.fn(async (options: { language?: string; consentToSystemDownload?: boolean }, onProgress?: (progress: { phase: string; fraction: number | null }) => void) => {
      if (!options.consentToSystemDownload) throw new Error(speechSystemDownloadMessage('mac', false))
      onProgress?.({ phase: 'download', fraction: 0.5 })
      return { ok: true as const }
    }),
    startSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
    stopSpeechRecognition: vi.fn(async () => {
      listeners.result?.({ text: 'Last words.', isFinal: true })
      return { ok: true as const }
    }),
    onSpeechRecognitionResult: vi.fn((callback: NonNullable<typeof listeners.result>) => {
      listeners.result = callback
      return () => { listeners.result = undefined }
    }),
    onSpeechRecognitionError: vi.fn((callback: NonNullable<typeof listeners.error>) => {
      listeners.error = callback
      return () => { listeners.error = undefined }
    }),
    onSpeechAudioLevel: vi.fn((callback: NonNullable<typeof listeners.level>) => {
      listeners.level = callback
      return () => { listeners.level = undefined }
    }),
  }
  return { api: api as unknown as PlatformApi & typeof api, listeners }
}

describe('apple-speechanalyzer engine (E2)', () => {
  it('reports OS-managed availability for the requested language', async () => {
    const { api } = fakeApi()
    const engine = appleSpeechAnalyzerEngine(api)
    expect(engine.id).toBe('apple-speechanalyzer')
    expect(engine.local).toBe(true)
    await expect(engine.availability({ language: 'en-US' })).resolves.toEqual({ state: 'needsDownload', languages: ['en-US', 'fr-FR'], managedBySystem: true })
    expect(api.speechEngineAvailability).toHaveBeenCalledWith({ language: 'en-US' })
  })

  it('refuses an OS download without consent and forwards progress with it', async () => {
    const { api } = fakeApi()
    const engine = appleSpeechAnalyzerEngine(api)
    await expect(engine.prepare({ language: 'en-US' })).rejects.toThrow(speechSystemDownloadMessage('mac', false))
    expect(api.prepareSpeechEngine).toHaveBeenCalledWith({ language: 'en-US', consentToSystemDownload: false }, expect.any(Function))
    const progress: unknown[] = []
    await engine.prepare({ language: 'en-US', consentToSystemDownload: true, onProgress: (p) => progress.push(p) })
    expect(api.prepareSpeechEngine).toHaveBeenCalledWith({ language: 'en-US', consentToSystemDownload: true }, expect.any(Function))
    expect(progress).toEqual([{ phase: 'download', fraction: 0.5 }])
  })

  it('streams volatile ghost text, punctuated finals and levels, and flushes finals before end on stop', async () => {
    const { api, listeners } = fakeApi()
    const events: SpeechStreamEvent[] = []
    const handle = await appleSpeechAnalyzerEngine(api).startStream({ language: 'en-US', onEvent: (event) => events.push(event) })
    listeners.result?.({ text: 'Hello', isFinal: false })
    listeners.result?.({ text: 'Hello there.', isFinal: true })
    listeners.level?.({ level: 0.4 })
    await handle.stop()
    expect(events).toEqual([
      { type: 'volatile', text: 'Hello' },
      { type: 'final', text: 'Hello there.' },
      { type: 'level', level: 0.4 },
      { type: 'final', text: 'Last words.' },
      { type: 'end' },
    ])
    expect(listeners.result).toBeUndefined()
  })

  it('maps a fatal error with a permission code and ends the stream', async () => {
    const { api, listeners } = fakeApi()
    const events: SpeechStreamEvent[] = []
    await appleSpeechAnalyzerEngine(api).startStream({ onEvent: (event) => events.push(event) })
    listeners.error?.({ message: 'Microphone access is off for Poutine.', fatal: true, code: 'permission-microphone' })
    expect(events).toEqual([
      { type: 'error', message: 'Microphone access is off for Poutine.', fatal: true, code: 'permission-microphone' },
      { type: 'end' },
    ])
  })

  it('offers whisper.cpp on Linux from the installed whisper-cli and does not stream through SpeechHelperHost', async () => {
    const executable = '/home/user/.local/bin/whisper-cli'
    const engine = whisperCppSpeechEngine(executable)
    expect(speechEnginesForPlatform(null, { device: 'linux' })).toEqual([])
    expect(speechEnginesForPlatform(null, { device: 'linux', whisperExecutable: executable }).map((item) => item.id)).toEqual(['whisper-cpp'])
    expect(engine.executable).toBe(executable)
    await expect(engine.availability()).resolves.toEqual({ state: 'ready' })
    await expect(engine.prepare({})).resolves.toBeUndefined()
    await expect(engine.startStream({ onEvent() {} })).rejects.toThrow(/SpeechHelperHost/)
    await expect(whisperCppSpeechEngine(null).availability()).resolves.toMatchObject({ state: 'unavailable' })
  })

  it('is offered only where the platform exposes the native speech engine', () => {
    expect(speechEnginesForPlatform(fakeApi().api).map((engine) => engine.id)).toEqual(['apple-speechanalyzer'])
    expect(speechEnginesForPlatform({} as PlatformApi)).toEqual([])
    expect(speechEnginesForPlatform(null)).toEqual([])
  })

  it('registers the platform speech engine for the On-device models screen', () => {
    clearEngineRegistryForTests()
    const unregister = registerPlatformSpeechEngines(fakeApi().api)
    expect(speechEngine('apple-speechanalyzer')?.label).toBe('Apple Speech (on-device)')
    unregister()
    expect(speechEngine('apple-speechanalyzer')).toBeUndefined()
  })
})
