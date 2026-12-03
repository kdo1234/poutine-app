import { describe, expect, it } from 'vitest'
import { isDesktopDeviceClass, isIPadDeviceClass, isLinuxDeviceClass, isMacDeviceClass, isMobileDeviceClass, isPhoneDeviceClass, isWindowsDeviceClass } from './deviceClass'

describe('device class predicates', () => {
  it('names desktop and mobile classes without reading the host', () => {
    expect(isMacDeviceClass('mac')).toBe(true)
    expect(isWindowsDeviceClass('windows')).toBe(true)
    expect(isLinuxDeviceClass('linux')).toBe(true)
    expect(isLinuxDeviceClass('windows')).toBe(false)
    expect(isDesktopDeviceClass('mac')).toBe(true)
    expect(isDesktopDeviceClass('windows')).toBe(true)
    expect(isDesktopDeviceClass('linux')).toBe(true)
    expect(isDesktopDeviceClass('ipad')).toBe(false)
    expect(isPhoneDeviceClass('iphone')).toBe(true)
    expect(isPhoneDeviceClass('ipad')).toBe(false)
    expect(isIPadDeviceClass('ipad')).toBe(true)
    expect(isMobileDeviceClass('iphone')).toBe(true)
    expect(isMobileDeviceClass('mac')).toBe(false)
  })
})