/**
 * Desktop (macOS 26) Apple Speech over the long-running speech helper (E2).
 * Turns the preload `speechHelper` bridge into the same speech methods the
 * iOS plugin provides (startSpeechRecognition / onSpeechRecognitionResult /
 * …), so useTranscription and the `apple-speechanalyzer` engine treat both
 * platforms alike. The microphone is captured here as 16 kHz PCM and
 * streamed over IPC — no MediaRecorder file, no ffmpeg, no temp audio.
 */
import type { DesktopSpeechHelperBridge, DesktopSpeechHelperEvent } from './desktopSpeechTypes'
import type { PlatformApi } from './platformApiTypes'
import type { PcmCapture, PcmCaptureHandlers } from './pcmCapture'
import { parseSpeechAvailabilityReasonCode, speechAvailabilityReasonCopy, speechAvailabilityReasonIsModel, speechSystemDownloadMessage } from '../domain/speechModelDownload'
import type { SpeechAvailabilityReasonCode } from './nativeContracts.generated'
import { permissionKindFromError } from '../domain/permissions'
import { errorMessage } from '../domain/errors'
import { nowMs } from '../domain/dateKeys'

export type PcmCaptureFactory = (handlers: PcmCaptureHandlers) => Promise<PcmCapture>

function withCode(message: string, code: string) {
  return Object.assign(new Error(message), { code })
}

/**
 * The preload wrapper (ipcErrorTransport) already unwrapped the bridge error and kept its
 * code; a bridge that threw something code-less gets 'unknown'.
 */
function helperError(error: unknown) {
  if (error instanceof Error && typeof (error as { code?: unknown }).code === 'string') return error
  return withCode(errorMessage(error), 'unknown')
}

function localeOption(language?: string) {
  if (!language || language === 'auto') return undefined
  return language === 'en' ? 'en-US' : language
}

let sessionCounter = 0

/** Mac fallback when the helper did not send `speechSystemDownloadMessage`. */
export const speechAnalyzerAssetsNotReadyMessage = speechSystemDownloadMessage('mac', false)

function speechNotReadyReason(availability: { state: string; reasonCode?: SpeechAvailabilityReasonCode }): { message: string; code: 'asset-missing' | 'unknown' } | null {
  if (availability.state === 'ready') return null
  const reasonCode = parseSpeechAvailabilityReasonCode(availability.reasonCode)
  return { message: speechAvailabilityReasonCopy(reasonCode, 'mac'), code: speechAvailabilityReasonIsModel(reasonCode) ? 'asset-missing' : 'unknown' }
}

export function withDesktopSpeech(api: PlatformApi, deps: { capture?: PcmCaptureFactory } = {}): PlatformApi {
  const bridge: DesktopSpeechHelperBridge | undefined = api.speechHelper
  if (!bridge) return api
  // Loaded on first use: capture code is not needed at first paint.
  const capture = deps.capture ?? (async (handlers: PcmCaptureHandlers) => (await import('./pcmCapture')).startMicrophonePcmCapture(handlers))
  const resultListeners = new Set<(data: { text: string; isFinal: boolean; confidence?: number }) => void>()
  const errorListeners = new Set<(data: { message: string; fatal?: boolean; code?: string }) => void>()
  const levelListeners = new Set<(data: { level: number }) => void>()
  let activeId: string | null = null
  let activeCapture: PcmCapture | null = null

  const stopCapture = () => {
    const current = activeCapture
    activeCapture = null
    current?.stop()
  }

  // `ended` travels on the same event channel as the finals, after them;
  // an invoke reply (bridge.stop) can overtake those events, so stop waits
  // for `ended` before resolving.
  const endedWaiters = new Map<string, () => void>()
  const waitForEnded = (id: string, timeoutMs = 20_000) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      endedWaiters.delete(id)
      resolve()
    }, timeoutMs)
    endedWaiters.set(id, () => {
      clearTimeout(timer)
      resolve()
    })
  })

  bridge.onEvent((event: DesktopSpeechHelperEvent) => {
    if (event.kind === 'ended' && event.id) {
      endedWaiters.get(event.id)?.()
      endedWaiters.delete(event.id)
    }
    if (!event.id || event.id !== activeId) return
    if (event.kind === 'volatile') resultListeners.forEach((listener) => listener({ text: event.text ?? '', isFinal: false }))
    else if (event.kind === 'final') resultListeners.forEach((listener) => listener({ text: event.text ?? '', isFinal: true }))
    else if (event.kind === 'error') {
      if (event.fatal) stopCapture()
      const data = { message: event.message ?? 'Speech recognition failed.', fatal: event.fatal === true, ...(event.code ? { code: event.code } : {}) }
      errorListeners.forEach((listener) => listener(data))
    }
  })

  const subscribe = <T,>(set: Set<T>, listener: T) => {
    set.add(listener)
    return () => { set.delete(listener) }
  }

  return Object.assign(Object.create(Object.getPrototypeOf(api) as object) as PlatformApi, api, {
    async startSpeechRecognition(options: { language?: string; requireOnDevice?: boolean } = {}) {
      const availability = await bridge.availability(localeOption(options.language)).catch((error: unknown) => { throw helperError(error) })
      const blocked = speechNotReadyReason(availability)
      if (blocked) throw withCode(blocked.message, blocked.code)
      stopCapture()
      // best-effort: cancelling the previous speech session is cleanup before the next one
      if (activeId) await bridge.cancel(activeId).catch(() => undefined)
      const id = `speech-${nowMs().toString(36)}-${++sessionCounter}`
      activeId = id
      try {
        await bridge.start({ id, ...(localeOption(options.language) ? { language: localeOption(options.language) } : {}), partials: true })
      } catch (error) {
        activeId = null
        throw helperError(error)
      }
      try {
        activeCapture = await capture({
          onChunk: (bytes) => { if (activeId === id) bridge.pushPcm(id, bytes) },
          onLevel: (level) => levelListeners.forEach((listener) => listener({ level })),
        })
      } catch (error) {
        activeId = null
        // best-effort: cancelling a failed speech session is cleanup; a permission error is still rethrown
        await bridge.cancel(id).catch(() => undefined)
        if (permissionKindFromError(error)) throw error
        throw withCode(`The microphone could not start: ${errorMessage(error)}`, 'unknown')
      }
      return { ok: true as const }
    },
    async stopSpeechRecognition() {
      const id = activeId
      stopCapture()
      if (!id) return { ok: true as const }
      const ended = waitForEnded(id)
      try {
        await bridge.stop(id)
        await ended
      } catch (error) {
        endedWaiters.delete(id)
        throw helperError(error)
      } finally {
        if (activeId === id) activeId = null
      }
      return { ok: true as const }
    },
    onSpeechRecognitionResult: (listener: (data: { text: string; isFinal: boolean; confidence?: number }) => void) => subscribe(resultListeners, listener),
    onSpeechRecognitionError: (listener: (data: { message: string; fatal?: boolean; code?: string }) => void) => subscribe(errorListeners, listener),
    onSpeechAudioLevel: (listener: (data: { level: number }) => void) => subscribe(levelListeners, listener),
    async speechEngineAvailability(options: { language?: string } = {}) {
      const availability = await bridge.availability(localeOption(options.language)).catch((error: unknown) => { throw helperError(error) })
      return availability
    },
    async prepareSpeechEngine(options: { language?: string; consentToSystemDownload?: boolean }, onProgress?: (progress: { phase: string; fraction: number | null }) => void) {
      const progressId = `prepare-${++sessionCounter}`
      const unsubscribe = bridge.onEvent((event) => {
        if (event.kind === 'progress' && event.id === progressId) {
          onProgress?.({ phase: 'download', fraction: typeof event.fraction === 'number' && event.fraction >= 0 ? event.fraction : null })
        }
      })
      try {
        return await bridge.prepare({ language: localeOption(options.language), consentToSystemDownload: options.consentToSystemDownload === true, progressId })
      } catch (error) {
        throw helperError(error)
      } finally {
        unsubscribe()
      }
    },
  })
}
