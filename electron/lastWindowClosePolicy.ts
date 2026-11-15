/**
 * What closing an app window does (sweep 27 D3, LR4). On macOS the app keeps running with no
 * window, so closing the LAST window hides it instead: its renderer, and the scheduler that runs
 * the vault's routines there, stay alive, and the Dock icon (`activate`) shows it again. Quit
 * really quits. Other platforms, and every other window, close.
 */
export function windowCloseAction(input: { platform: NodeJS.Platform; quitting: boolean; lastOpenWindow: boolean }): 'hide' | 'close' {
  return input.platform === 'darwin' && !input.quitting && input.lastOpenWindow ? 'hide' : 'close'
}

/** The window `activate` shows again: a hidden one when no window is visible, else none. */
export function windowToShowOnActivate<W extends { isDestroyed(): boolean; isVisible(): boolean }>(windows: readonly W[]): W | null {
  const open = windows.filter((window) => !window.isDestroyed())
  if (open.some((window) => window.isVisible())) return null
  return open[0] ?? null
}
