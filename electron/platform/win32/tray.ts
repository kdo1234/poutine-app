import { installColourTray } from '../colourTray'
import type { ResidentTrayDeps } from '../darwin/tray'

/** Notification-area icon: New Window, Open Recent, Quit. Not the Mac menu. */
export function installWindowsTray(deps: ResidentTrayDeps): boolean {
  return installColourTray('win32', deps)
}
