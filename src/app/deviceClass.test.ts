import { afterEach, describe, expect, it, vi } from 'vitest'

async function freshDeviceClassModule() {
  vi.resetModules()
  return import('./deviceClass')
}

describe('knownDeviceClass', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('resolves immediately with mac off mobile', async () => {
    vi.stubGlobal('__PLATFORM__', 'desktop')
    const { knownDeviceClass } = await freshDeviceClassModule()

    await expect(knownDeviceClass()).resolves.toBe('mac')
  })

  it('is windows on a Windows desktop host, which is a desktop class and not a mobile one', async () => {
    vi.stubGlobal('__PLATFORM__', 'desktop')
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const { getDeviceClass, isDesktopDeviceClass, isMobileDeviceClass } = await freshDeviceClassModule()

    expect(getDeviceClass()).toBe('windows')
    expect(isDesktopDeviceClass('windows')).toBe(true)
    expect(isMobileDeviceClass('windows')).toBe(false)
    expect(isMobileDeviceClass('ipad')).toBe(true)
  })

  it('waits on mobile for the native device kind instead of the screen heuristic', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const { getDeviceClass, knownDeviceClass, setDeviceClass } = await freshDeviceClassModule()
    // jsdom's screen is narrower than 768, so the heuristic guesses "iphone".
    expect(getDeviceClass()).toBe('iphone')
    let settled: string | undefined
    const known = knownDeviceClass().then((value) => { settled = value; return value })

    await Promise.resolve()
    expect(settled).toBeUndefined()

    setDeviceClass('ipad')
    await expect(known).resolves.toBe('ipad')
    await expect(knownDeviceClass()).resolves.toBe('ipad')
  })

  it('falls back to the screen heuristic when native never answers', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const { knownDeviceClass } = await freshDeviceClassModule()

    const known = knownDeviceClass(1000)
    vi.advanceTimersByTime(1000)

    await expect(known).resolves.toBe('iphone')
  })
})

describe('boot registration of the device class reader', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('importing deviceClass registers nothing; registerDeviceClassReader makes platformApi read the class', async () => {
    vi.resetModules()
    vi.stubGlobal('__PLATFORM__', 'desktop')
    const platform = await import('../platform/platformApi')
    const deviceClass = await import('./deviceClass')
    deviceClass.setDeviceClass('windows')
    expect(platform.currentDeviceClass()).toBe('mac')
    deviceClass.registerDeviceClassReader()
    expect(platform.currentDeviceClass()).toBe('windows')
  })

  it('src/main.tsx registers the reader before the first platform call', async () => {
    const { readFileSync } = await import('node:fs')
    const main = readFileSync('src/main.tsx', 'utf8')
    const register = main.indexOf('\nregisterDeviceClassReader()')
    expect(register).toBeGreaterThan(0)
    expect(register).toBeLessThan(main.indexOf('initPlatformApi(', register))
    expect(register).toBeLessThan(main.indexOf('setDeviceClass(', register))
  })
})
