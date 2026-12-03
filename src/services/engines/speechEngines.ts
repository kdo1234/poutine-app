/**
 * Speech engines implemented on top of the platform API (E2).
 *
 * `apple-speechanalyzer`: Apple SpeechAnalyzer + SpeechTranscriber — the
 * default engine on iOS/iPadOS (PoutineSpeech plugin) and on macOS 26 (the
 * long-running Swift speech helper, fed 16 kHz PCM from the renderer). Both
 * platforms expose the same platform-API surface, so one adapter serves both.
 * Locale assets are OS-managed: `prepare` refuses to download without consent.
 */
import type { PlatformApi } from '../../platform/platformApiTypes'
import { speechAvailabilityReasonCopy, speechDownloadSurfaceFor } from '../../domain/speechModelDownload'
import { getDeviceClass } from '../../app/deviceClass'
import type { DeviceClass } from '../../domain/deviceClass'
import { registerSpeechEngine, speechEngine } from './engineRegistry'
import type {
  EngineAvailability,
  EngineAvailabilityState,
  EnginePrepareOptions,
  SpeechEngine,
  SpeechErrorCode,
  SpeechStreamHandle,
  SpeechStreamOptions,
} from './engineTypes'

const availabilityStates = new Set<EngineAvailabilityState>(['ready', 'needsDownload', 'downloading', 'unsupported', 'unavailable'])
const speechErrorCodes = new Set<SpeechErrorCode>(['permission-microphone', 'permission-speech', 'no-speech', 'unsupported-locale', 'asset-missing', 'interrupted', 'helper-crashed', 'unknown'])

function hasNativeSpeechEngine(api: PlatformApi | null): api is PlatformApi & Required<Pick<PlatformApi, 'speechEngineAvailability' | 'startSpeechRecognition' | 'stopSpeechRecognition' | 'onSpeechRecognitionResult'>> {
  return Boolean(
    api
    && typeof api.speechEngineAvailability === 'function'
    && typeof api.startSpeechRecognition === 'function'
    && typeof api.stopSpeechRecognition === 'function'
    && typeof api.onSpeechRecognitionResult === 'function',
  )
}

export function appleSpeechAnalyzerEngine(api: PlatformApi): SpeechEngine {
  return {
    id: 'apple-speechanalyzer',
    label: 'Apple Speech (on-device)',
    local: true,
    async availability(options = {}): Promise<EngineAvailability> {
      const result = await api.speechEngineAvailability?.({ language: options.language })
      if (!result) return { state: 'unsupported', reason: 'Apple Speech is not available in this build.' }
      const state = availabilityStates.has(result.state as EngineAvailabilityState) ? result.state as EngineAvailabilityState : 'unavailable'
      return {
        state,
        languages: result.languages,
        managedBySystem: result.managedBySystem,
        ...(result.reasonCode ? { reason: speechAvailabilityReasonCopy(result.reasonCode, speechDownloadSurfaceFor(getDeviceClass())) } : {}),
      }
    },
    async prepare(options: EnginePrepareOptions & { language?: string }) {
      if (!options.consentToSystemDownload) {
        const availability = await this.availability({ language: options.language })
        if (availability.state === 'ready') return
      }
      if (!api.prepareSpeechEngine) throw new Error('Apple Speech is not available in this build.')
      // Consent false reaches the platform, which refuses with speechSystemDownloadMessage.
      await api.prepareSpeechEngine(
        { language: options.language, consentToSystemDownload: options.consentToSystemDownload === true },
        (progress) => options.onProgress?.({ phase: progress.phase === 'verify' || progress.phase === 'load' ? progress.phase : 'download', fraction: progress.fraction }),
      )
    },
    async startStream(options: SpeechStreamOptions): Promise<SpeechStreamHandle> {
      let ended = false
      const cleanups: Array<() => void> = []
      const end = () => {
        if (ended) return
        ended = true
        cleanups.splice(0).forEach((cleanup) => cleanup())
        options.onEvent({ type: 'end' })
      }
      const resultCleanup = api.onSpeechRecognitionResult?.((data) => {
        if (ended) return
        if (data.isFinal) options.onEvent({ type: 'final', text: data.text })
        else if (options.partials !== false) options.onEvent({ type: 'volatile', text: data.text })
      })
      const errorCleanup = api.onSpeechRecognitionError?.((data) => {
        if (ended) return
        const code = data.code && speechErrorCodes.has(data.code as SpeechErrorCode) ? data.code as SpeechErrorCode : undefined
        options.onEvent({ type: 'error', message: data.message, fatal: data.fatal === true, ...(code ? { code } : {}) })
        if (data.fatal) end()
      })
      const levelCleanup = api.onSpeechAudioLevel?.((data) => {
        if (!ended) options.onEvent({ type: 'level', level: data.level })
      })
      for (const cleanup of [resultCleanup, errorCleanup, levelCleanup]) if (cleanup) cleanups.push(cleanup)
      try {
        await api.startSpeechRecognition?.({ language: options.language, requireOnDevice: options.requireOnDevice })
      } catch (error) {
        cleanups.splice(0).forEach((cleanup) => cleanup())
        throw error
      }
      return {
        async stop() {
          try {
            await api.stopSpeechRecognition?.()
          } finally {
            end()
          }
        },
        async cancel() {
          end()
          await api.stopSpeechRecognition?.()
        },
      }
    },
    async unload() {
      // The OS owns SpeechAnalyzer's model memory; nothing to unload.
    },
    estimateMemory() {
      return null
    },
  }
}

/** whisper.cpp on Linux. The binary is the Linux tool path (`whisper-cli`), not SpeechHelperHost. */
export function whisperCppSpeechEngine(executable: string | null): SpeechEngine {
  return {
    id: 'whisper-cpp',
    label: 'whisper.cpp',
    local: true,
    executable,
    availability() {
      return Promise.resolve(executable
        ? { state: 'ready' as const }
        : { state: 'unavailable' as const, reason: 'Install whisper-cli on the Linux tool path.' })
    },
    prepare() {
      if (!executable) return Promise.reject(new Error('Install whisper-cli on the Linux tool path.'))
      return Promise.resolve()
    },
    startStream() {
      return Promise.reject(new Error('whisper.cpp transcribes a recording with whisper-cli. It does not stream through SpeechHelperHost.'))
    },
    async unload() {},
    estimateMemory() {
      return null
    },
  }
}

export type SpeechEnginesForPlatformOptions = {
  device?: DeviceClass
  /** Installed `whisper-cli`, from `linuxSpeechEngine`. Null when it is not installed. */
  whisperExecutable?: string | null
}

/** Speech engines this platform can run, default first. */
export function speechEnginesForPlatform(api: PlatformApi | null, options: SpeechEnginesForPlatformOptions = {}): SpeechEngine[] {
  const device = options.device ?? getDeviceClass()
  const engines: SpeechEngine[] = []
  if (device === 'linux' && options.whisperExecutable) engines.push(whisperCppSpeechEngine(options.whisperExecutable))
  if (hasNativeSpeechEngine(api)) engines.push(appleSpeechAnalyzerEngine(api))
  return engines
}

/** Registers this platform's speech engines (E1 registry → On-device models screen). */
export function registerPlatformSpeechEngines(api: PlatformApi | null): () => void {
  const unregister = speechEnginesForPlatform(api).map(registerSpeechEngine)
  return () => unregister.forEach((dispose) => dispose())
}

/** The user's Allow download tap. Does not download unless this is called. */
export async function allowAppleSpeechModelDownload(): Promise<void> {
  const engine = speechEngine('apple-speechanalyzer')
  if (!engine) throw new Error('Apple Speech is not available in this build.')
  await engine.prepare({ consentToSystemDownload: true })
}
