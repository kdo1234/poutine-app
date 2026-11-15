import { app, screen, type BrowserWindow } from 'electron'
import { boundsOnDisplay, chooseWindowDisplay, windowActivationPolicy } from './windowPlacement'
import { devOnlyEnv } from './devOnlyEnv'

/** Bounds for a new window on POUTINE_WINDOW_DISPLAY, so it is CREATED there (no flash on
 *  the main screen). Null when unset or no matching display. */
export function automationInitialBounds(size: { width: number; height: number }, target = devOnlyEnv('POUTINE_WINDOW_DISPLAY')) {
  if (!target?.trim()) return null
  const displays = screen.getAllDisplays().map((display) => ({ id: display.id, label: display.label, workArea: display.workArea }))
  const chosen = chooseWindowDisplay(target, displays, screen.getPrimaryDisplay().id)
  return chosen ? boundsOnDisplay(size, chosen) : null
}

/** Move every new window to POUTINE_WINDOW_DISPLAY (tests, dev:temp); no-op when unset.
 *  Fallback for windows not created through createWindow (they're created with
 *  automationInitialBounds and never show on the main screen). */
export function installAutomationWindowPlacement(target = devOnlyEnv('POUTINE_WINDOW_DISPLAY')) {
  if (!target?.trim()) return
  const place = (win: BrowserWindow) => {
    const displays = screen.getAllDisplays().map((display) => ({ id: display.id, label: display.label, workArea: display.workArea }))
    const chosen = chooseWindowDisplay(target, displays, screen.getPrimaryDisplay().id)
    if (!chosen) return
    const [width = 0, height = 0] = win.getSize()
    win.setBounds(boundsOnDisplay({ width, height }, chosen))
  }
  app.on('browser-window-created', (_event, win) => place(win))
}

/** Bring an existing app window forward: shown and focused normally, shown without
 *  activating the app under POUTINE_WINDOW_INACTIVE (windowActivationPolicy). */
export function presentWindow(win: BrowserWindow, policy = windowActivationPolicy()) {
  if (win.isMinimized()) win.restore()
  if (!policy.activate) {
    if (!win.isVisible()) win.showInactive()
    return
  }
  win.show()
  win.focus()
}
