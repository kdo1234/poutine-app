import { registerPlugin } from '@capacitor/core'
import type {
  PoutineCaptureCaptureRow,
  PoutineCapturePluginContract,
  PoutineCaptureRecordingState,
} from './nativeContracts.generated'

/**
 * Q1 quick capture: the native zero-loss outbox (ios/PoutinePlugins
 * PoutineCapturePlugin). Every capture is durable in the app-group outbox
 * before the plugin resolves; transcription (on device) and the vault write
 * happen natively, so the web layer only drives the UI.
 */
export const PoutineCapture = registerPlugin<PoutineCapturePluginContract>('PoutineCapture')

export type QuickCaptureRow = PoutineCaptureCaptureRow
export type QuickCaptureRecordingState = PoutineCaptureRecordingState

export const idleRecordingState: QuickCaptureRecordingState = { state: 'idle', elapsed: 0, level: 0 }
