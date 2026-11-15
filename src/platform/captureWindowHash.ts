/**
 * The URL hash that makes the app's renderer page show the capture window instead of the workspace
 * (src/main.tsx). Main builds it (electron/captureWindowHost.ts); the renderer parses it.
 */
import type { CapturePagesRequest } from '../domain/ocrTypes'
import type { CaptureDockSide } from './captureIpcChannels'

export type CaptureWindowParams = { mode: CapturePagesRequest['mode']; side: CaptureDockSide }

const prefix = '#capture-window'

export function captureWindowHash(params: CaptureWindowParams): string {
  return `${prefix}?mode=${params.mode}&side=${params.side}`
}

/** The params when `hash` is the capture window's, else null. */
export function parseCaptureWindowHash(hash: string): CaptureWindowParams | null {
  if (!hash.startsWith(prefix)) return null
  const query = new URLSearchParams(hash.slice(prefix.length).replace(/^\?/u, ''))
  return { mode: query.get('mode') === 'document' ? 'document' : 'photo', side: query.get('side') === 'left' ? 'left' : 'right' }
}
