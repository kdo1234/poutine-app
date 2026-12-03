import { join } from 'node:path'
import { trayIconPolicy } from '../windowChromePolicy'
import type { ResidentTrayDeps } from './darwin/tray'

/** The Windows and Linux tray icon: New Window, Open Recent, Quit. Not the Mac menu. */
export function installColourTray(platform: 'win32' | 'linux', deps: ResidentTrayDeps): boolean {
  try {
    const trayIcon = trayIconPolicy(platform)
    const iconPath = deps.isDev ? join(deps.cwd, trayIcon.file) : join(deps.resourcesPath, 'app.asar', trayIcon.file)
    if (!deps.exists(iconPath)) return false
    const loaded = deps.loadImage(iconPath)
    const image = trayIcon.size ? loaded.resize({ width: trayIcon.size, height: trayIcon.size }) : loaded
    const tray = deps.createTray(image)
    tray.setToolTip('Poutine')
    const vaults = deps.recentVaults()
    const recent = vaults.length > 0
      ? vaults.map((vault) => ({ label: vault, click: () => deps.openVault(vault) }))
      : [{ label: 'No Recent Vaults', enabled: false }]
    tray.setContextMenu(deps.buildMenu([
      { label: 'New Window', click: deps.newWindow },
      { label: 'Open Recent', submenu: recent },
      { type: 'separator' },
      { label: 'Quit', click: deps.quit },
    ]))
    return true
  } catch (error) {
    deps.log(error)
    return false
  }
}
