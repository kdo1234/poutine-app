/**
 * Tracks how many app-level overlays (command palette, context/dropdown
 * menus, modals, popovers — anything portaled above the page) are currently
 * mounted. A native child view such as the in-app browser's
 * `WebContentsView` always paints above the DOM regardless of z-index
 * (docs/in-app-browser-design.md), so consumers that own such a view must
 * hide it while any overlay is open. `CenteredPopup` and `AnchoredPopover`
 * register themselves; `BrowserPanel` (and anything similar in the future)
 * subscribes via `useNativeOverlayOpen`.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { createExternalStore } from '../domain/externalStore'

const openCount = createExternalStore(0)

export function nativeOverlayOpenCount(): number {
  return openCount.get()
}

export function isNativeOverlayOpen(): boolean {
  return openCount.get() > 0
}

/** Registers one open overlay instance. Call the returned function once it closes. */
export function registerNativeOverlay(): () => void {
  openCount.update((count) => count + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    openCount.update((count) => Math.max(0, count - 1))
  }
}

/** Test-only: clears state a leaked registration left behind. */
export function resetNativeOverlayRegistryForTests(): void {
  openCount.set(0)
  openCount.clear()
}

/** Registers a native overlay for as long as `active` is true. */
export function useRegisterNativeOverlay(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined
    return registerNativeOverlay()
  }, [active])
}

/** True while at least one native overlay is registered. */
export function useNativeOverlayOpen(): boolean {
  return useSyncExternalStore(openCount.subscribe, isNativeOverlayOpen)
}
