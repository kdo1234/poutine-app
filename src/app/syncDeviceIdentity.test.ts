import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  syncDeviceIdentityFromSettings,
  syncDeviceIdentityWithDeviceInfo,
  createSyncDeviceIdentity,
  createSyncPairingSession,
  cryptoRandomUUID,
  defaultSyncDeviceName,
  normalizeSyncDeviceId,
} from './syncDeviceIdentity'

describe('bluetooth device identity', () => {
  it('loads a complete local identity from app settings', () => {
    expect(syncDeviceIdentityFromSettings({
      bluetoothDeviceIdentity: {
        deviceId: ' macbook_alex ',
        deviceName: " Alex's MacBook ",
        publicKey: ' key ',
      },
    })).toEqual({
      deviceId: 'macbook_alex',
      deviceName: "Alex's MacBook",
      publicKey: 'key',
    })
    expect(syncDeviceIdentityFromSettings({ bluetoothDeviceIdentity: { deviceId: 'macbook_alex' } })).toBeNull()
  })

  it('normalizes user-entered device ids without using pairing codes', () => {
    expect(normalizeSyncDeviceId(" Alex's MacBook Pro ")).toBe('alex_s_macbook_pro')
    expect(normalizeSyncDeviceId('123456')).toBe('123456')
  })

  it('creates stable identity seeds and temporary pairing sessions separately', async () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => '11111111-2222-4333-8444-555555555555',
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(7)
        return bytes
      },
      subtle: {
        generateKey: vi.fn(async () => ({ publicKey: {} })),
        exportKey: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
      },
    })

    const identity = await createSyncDeviceIdentity({ deviceId: 'mac-lasting-1', deviceName: 'iPad' })
    const session = createSyncPairingSession()

    // Desktop has no native vendor id: the deviceId is the one main minted at boot.
    expect(identity.deviceId).toBe('mac-lasting-1')
    expect(identity.deviceName).toBe('iPad')
    expect(identity.publicKey).toBe('AQID')
    expect(session.pairingSessionId).toBe('11111111-2222-4333-8444-555555555555')
    // The pairing code is generated natively; the renderer session carries only public ids.
    expect(Object.keys(session).sort()).toEqual(['nonce', 'pairingSessionId'])
  })

  it('creates UUIDs and pairing sessions from secure random bytes when randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.forEach((_, index) => { bytes[index] = index })
        return bytes
      },
    })

    expect(cryptoRandomUUID()).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f')
    expect(createSyncPairingSession()).toMatchObject({
      pairingSessionId: '00010203-0405-4607-8809-0a0b0c0d0e0f',
      nonce: 'AAECAwQFBgcICQoLDA0ODw==',
    })
  })

  it('refuses to create pairing sessions without secure randomness', async () => {
    vi.stubGlobal('crypto', {
      subtle: {
        generateKey: vi.fn(async () => ({ publicKey: {} })),
        exportKey: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
      },
    })

    // The device id comes from main, so an identity needs no randomness here.
    await expect(createSyncDeviceIdentity({ deviceId: 'mac-lasting-1', deviceName: 'iPad' })).resolves.toMatchObject({ deviceId: 'mac-lasting-1' })
    expect(() => createSyncPairingSession()).toThrow('Secure random byte generation is unavailable')

    vi.stubGlobal('crypto', { randomUUID: () => '11111111-2222-4333-8444-555555555555' })
    expect(() => createSyncPairingSession()).toThrow('Secure random byte generation is unavailable')
  })

  it('uses native iPad device info instead of iPadOS browser Mac platform fallback', async () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(3)
        return bytes
      },
      subtle: {
        generateKey: vi.fn(async () => ({ publicKey: {} })),
        exportKey: vi.fn(async () => new Uint8Array([4, 5, 6]).buffer),
      },
    })

    const deviceInfo = {
      kind: 'ipad' as const,
      deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
      name: "Alex's iPad",
      modelName: 'iPad',
      systemName: 'iPadOS',
      systemVersion: '18.5',
    }

    expect(defaultSyncDeviceName(deviceInfo)).toBe("Alex's iPad (iPadOS 18.5)")
    await expect(createSyncDeviceIdentity({ deviceId: 'mac-lasting-1' }, deviceInfo)).resolves.toMatchObject({
      deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
      deviceName: "Alex's iPad (iPadOS 18.5)",
    })
  })

  it('repairs stale generic Mac names on mobile using native device info', () => {
    const identity = { deviceId: 'ipad_alex', deviceName: 'Mac', publicKey: 'key' }

    expect(syncDeviceIdentityWithDeviceInfo(identity, {
      kind: 'ipad',
      deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
      name: 'iPad',
      modelName: 'iPad',
      systemName: 'iPadOS',
      systemVersion: '18.5',
    })).toEqual({
      deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
      deviceName: 'iPad (iPadOS 18.5)',
      publicKey: 'key',
    })

    expect(syncDeviceIdentityWithDeviceInfo({ ...identity, deviceName: "Alex's Tablet" }, {
      kind: 'ipad',
      deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
      name: 'iPad',
      systemName: 'iPadOS',
      systemVersion: '18.5',
    }).deviceName).toBe("Alex's Tablet")
  })

  it('replaces an auto-generated model+OS name once the real device name is available', () => {
    // e.g. the user-assigned-device-name entitlement now yields "Alex's iPad".
    const identity = { deviceId: 'ipad_alex', deviceName: 'iPad (iPadOS 18.5)', publicKey: 'key' }
    expect(syncDeviceIdentityWithDeviceInfo(identity, {
      kind: 'ipad',
      name: "Alex's iPad",
      modelName: 'iPad',
      systemName: 'iPadOS',
      systemVersion: '18.5',
    }).deviceName).toBe("Alex's iPad (iPadOS 18.5)")
  })

  it('never overwrites a real device name (not re-flagged as generic)', () => {
    const identity = { deviceId: 'ipad_alex', deviceName: "Alex's iPad (iPadOS 18.5)", publicKey: 'key' }
    expect(syncDeviceIdentityWithDeviceInfo(identity, {
      kind: 'ipad', name: "Alex's iPad", systemName: 'iPadOS', systemVersion: '18.5',
    }).deviceName).toBe("Alex's iPad (iPadOS 18.5)")
  })
})

// APP-3: with no native device info the fallback name comes from the device-class
// capability model (src/app/deviceClass.ts), never from navigator.platform/userAgent —
// iPadOS Safari/WKWebView reports `MacIntel` and a Macintosh user agent.
describe('sync device name fallback without native device info', () => {
  const iPadOsUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'

  async function freshModules() {
    vi.resetModules()
    const deviceClass = await import('./deviceClass')
    const identity = await import('./syncDeviceIdentity')
    return { ...deviceClass, ...identity }
  }

  function reportMacPlatform() {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(iPadOsUserAgent)
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('names an iPad "iPad" even though iPadOS reports a Mac platform', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    reportMacPlatform()
    const { defaultSyncDeviceName, setDeviceClass } = await freshModules()
    setDeviceClass('ipad')

    expect(defaultSyncDeviceName()).toBe('iPad')
  })

  it('uses the device-class screen heuristic on an iPad before native answers', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    reportMacPlatform()
    vi.spyOn(window.screen, 'width', 'get').mockReturnValue(1024)
    vi.spyOn(window.screen, 'height', 'get').mockReturnValue(1366)
    const { defaultSyncDeviceName } = await freshModules()

    expect(defaultSyncDeviceName()).toBe('iPad')
  })

  it('names an iPhone "iPhone" and a Mac desktop "Mac"', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const phone = await freshModules()
    phone.setDeviceClass('iphone')
    expect(phone.defaultSyncDeviceName()).toBe('iPhone')

    vi.stubGlobal('__PLATFORM__', 'desktop')
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const desktop = await freshModules()
    expect(desktop.defaultSyncDeviceName()).toBe('Mac')
  })

  it('names Windows and Linux desktops from the navigator string', async () => {
    vi.stubGlobal('__PLATFORM__', 'desktop')
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32')
    const windows = await freshModules()
    expect(windows.defaultSyncDeviceName()).toBe('Windows')

    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    const linux = await freshModules()
    expect(linux.defaultSyncDeviceName()).toBe('Linux')
  })
})
