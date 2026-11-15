import type { BrowserWindowConstructorOptions } from 'electron'

/**
 * WN14: the platform-shaped parts of the window and the tray, as pure functions of the platform so a
 * test pins them for darwin and win32. The Mac values are exactly what main.ts passed before.
 */

/** The title bar: the inset traffic lights on the Mac; on Windows the caption buttons are drawn over the page (the tab strip keeps --window-controls-inset-end clear of them); elsewhere the native frame. */
export function windowChromeOptions(platform: NodeJS.Platform): Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'trafficLightPosition' | 'titleBarOverlay'> {
  if (platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } }
  if (platform === 'win32') return { titleBarStyle: 'hidden', titleBarOverlay: true }
  return {}
}

/** The tray icon: a monochrome template image the Mac menu bar tints; a full-colour icon at 16 px elsewhere. */
export function trayIconPolicy(platform: NodeJS.Platform): { file: string; templateImage: boolean; size?: number } {
  if (platform === 'darwin') return { file: 'assets/poutine-trayTemplate.png', templateImage: true }
  return { file: 'assets/poutine-fry-icon.png', templateImage: false, size: 16 }
}

/** Closing the last window quits on every platform but the Mac, where the app stays in the menu bar. */
export function quitsWhenAllWindowsClose(platform: NodeJS.Platform): boolean {
  return platform !== 'darwin'
}
