/**
 * The camera capture flow's one owner (docs/camera-capture-ocr-design.md, "Capture", D11): every entry
 * point (chat attach menu, Sources add menu, a source panel's Add Pages, Quick Entry, the note attach
 * sheet) asks this module for pages and says what to do with them. It calls the platform's
 * `capturePages`; on iOS photo mode it loops with a review step (Add page, Done) because the
 * platform returns one photo at a time; on the Mac the docked window already did the review.
 * Camera failures go through the notify owner (UI-4). APP-1: no React here, the review step is a port.
 */
import type { CapturedPage, CapturePagesRequest, CapturePagesResult } from '../domain/ocrTypes'
import type { SourceRecord } from '../domain/types'
import { cameraCaptureFailedNotice } from '../domain/appNotices'
import { nowIso } from '../domain/dateKeys'
import { errorCode } from '../domain/errorText/errorCore'
import { publishAppNotice, publishPermissionDenied, reportUiPromiseFailure } from './appNoticeStore'
import type { SourcePageStore } from '../services/sourcePageStore'

/** What the person chose on the review step. `add` asks for one more page; the pages are the reviewed list (a retake or remove already applied). */
export type CaptureReviewDecision =
  | { action: 'add'; pages: CapturedPage[] }
  | { action: 'done'; pages: CapturedPage[] }
  | { action: 'cancel' }

type CaptureReview = (pages: readonly CapturedPage[]) => Promise<CaptureReviewDecision>

export type CapturePorts = {
  capturePages: (request: CapturePagesRequest) => Promise<CapturePagesResult>
  /** Present where the platform returns one photo at a time (iOS photo mode); absent on the Mac, whose window reviews. */
  review?: CaptureReview
}

/** Pages for `request`, or null when the person cancelled. Rejects with the platform's coded error. */
export async function capturePagesWithReview(ports: CapturePorts, request: CapturePagesRequest): Promise<CapturedPage[] | null> {
  const first = await ports.capturePages(request)
  if ('cancelled' in first) return null
  if (!ports.review || request.mode !== 'photo') return first.pages
  let pages = first.pages
  for (;;) {
    const decision = await ports.review(pages)
    if (decision.action === 'cancel') return null
    pages = decision.pages
    if (decision.action === 'done') return pages.length > 0 ? pages : null
    const next = await ports.capturePages(request)
    // A cancelled extra photo returns to the review with the pages kept.
    if (!('cancelled' in next)) pages = [...pages, ...next.pages]
  }
}

/** Shows a camera failure through the notify owner: no camera, camera denied (Open Settings), a window already open, else the generic runtime notice. */
export function reportCaptureFailure(error: unknown): void {
  const code = errorCode(error)
  if (code === 'camera-unavailable' || code === 'busy') publishAppNotice(cameraCaptureFailedNotice(code))
  else if (code === 'camera-denied' || code === 'permission-camera') publishPermissionDenied('camera')
  else reportUiPromiseFailure(error)
}

/**
 * Captures pages and hands them to `save`; nothing is saved when the person cancels, and a failure of
 * the camera or of `save` becomes a notice. Returns what `save` returned, or null.
 */
export async function captureThen<T>(ports: CapturePorts, request: CapturePagesRequest, save: (pages: CapturedPage[]) => T | Promise<T>): Promise<T | null> {
  try {
    const pages = await capturePagesWithReview(ports, request)
    return pages ? await save(pages) : null
  } catch (error: unknown) {
    reportCaptureFailure(error)
    return null
  }
}

/** The source ids a chat or a source panel links the new pages to (CAM-1 `createImageSource` links). */
export type CaptureLinks = { chatId?: string; projectId?: string; taskId?: string; people?: string[] }

/** "New Source from Camera": one image source with every captured page. No recognizer is passed: the page store uses the platform's. */
export function captureIntoSource(
  ports: CapturePorts,
  store: Pick<SourcePageStore, 'createImageSource'>,
  request: Pick<CapturePagesRequest, 'mode'>,
  links?: CaptureLinks,
): Promise<SourceRecord | null> {
  return captureThen(ports, { ...request, purpose: 'source' }, (pages) => store.createImageSource({ pages, ...(links ? { links } : {}) }))
}

/** A source panel's Add Pages: the captured pages join the source after its last page. */
export function captureIntoExistingSource(
  ports: CapturePorts,
  store: Pick<SourcePageStore, 'appendPages'>,
  sourceId: string,
  request: Pick<CapturePagesRequest, 'mode'>,
): Promise<SourceRecord | null> {
  return captureThen(ports, { ...request, purpose: 'source' }, (pages) => store.appendPages(sourceId, pages))
}

/**
 * The chat attach menu's Take Photo and Scan Document: ONE attachment for the N pages. `attach` is the
 * composer's adapter that stores the pages as one source linked to the chat and puts a single chip on
 * the composer (AssistantChat: createImageSource, then attachSourceToComposer).
 */
export async function captureIntoChat(
  ports: CapturePorts,
  request: Pick<CapturePagesRequest, 'mode'>,
  attach: (pages: CapturedPage[]) => void | Promise<void>,
): Promise<boolean> {
  const done = await captureThen(ports, { ...request, purpose: 'chat' }, async (pages) => {
    await attach(pages)
    return true
  })
  return done === true
}

/** A captured page as the file the composer's file intake takes (the interim chat attach, one chip per page). */
export function capturedPageFile(page: CapturedPage, index: number, at: string = nowIso()): File {
  const stamp = at.replace(/[:.]/g, '-').slice(0, 19)
  return new File([page.bytes as BlobPart], `Photo ${stamp}${index > 0 ? ` ${index + 1}` : ''}.jpg`, { type: page.mimeType })
}
