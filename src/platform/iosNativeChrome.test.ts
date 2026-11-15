import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTestDeviceClass } from '../test/deviceClassForTest'
import {
  clearNativeMenuButton,
  isModalSheetOpen,
  isNativeIPhone,
  onNativeActionButtonTap,
  onNativeMenuTap,
  setNativeAppearance,
  setNativeTitle,
  showNativeMenuButton,
} from './iosNativeChrome'

describe('iosNativeChrome', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    useTestDeviceClass('mac')
  })

  it('is not a native iPhone in the test (jsdom) environment', () => {
    expect(isNativeIPhone()).toBe(false)
  })

  it('reports a native iPhone via the shared capability-module Capacitor check', () => {
    useTestDeviceClass('iphone')
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
    expect(isNativeIPhone()).toBe(true)
  })

  it('is not a native iPhone when Capacitor reports a non-native host, even on the iphone device class', () => {
    useTestDeviceClass('iphone')
    vi.stubGlobal('Capacitor', { isNativePlatform: () => false })
    expect(isNativeIPhone()).toBe(false)
  })

  it('title / menu-button calls are no-ops off-device and do not throw', () => {
    expect(() => setNativeTitle('Tasks')).not.toThrow()
    expect(() => showNativeMenuButton()).not.toThrow()
    expect(() => setNativeAppearance('dark')).not.toThrow()
    expect(() => clearNativeMenuButton()).not.toThrow()
  })

  it('delivers native menu-button taps to subscribers', () => {
    const handler = vi.fn()
    const unsubscribe = onNativeMenuTap(handler)
    window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} }))
    expect(handler).toHaveBeenCalledTimes(1)
    unsubscribe()
    window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} }))
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('delivers native action-button taps with the tapped action id', () => {
    const handler = vi.fn()
    const unsubscribe = onNativeActionButtonTap(handler)
    window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: 'close' } }))
    expect(handler).toHaveBeenCalledWith('close')
    unsubscribe()
    window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: 'history' } }))
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('sees an open modal sheet, but not the slide-out menu itself', () => {
    const root = document.createElement('div')
    expect(isModalSheetOpen(root)).toBe(false)
    root.innerHTML = '<nav class="phone-slide-menu"><div aria-modal="true"></div></nav>'
    expect(isModalSheetOpen(root)).toBe(false)
    root.innerHTML = '<div role="dialog" aria-modal="true" aria-label="Quick capture"></div>'
    expect(isModalSheetOpen(root)).toBe(true)
  })
})
