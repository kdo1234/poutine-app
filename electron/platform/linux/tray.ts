import { installColourTray } from '../colourTray'
import type { ResidentTrayDeps } from '../darwin/tray'

/** Colour tray icon: New Window, Open Recent, Quit. Not the Mac menu. */
export function installLinuxTray(deps: ResidentTrayDeps): boolean {
  return installColourTray('linux', deps)
}
