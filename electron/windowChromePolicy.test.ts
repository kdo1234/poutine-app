import { describe, expect, it } from 'vitest'
import { quitsWhenAllWindowsClose, trayIconPolicy, windowChromeOptions } from './windowChromePolicy'

describe('window chrome and tray per platform (WN14)', () => {
  it('keeps the Mac title bar and tray exactly as they were', () => {
    expect(windowChromeOptions('darwin')).toEqual({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } })
    expect(trayIconPolicy('darwin')).toEqual({ file: 'assets/poutine-trayTemplate.png', templateImage: true })
    expect(quitsWhenAllWindowsClose('darwin')).toBe(false)
  })

  it('gives Windows overlaid caption buttons, no traffic lights and a colour tray icon', () => {
    const win = windowChromeOptions('win32')
    expect(win).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: true })
    expect(win).not.toHaveProperty('trafficLightPosition')
    expect(trayIconPolicy('win32')).toEqual({ file: 'assets/poutine-fry-icon.png', templateImage: false, size: 16 })
    expect(quitsWhenAllWindowsClose('win32')).toBe(true)
  })

  it('leaves the native frame on Linux', () => {
    expect(windowChromeOptions('linux')).toEqual({})
  })
})
