import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

export function viewportLayerPortalTarget(anchor?: Element | null) {
  if (typeof document === 'undefined') return null
  const closestAppShell = anchor?.closest('.app-shell')
  if (closestAppShell instanceof HTMLElement) return closestAppShell
  const appShell = document.querySelector('.app-shell')
  return appShell instanceof HTMLElement ? appShell : document.body
}

/**
 * Fixed viewport layer that is not anchored to an element (the quick-capture button, the
 * note editor's keyboard pill and bottom toolbar): rendered into the `.app-shell` root so
 * panel stacking contexts don't clip it and the theme tokens stay in scope. Anchored
 * popovers use AnchoredPopover instead.
 */
export function AppShellLayer({ children }: { children: ReactNode }) {
  const target = viewportLayerPortalTarget()
  return target ? createPortal(children, target) : null
}
