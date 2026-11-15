/**
 * The Mac capture window (docs/camera-capture-ocr-design.md, D10, D11): one narrow always-on-top
 * window docked flush to the left or right edge of the requesting window's display, so a page held
 * up to the camera never covers the preview or the shutter button. A window asks `capture:pages`;
 * this module opens the window and resolves that call with the pages the window sends through
 * `capture:finish` (or `{ cancelled: true }` when it is cancelled or closed). Main relays the pages
 * and keeps nothing: the pending call holds only its resolver. `capture:finish`, `capture:cancel`
 * and `capture:dock` are accepted from the capture window's own webContents only (SEC-1).
 */
import { CodedError } from '../src/domain/errorText/errorCore'
import type { CapturePagesRequest, CapturePagesResult, CapturedPage } from '../src/domain/ocrTypes'
import type { CaptureDockSide } from '../src/platform/captureIpcChannels'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

const captureWindowWidth = 380

type Rect = { x: number; y: number; width: number; height: number }

/** Full work-area height, flush to the left or right edge of the display's work area. */
export function dockedCaptureBounds(workArea: Rect, side: CaptureDockSide, width: number = captureWindowWidth): Rect {
  const w = Math.min(width, workArea.width)
  return { x: side === 'left' ? workArea.x : workArea.x + workArea.width - w, y: workArea.y, width: w, height: workArea.height }
}

/** The part of the Electron window the owner uses (a test passes a fake). */
export type CaptureWindowHandle = {
  webContentsId: number
  isDestroyed(): boolean
  focus(): void
  setBounds(bounds: Rect): void
  close(): void
  onClosed(listener: () => void): void
}

export type CaptureWindowDeps = {
  /** The work area of the display holding the window whose webContents id is `requesterId`. */
  workAreaFor(requesterId: number): Rect
  /** `systemPreferences.askForMediaAccess('camera')`: true when the camera is allowed. */
  askCameraAccess(): Promise<boolean>
  /** Takes the user to the System Settings camera pane (src/domain/permissions.ts 'camera'). */
  openCameraSettings(): Promise<unknown>
  /** Builds the window (always on top, 'floating', not fullscreenable, title "Camera") showing the capture renderer. */
  createWindow(bounds: Rect, params: { mode: CapturePagesRequest['mode']; side: CaptureDockSide }): CaptureWindowHandle
}

type SenderEvent = { sender: { id: number } }
type IpcLike = Pick<IpcRegistrar<SenderEvent>, 'handle'>

type Open = { window: CaptureWindowHandle; workArea: Rect; side: CaptureDockSide; settle: (result: CapturePagesResult) => void }

/** `openWebContentsId` is the open capture window's webContents id, or null: the only window the camera permission may go to. */
export function registerCaptureWindowIpc(ipc: IpcLike, deps: CaptureWindowDeps): { openWebContentsId(): number | null } {
  let open: Open | null = null
  let opening = false
  let side: CaptureDockSide = 'right'

  const fromCaptureWindow = (event: SenderEvent): Open => {
    if (!open || open.window.webContentsId !== event.sender.id) throw new CodedError('forbidden', 'Only the capture window may use this channel.')
    return open
  }

  ipc.handle('capture:pages', async (event, request) => {
    if (open || opening) {
      if (open && !open.window.isDestroyed()) open.window.focus()
      throw new CodedError('busy', 'A capture window is already open.')
    }
    opening = true
    try {
      if (!(await deps.askCameraAccess())) {
        await deps.openCameraSettings()
        throw new CodedError('camera-denied', 'Camera access is turned off for Poutine.')
      }
      // The requesting device's stored edge wins over main's last remembered one, so the window opens docked where it stays.
      if (request.dockSide) side = request.dockSide
      const workArea = deps.workAreaFor(event.sender.id)
      return await new Promise<CapturePagesResult>((resolve) => {
        const window = deps.createWindow(dockedCaptureBounds(workArea, side), { mode: request.mode, side })
        const current: Open = {
          window,
          workArea,
          side,
          settle: (result) => {
            if (open !== current) return
            open = null
            resolve(result)
            if (!window.isDestroyed()) window.close()
          },
        }
        open = current
        window.onClosed(() => current.settle({ cancelled: true }))
      })
    } finally {
      opening = false
    }
  })

  ipc.handle('capture:finish', (event, pages: CapturedPage[]) => {
    fromCaptureWindow(event).settle(pages.length > 0 ? { pages } : { cancelled: true })
    return { ok: true as const }
  })
  ipc.handle('capture:cancel', (event) => {
    fromCaptureWindow(event).settle({ cancelled: true })
    return { ok: true as const }
  })
  ipc.handle('capture:dock', (event, next) => {
    const current = fromCaptureWindow(event)
    side = next
    current.side = next
    current.window.setBounds(dockedCaptureBounds(current.workArea, next))
    return { ok: true as const }
  })
  return { openWebContentsId: () => (open && !open.window.isDestroyed() ? open.window.webContentsId : null) }
}
