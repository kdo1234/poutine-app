import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { isIPadDeviceClass, type DeviceClass } from './deviceClass'
import { layoutBreakpoints } from './layoutBreakpoints'

/**
 * iPad compact width (a narrow Split View / Stage Manager window, about a third or half of
 * the screen): the sidebar no longer fits beside the content. Below this width the iPad
 * hides the sidebar, opens it over the content from its button (CSS: mobile-layout.css,
 * `data-compact-width`), and closes it again once a destination is chosen.
 */
const ipadCompactWidth = layoutBreakpoints.medium

export function isIPadCompactWidth(deviceClass: DeviceClass, windowWidth: number) {
  return isIPadDeviceClass(deviceClass) && windowWidth > 0 && windowWidth < ipadCompactWidth
}

type Context = {
  deviceClass: DeviceClass
  sidebarCollapsed: boolean
  setSidebarCollapsed: Dispatch<SetStateAction<boolean>>
  /** Changes whenever a panel is opened or focused (the sidebar closes after a choice). */
  navigationKey: string
}

/**
 * Returns whether the iPad window is compact, and the boot restore of the saved sidebar state
 * (Y7); hides/restores the sidebar across the boundary. A compact window keeps the restored
 * state for when it widens again, and its forced collapse is never saved (the side effects
 * leave the sidebar out while `compact`).
 */
export function useIPadCompactSidebar({ deviceClass, sidebarCollapsed, setSidebarCollapsed, navigationKey }: Context) {
  const measure = () => (typeof window === 'undefined' ? 0 : window.innerWidth)
  const [compact, setCompact] = useState(() => isIPadCompactWidth(deviceClass, measure()))
  // The sidebar state the person had before the window became compact, restored after.
  const collapsedBeforeCompact = useRef<boolean | null>(null)
  const compactRef = useRef(compact)
  const restoreSidebarCollapsed = useCallback((collapsed: boolean) => {
    if (compactRef.current) collapsedBeforeCompact.current = collapsed
    else setSidebarCollapsed(collapsed)
  }, [setSidebarCollapsed])

  useEffect(() => {
    if (!isIPadDeviceClass(deviceClass)) return undefined
    const update = () => setCompact(isIPadCompactWidth(deviceClass, measure()))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [deviceClass])

  useEffect(() => {
    compactRef.current = compact
    if (compact) {
      if (collapsedBeforeCompact.current === null) collapsedBeforeCompact.current = sidebarCollapsed
      setSidebarCollapsed(true)
    } else if (collapsedBeforeCompact.current !== null) {
      setSidebarCollapsed(collapsedBeforeCompact.current)
      collapsedBeforeCompact.current = null
    }
    // Only when crossing the boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact])

  const lastNavigation = useRef(navigationKey)
  useEffect(() => {
    if (lastNavigation.current === navigationKey) return
    lastNavigation.current = navigationKey
    if (compact && !sidebarCollapsed) setSidebarCollapsed(true)
  }, [compact, navigationKey, sidebarCollapsed, setSidebarCollapsed])

  return { compact, restoreSidebarCollapsed }
}
