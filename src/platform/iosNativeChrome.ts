/**
 * iOS native chrome bridge.
 *
 * On the native iPhone build the navigation bar is rendered by UIKit (see
 * PoutineRootNavigationController.swift). This module is the web half: it pushes
 * the active title and the left `sidebar.leading` menu button into the native
 * chrome via the `PoutineNavBar` Capacitor plugin, and exposes the native → web
 * menu-tap event (dispatched as a `window` CustomEvent).
 *
 * Everything here is a no-op unless running natively on an iPhone, so callers
 * can invoke it unconditionally.
 */
import { lazyModule } from '../domain/lazyModule'
import type { PoutineNavBarPluginContract } from './nativeContracts.generated'
import { isPhoneDeviceClass } from '../domain/deviceClass'
import { currentDeviceClass } from './platformApi'
import { isNativePlatformAvailable } from './nativePluginAvailability'

// The one PoutineNavBar registration lives in capacitorPlatformApi (W14). This loads
// that module on first native use (only ever on the iPhone), keeping Capacitor out of
// the desktop/iPad startup chunk (tests/perf/bundleBudget.perf.test.ts). Calls stay
// in order: each one chains on the same promise. A rejected load is dropped so the
// next call tries again. The plugin is boxed because a Capacitor plugin proxy
// answers every property, `then` included, so resolving a promise with it directly
// would call a native "then" method.
const loadNavBar = lazyModule(() => import('./capacitorPlatformApi').then(({ PoutineNavBar }) => ({
  plugin: PoutineNavBar,
})))

function withNavBar(call: (plugin: PoutineNavBarPluginContract) => Promise<unknown>): void {
  void (async () => {
    try {
      const { plugin } = await loadNavBar()
      return await call(plugin)
    } catch {
      // best-effort: native navigation chrome is optional; the web bar still works
    }
  })()
}

export type NativeNavBarAction = {
  id: string
  label: string
  systemImage: string
  disabled?: boolean
}

/** True only when running inside the native iPhone (Capacitor) shell. */
export function isNativeIPhone(): boolean {
  if (!isPhoneDeviceClass(currentDeviceClass())) return false
  return isNativePlatformAvailable()
}

export function setNativeTitle(title: string, systemImage?: string): void {
  if (!isNativeIPhone()) return
  withNavBar((plugin) => plugin.setTitle({ title, systemImage }))
}

export function showNativeMenuButton(label = 'Menu'): void {
  if (!isNativeIPhone()) return
  withNavBar((plugin) => plugin.setMenuButton({ label }))
}

export function clearNativeMenuButton(): void {
  if (!isNativeIPhone()) return
  withNavBar((plugin) => plugin.clearMenuButton({}))
}

export function setNativeEllipsisButton(): void {
  if (!isNativeIPhone()) return
  withNavBar((plugin) => plugin.setEllipsisButton({}))
}

export function clearNativeEllipsisButton(): void {
  if (!isNativeIPhone()) return
  withNavBar((plugin) => plugin.clearEllipsisButton({}))
}

export function setNativeActionButtons(actions: NativeNavBarAction[]): void {
  if (!isNativeIPhone()) return
  withNavBar((plugin) => plugin.setActionButtons({ actions }))
}

export function clearNativeActionButtons(): void {
  clearNativeEllipsisButton()
}

export function setNativeAppearance(theme: 'dark' | 'light'): void {
  if (!isNativeIPhone()) return
  withNavBar((plugin) => plugin.setAppearance({ theme }))
}

/**
 * Whether a modal sheet or dialog (quick capture, a picker sheet, a confirmation) is open.
 * The native Menu button sits above the web view, so it stays tappable while one is up; the
 * slide-out menu it opens would land under the sheet's backdrop, where it cannot be used
 * (random UI walk, iPhone seed 11). The phone shell ignores Menu taps while one is open.
 */
export function isModalSheetOpen(root: ParentNode = document): boolean {
  return Array.from(root.querySelectorAll('[aria-modal="true"]')).some((element) => !element.closest('.phone-slide-menu'))
}

/** Subscribe to native left menu-button taps. Returns an unsubscribe function. */
export function onNativeMenuTap(handler: () => void): () => void {
  const listener = () => handler()
  window.addEventListener('poutineNavBarMenuTap', listener)
  return () => window.removeEventListener('poutineNavBarMenuTap', listener)
}

/** Subscribe to native right ellipsis-button taps. Returns an unsubscribe function. */
export function onNativeEllipsisTap(handler: () => void): () => void {
  const listener = () => handler()
  window.addEventListener('poutineNavBarEllipsisTap', listener)
  return () => window.removeEventListener('poutineNavBarEllipsisTap', listener)
}

/** Subscribe to native right action-button taps. Returns an unsubscribe function. */
export function onNativeActionButtonTap(handler: (id: string) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ id?: string }>).detail
    if (detail?.id) handler(detail.id)
  }
  window.addEventListener('poutineNavBarActionTap', listener)
  return () => window.removeEventListener('poutineNavBarActionTap', listener)
}
