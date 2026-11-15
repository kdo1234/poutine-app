import { useEffect, useLayoutEffect, useRef } from 'react'
import {
  clearNativeMenuButton,
  isModalSheetOpen,
  isNativeIPhone,
  onNativeMenuTap,
  setNativeAppearance,
  showNativeMenuButton,
} from '../platform/iosNativeChrome'

type Params = {
  onMenuTap: () => void
  menuOpen?: boolean
  resolvedTheme: 'dark' | 'light'
}

/**
 * Bridges the React phone shell to the native iPhone navigation bar.
 * Shows the left `line.3.horizontal` menu button, routes native menu-button
 * taps to open the slide-out menu. The leading native title/menu cluster is
 * owned by useWorkspaceStartupChrome. Keyboard insets are owned by
 * useMobileKeyboardInsets.
 *
 * No-op on non-native / non-iPhone targets.
 */
export function useIOSNativeChrome({ onMenuTap, menuOpen = false, resolvedTheme }: Params): void {
  const onMenuTapRef = useRef(onMenuTap)
  const menuOpenRef = useRef(menuOpen)
  useLayoutEffect(() => {
    onMenuTapRef.current = onMenuTap
    menuOpenRef.current = menuOpen
  }, [onMenuTap, menuOpen])

  // Flag the document so CSS can hide the now-redundant in-web phone chrome,
  // show the native menu button, and wire keyboard insets.
  useEffect(() => {
    if (!isNativeIPhone()) return
    document.body.classList.add('native-ios-chrome')
    return () => {
      document.body.classList.remove('native-ios-chrome')
      clearNativeMenuButton()
    }
  }, [])

  useEffect(() => {
    if (!isNativeIPhone()) return
    setNativeAppearance(resolvedTheme)
  }, [resolvedTheme])

  useEffect(() => {
    if (!isNativeIPhone()) return
    showNativeMenuButton(menuOpen ? 'Close menu' : 'Menu')
  }, [menuOpen])

  // Route native left menu-button taps to open the slide-out menu — not while a modal sheet
  // is up, where the menu would open under the sheet's backdrop (isModalSheetOpen).
  useEffect(() => {
    if (!isNativeIPhone()) return
    return onNativeMenuTap(() => {
      if (!menuOpenRef.current && isModalSheetOpen()) return
      onMenuTapRef.current()
    })
  }, [])
}
