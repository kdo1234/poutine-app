import { quitsWhenAllWindowsClose } from '../../windowChromePolicy'

export type LoginItemApp = {
  getLoginItemSettings(): { openAtLogin: boolean }
  setLoginItemSettings(settings: { openAtLogin: boolean }): void
}

export type LoginSwitch = {
  get: () => boolean
  set: (enabled: boolean) => void
}

/** The Mac stays up with no window (the menu bar). */
export function macQuitsWhenLastWindowCloses(): boolean {
  return quitsWhenAllWindowsClose('darwin')
}

/** The Mac login item is Electron's open-at-login setting. */
export function macLoginSwitch(app: LoginItemApp): LoginSwitch | null {
  return {
    get: () => app.getLoginItemSettings().openAtLogin,
    set: (enabled: boolean) => { app.setLoginItemSettings({ openAtLogin: enabled }) },
  }
}
