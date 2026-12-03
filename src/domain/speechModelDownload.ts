import type { DeviceClass } from './deviceClass'
import { speechAvailabilityReasonCodes, type SpeechAvailabilityReasonCode } from '../platform/nativeContracts.generated'

/** Where the user allows the system speech download. Desktop names On-device models. */
export type SpeechDownloadSurface = 'mac' | 'phone' | 'pad'

/**
 * The words for a missing Apple speech model. The same sentences are
 * `speechSystemDownloadMessage` in SpeechAnalyzerCore.swift; that function
 * is the source the device speaks, and this one is the renderer mirror.
 */
export function speechSystemDownloadMessage(surface: SpeechDownloadSurface, recordingKept: boolean): string {
  switch (surface) {
    case 'mac': {
      const base = 'This model is downloaded by the system. Allow the download in Settings → On-device models first.'
      return recordingKept ? `${base} The recording stays on this device so it can be retried.` : base
    }
    case 'phone':
      return recordingKept
        ? "Apple's speech model is not on this iPhone yet. The recording is still on this iPhone. Tap Allow download."
        : "Apple's speech model is not on this iPhone yet. Tap Allow download."
    case 'pad':
      return recordingKept
        ? "Apple's speech model is not on this iPad yet. The recording is still on this iPad. Tap Allow download."
        : "Apple's speech model is not on this iPad yet. Tap Allow download."
  }
}

export function speechDownloadSurfaceFor(device: DeviceClass): SpeechDownloadSurface {
  switch (device) {
    case 'iphone': return 'phone'
    case 'ipad': return 'pad'
    case 'mac':
    case 'windows':
    case 'linux':
      return 'mac'
  }
}

/** A speech availability answer carried a reason code the contract does not list. */
export class SpeechAvailabilityReasonError extends Error {
  readonly code = 'unknown-speech-reason'
  readonly value: unknown
  constructor(value: unknown) {
    super(`Unknown speech availability reason code: ${JSON.stringify(value)}.`)
    this.value = value
    this.name = 'SpeechAvailabilityReasonError'
  }
}

/** The one place a native `reasonCode` is read: a listed code, or a typed error. Nothing parses a sentence. */
export function parseSpeechAvailabilityReasonCode(value: unknown): SpeechAvailabilityReasonCode {
  const code = speechAvailabilityReasonCodes.find((candidate) => candidate === value)
  if (!code) throw new SpeechAvailabilityReasonError(value)
  return code
}

/** The words for each reason code (the contract's `reasonCodes`); native code sends only the code. */
const speechAvailabilityCopy: Record<SpeechAvailabilityReasonCode, (surface: SpeechDownloadSurface) => string> = {
  'engine-unavailable': () => 'On-device speech recognition (SpeechAnalyzer) is not available on this device.',
  'locale-unsupported': () => 'On-device speech recognition does not support this language yet.',
  'assets-needed': (surface) => speechSystemDownloadMessage(surface, false),
  'assets-downloading': (surface) => speechSystemDownloadMessage(surface, false),
}

export function speechAvailabilityReasonCopy(code: SpeechAvailabilityReasonCode, surface: SpeechDownloadSurface): string {
  return speechAvailabilityCopy[code](surface)
}

/** True when the reason is the system speech model, which the user can fix by allowing the download. */
export function speechAvailabilityReasonIsModel(code: SpeechAvailabilityReasonCode): boolean {
  return code === 'assets-needed' || code === 'assets-downloading'
}
