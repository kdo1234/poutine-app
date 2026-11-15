// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const invitation = {
  pairingSessionId: 'session-1',
  uri: 'poutine-pair:v2?c=8BEEV8M2VYHJJ02TWJGM89DHSHHBAK&sid=session-1&n=n&d=iphone&dn=iPhone&fp=fp',
  code: '8BEEV 8M2VY HJJ02 TWJGM 89DHS HHBAK',
  qrModules: ['101', '010', '101'],
}

const lanSync = vi.hoisted(() => ({
  advertisePairing: vi.fn(async () => ({ ok: true, invitation: undefined as unknown })),
  pair: vi.fn(async () => ({ accepted: true, deviceId: 'mac', message: 'Paired with Mac' })),
  scanPairingCode: vi.fn(async () => ({ cancelled: false, payload: 'poutine-pair:v2?c=X' } as { cancelled: boolean; payload?: string })),
}))

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn((name: string) => (name === 'PoutineLanSync' ? lanSync : {})),
}))

// The real @capacitor/core installs a `Capacitor` bridge global; this fake iOS host
// registers every plugin (isNativePluginAvailable, APP-3, reads that bridge).
vi.stubGlobal('Capacitor', { isPluginAvailable: () => true })

import { CapacitorPlatformApi } from './capacitorPlatformApi'

describe('iOS LAN QR pairing bridge', () => {
  afterEach(() => { vi.clearAllMocks() })

  it('advertise sends only the public session ids and returns the native QR invitation', async () => {
    lanSync.advertisePairing.mockResolvedValueOnce({ ok: true, invitation })
    const result = await new CapacitorPlatformApi().lanSyncCommand({ id: 'a', command: 'advertise', pairingSessionId: 'session-1', nonce: 'n', localDeviceId: 'iphone' })
    expect(lanSync.advertisePairing).toHaveBeenCalledWith({ pairingSessionId: 'session-1', nonce: 'n' })
    expect(result).toEqual({ ok: true, commandId: 'a', pairingInvitation: invitation })
  })

  it('advertise fails when native returns no usable invitation', async () => {
    lanSync.advertisePairing.mockResolvedValueOnce({ ok: true, invitation: { pairingSessionId: 'session-1', uri: 'https://example.com', code: 'x', qrModules: [] } })
    await expect(new CapacitorPlatformApi().lanSyncCommand({ id: 'a', command: 'advertise', pairingSessionId: 'session-1', nonce: 'n' })).rejects.toThrow('The pairing code could not be created.')
  })

  it('pair passes a scanned payload or typed code; native looks the device up itself', async () => {
    const api = new CapacitorPlatformApi()
    await api.lanSyncCommand({ id: 'p1', command: 'pair', pairingCode: invitation.uri })
    expect(lanSync.pair).toHaveBeenLastCalledWith({ pairingCode: invitation.uri })
    await api.lanSyncCommand({ id: 'p2', command: 'pair', deviceId: 'mac', deviceName: 'Mac', pairingCode: invitation.code })
    expect(lanSync.pair).toHaveBeenLastCalledWith({ deviceId: 'mac', deviceName: 'Mac', pairingCode: invitation.code })
    await expect(api.lanSyncCommand({ id: 'p3', command: 'pair', deviceId: 'mac' })).rejects.toThrow("Scan the other device's pairing QR code or type its pairing code.")
  })

  it('scans a pairing QR code with the camera, or reports a cancel', async () => {
    const api = new CapacitorPlatformApi()
    await expect(api.scanPairingCode()).resolves.toEqual({ cancelled: false, payload: 'poutine-pair:v2?c=X' })
    lanSync.scanPairingCode.mockResolvedValueOnce({ cancelled: true })
    await expect(api.scanPairingCode()).resolves.toEqual({ cancelled: true })
  })
})
