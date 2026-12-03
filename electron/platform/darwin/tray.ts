import { join } from 'node:path'
import { trayIconPolicy } from '../../windowChromePolicy'

type TrayMenuItem = { label?: string; enabled?: boolean; type?: 'separator'; click?: () => void; submenu?: TrayMenuItem[] }

export type TrayImage = { resize(size: { width: number; height: number }): TrayImage; setTemplateImage(value: boolean): void }

/** What the resident tray can ask the app to do. The Mac menu uses open, sync, and quit. */
export type ResidentTrayDeps = {
  platform: NodeJS.Platform
  isDev: boolean
  cwd: string
  resourcesPath: string
  exists: (path: string) => boolean
  loadImage: (path: string) => TrayImage
  createTray: (image: TrayImage) => { setToolTip(text: string): void; setContextMenu(menu: unknown): void }
  buildMenu: (items: TrayMenuItem[]) => unknown
  open: () => void
  newWindow: () => void
  recentVaults: () => readonly string[]
  openVault: (path: string) => void
  syncNow: () => void
  quit: () => void
  log: (error: unknown) => void
}

/** Mac menu-bar tray: Open Poutine, Sync Now, Quit. */
export function installMacTray(deps: ResidentTrayDeps): boolean {
  try {
    const trayIcon = trayIconPolicy(deps.platform)
    const iconPath = deps.isDev ? join(deps.cwd, trayIcon.file) : join(deps.resourcesPath, 'app.asar', trayIcon.file)
    if (!deps.exists(iconPath)) return false
    const loaded = deps.loadImage(iconPath)
    const image = trayIcon.size ? loaded.resize({ width: trayIcon.size, height: trayIcon.size }) : loaded
    if (trayIcon.templateImage) image.setTemplateImage(true)
    const tray = deps.createTray(image)
    tray.setToolTip('Poutine')
    tray.setContextMenu(deps.buildMenu([
      { label: 'Poutine', enabled: false },
      { type: 'separator' },
      { label: 'Open Poutine', click: deps.open },
      { label: 'Sync Now', click: deps.syncNow },
      { type: 'separator' },
      { label: 'Quit', click: deps.quit },
    ]))
    return true
  } catch (error) {
    deps.log(error)
    return false
  }
}
