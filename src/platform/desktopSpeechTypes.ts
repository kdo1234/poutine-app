/** Electron preload bridge types for the Mac speech helper. Split out of platformApi.ts: import these types from here, never through a re-export. */

/**
 * Electron preload bridge to the long-running Mac speech helper (E2,
 * shared/contracts/native/speech-helper.json). `src/platform/desktopSpeech.ts`
 * turns it into the standard speech methods (startSpeechRecognition, …) by
 * capturing the microphone as 16 kHz PCM in the renderer.
 */
import type { SpeechAvailabilityReasonCode } from './nativeContracts.generated'
export type DesktopSpeechHelperEvent = import('./nativeContracts.generated').SpeechHelperEventWire
export type DesktopSpeechHelperBridge = {
  start(options: { id: string; language?: string; partials?: boolean }): Promise<{ ok: true; engine?: string }>
  pushPcm(id: string, bytes: Uint8Array): void
  stop(id: string): Promise<{ ok: true }>
  cancel(id: string): Promise<{ ok: true }>
  availability(language?: string): Promise<{ engine: string; state: string; languages: string[]; managedBySystem: boolean; reasonCode?: SpeechAvailabilityReasonCode }>
  prepare(options: { language?: string; consentToSystemDownload?: boolean; progressId?: string }): Promise<{ ok: true }>
  onEvent(callback: (event: DesktopSpeechHelperEvent) => void): () => void
}
