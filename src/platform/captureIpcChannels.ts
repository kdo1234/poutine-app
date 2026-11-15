/**
 * capture:* rows of the IPC channel table (docs/camera-capture-ocr-design.md, D10). A window asks
 * `capture:pages`; the docked capture window answers through `capture:finish`, `capture:cancel` and
 * `capture:dock`, which main accepts from that window's webContents only (SEC-1,
 * electron/captureWindow.ts).
 */
import type { CapturedPage, CapturePagesRequest, CapturePagesResult } from '../domain/ocrTypes'
import type { SourceRecord } from '../domain/types'
import { invoke, v } from './ipcContract'

/** The side of the display the capture window sits flush against. */
export type CaptureDockSide = 'left' | 'right'

/** What a window asks of `capture:pages`: the request plus this device's stored edge, so the Mac window opens docked there first (iOS ignores it). */
export type CaptureRequest = CapturePagesRequest & { dockSide?: CaptureDockSide }

const capturedPage = v.shape<CapturedPage>()({
  bytes: v.bytes,
  width: v.number,
  height: v.number,
  mimeType: v.oneOf('image/jpeg'),
})

export const captureIpcChannels = {
  /** Opens the capture window and resolves with its pages. Rejects `busy` (one is open) or `camera-denied`. */
  'capture:pages': invoke<CapturePagesResult>()(v.shape<CaptureRequest>()({
    mode: v.oneOf('photo', 'document'),
    purpose: v.oneOf('chat', 'source', 'note', 'quickEntry'),
    dockSide: v.optional(v.oneOf('left', 'right')),
  })),
  /** Any image a window takes in (bytes, its MIME type) as a D4 page: JPEG 0.85, longest edge 4096, orientation applied, no EXIF (electron/pageImageNormalizer.ts). */
  'capture:normalizePage': invoke<CapturedPage>()(v.bytes, v.string),
  /** Re-reads one page of an image source with an engine (vault root, source id, page id, engine) and chooses its reading again (D8; src/services/pageOcr.ts). */
  'capture:rerunPageOcr': invoke<SourceRecord>()(v.string, v.string, v.string, v.oneOf('apple-vision', 'ollama')),
  /** From the capture window: the pages are done; main relays them to the requester and closes the window. */
  'capture:finish': invoke<{ ok: true }>()(v.arrayOf(capturedPage)),
  /** From the capture window: nothing taken. */
  'capture:cancel': invoke<{ ok: true }>()(),
  /** From the capture window: move to the other edge of the display. */
  'capture:dock': invoke<{ ok: true }>()(v.oneOf('left', 'right')),
} as const
