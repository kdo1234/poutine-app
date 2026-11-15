// Keeps automated/dev windows off the owner's main screen. POUTINE_WINDOW_DISPLAY:
//   "secondary"  → a virtual display (label contains "Virtual") if one is attached, else the
//                  first non-primary display, else the primary one. A virtual display is one
//                  nobody looks at; a physical external monitor may be the screen in use.
//   <text>       → the first display whose label contains <text> (e.g. "Virtual")
// Unset → Electron's default placement (normal app launches are unaffected).

import { launchSeam } from './devOnlyEnv'

export type PlacementDisplay = {
  id: number
  label: string
  workArea: { x: number; y: number; width: number; height: number }
}

export function chooseWindowDisplay(
  target: string | undefined,
  displays: readonly PlacementDisplay[],
  primaryId: number,
): PlacementDisplay | null {
  const wanted = target?.trim()
  if (!wanted || displays.length === 0) return null
  if (wanted.toLowerCase() === 'secondary') {
    const others = displays.filter((display) => display.id !== primaryId)
    return others.find((display) => /\bvirtual\b/iu.test(display.label))
      ?? others[0]
      ?? displays.find((display) => display.id === primaryId)
      ?? null
  }
  const needle = wanted.toLowerCase()
  return displays.find((display) => display.label.toLowerCase().includes(needle)) ?? null
}

/** Centre a window of the given size inside the display's work area. */
export function boundsOnDisplay(size: { width: number; height: number }, display: PlacementDisplay) {
  const width = Math.min(size.width, display.workArea.width)
  const height = Math.min(size.height, display.workArea.height)
  return {
    x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
    y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
    width,
    height,
  }
}

/**
 * POUTINE_WINDOW_INACTIVE=1 (Electron e2e harness, dev:temp): app windows appear without
 * activating the app, so they never take keyboard focus from the app the owner is typing
 * in (a stray key once landed in a test's editor). Automation drives the page over CDP,
 * which needs no OS focus. Unset → windows show and activate as usual.
 *
 * On macOS a newly launched regular app is already frontmost before its window is shown,
 * and showInactive does not resign that. An accessory app never becomes frontmost on
 * launch (no Dock icon). Clicking its window still activates it, so dev:temp can be typed in.
 */
export function windowActivationPolicy(env: Record<string, string | undefined> = process.env) {
  const inactive = launchSeam(env, 'POUTINE_WINDOW_INACTIVE')?.trim() === '1'
  return {
    showOnCreate: !inactive,
    activate: !inactive,
    activationPolicy: inactive ? 'accessory' as const : 'regular' as const,
  }
}
