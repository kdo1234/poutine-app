import type { LoginItemApp, LoginSwitch } from '../darwin/resident'

/** The notification area keeps the process up after the last window closes. */
export function windowsQuitsWhenLastWindowCloses(): boolean {
  return false
}

/** Open at login is the Windows Run key, written through Electron's login-item setting. */
export function windowsLoginSwitch(app: LoginItemApp): LoginSwitch | null {
  return {
    get: () => app.getLoginItemSettings().openAtLogin,
    set: (enabled: boolean) => { app.setLoginItemSettings({ openAtLogin: enabled }) },
  }
}
