/**
 * SM11: window geometry. A window never gets smaller than the narrowest layout the desktop
 * shell supports (the sidebar plus one panel), a saved frame is restored only while its title
 * bar can be grabbed on some display (otherwise it is clamped onto the nearest one, as AppKit's
 * constrainFrameRect does), and a new window cascades on the display of the focused window.
 */
import { clamp } from '../src/domain/clamp'

export type Frame = { x: number, y: number, width: number, height: number }

/** The narrowest width one panel stays usable at. The window minimum below holds the widest sidebar (`maxSidebarWidth`) plus this; windowGeometry.test.ts ties them. */
export const narrowestPanelWidth = 380

/** The widest sidebar plus the narrowest usable panel; below this panels overlap. */
export const windowMinimumSize = { width: 720, height: 480 } as const

/** Height of the draggable title bar strip (hiddenInset traffic lights sit inside it). */
const titleBarHeight = 28
const cascadeStep = 32
const cascadeMax = 192

function intersects(left: Frame, right: Frame): boolean {
  return left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y
}

function distanceToCenter(frame: Frame, area: Frame): number {
  const dx = frame.x + frame.width / 2 - (area.x + area.width / 2)
  const dy = frame.y + frame.height / 2 - (area.y + area.height / 2)
  return dx * dx + dy * dy
}

/** The frame to restore: as saved while its title bar meets a work area, else clamped onto the nearest. */
export function restoredWindowFrame<T extends Frame>(saved: T, workAreas: Frame[]): T {
  const titleBar = { x: saved.x, y: saved.y, width: saved.width, height: Math.min(titleBarHeight, saved.height) }
  if (workAreas.length === 0 || workAreas.some((area) => intersects(titleBar, area))) return saved
  const nearest = workAreas.reduce((best, area) => (distanceToCenter(saved, area) < distanceToCenter(saved, best) ? area : best), workAreas[0] as Frame)
  const width = Math.min(saved.width, nearest.width)
  const height = Math.min(saved.height, nearest.height)
  return {
    ...saved,
    width,
    height,
    x: clamp(saved.x, nearest.x, nearest.x + nearest.width - width),
    y: clamp(saved.y, nearest.y, nearest.y + nearest.height - height),
  }
}

/** A new window's frame on `workArea` (the focused window's display), cascaded by how many are open. */
export function cascadedWindowFrame(size: { width: number, height: number }, workArea: Frame, openWindows: number): Frame {
  const offset = Math.min(openWindows * cascadeStep, cascadeMax)
  const width = Math.min(size.width, workArea.width)
  const height = Math.min(size.height, workArea.height)
  return {
    width,
    height,
    x: clamp(workArea.x + offset, workArea.x, workArea.x + workArea.width - width),
    y: clamp(workArea.y + offset, workArea.y, workArea.y + workArea.height - height),
  }
}

type RestorableWindow = {
  setBounds: (bounds: Frame) => void
  maximize: () => void
  setFullScreen: (flag: boolean) => void
}

/** Applies the saved frame, then the maximized and full-screen flags. A missing state leaves the window alone. */
export function applySavedWindowState(
  win: RestorableWindow,
  state: (Frame & { isMaximized?: boolean, isFullScreen?: boolean }) | null,
): void {
  if (!state) return
  win.setBounds({ x: state.x, y: state.y, width: state.width, height: state.height })
  if (state.isMaximized) win.maximize()
  if (state.isFullScreen) win.setFullScreen(true)
}
