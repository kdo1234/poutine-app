// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { loadRoutineDeviceDirectory } from './routineDevices'
import { routineRunsOnChoice } from './routinePanelModel'

const native = (deviceId: string, deviceName: string, extra: Partial<{ isRevoked: boolean; keyId: string; platform: 'mac' | 'ios'; lastSeenAt: string }> = {}) => ({
  deviceId, deviceName, publicKey: 'pk', keyAgreementPublicKey: 'ka', keyId: extra.keyId ?? `k-${deviceId}`, isRevoked: extra.isRevoked ?? false,
  ...(extra.platform ? { platform: extra.platform } : {}), ...(extra.lastSeenAt ? { lastSeenAt: extra.lastSeenAt } : {}),
})

describe('loadRoutineDeviceDirectory — this device + paired devices (the Sync panel\'s list)', () => {
  it('uses the sync identity as this device', async () => {
    const directory = await loadRoutineDeviceDirectory({
      readAppSettings: async () => ({ bluetoothDeviceIdentity: { deviceId: 'sync-mac', deviceName: 'Studio Mac', publicKey: 'pk' } }),
      listPairedDevices: async () => [
        native('sync-phone', 'iPhone', { platform: 'ios', lastSeenAt: '2026-10-25T14:00:00Z' }),
        native('sync-old', 'Old iPad', { isRevoked: true, platform: 'ios', lastSeenAt: '2026-01-01T00:00:00Z' }),
        native('sync-mac', 'Studio Mac', { keyId: 'self' }),
      ],
      deviceIdentity: async () => ({ deviceId: 'sync-mac' }),
      localPlatform: 'mac',
    })
    expect(directory).toEqual({
      local: { id: 'sync-mac', name: 'Studio Mac', platform: 'mac' },
      paired: [{ id: 'sync-phone', name: 'iPhone', platform: 'ios', lastSeenAt: '2026-10-25T14:00:00Z' }],
      retired: [{ id: 'sync-old', name: 'Old iPad', platform: 'ios', lastSeenAt: '2026-01-01T00:00:00Z' }],
    })
  })

  it('without a paired-device API, this device is its sync id alone', async () => {
    const directory = await loadRoutineDeviceDirectory({
      readAppSettings: async () => ({}),
      listPairedDevices: undefined,
      deviceIdentity: async () => ({ deviceId: 'sync-local' }),
    })
    expect(directory).toEqual({ local: { id: 'sync-local', name: 'This device' }, paired: [], retired: [] })
  })

  it('with no readable identity this device has an empty id, never a made-up one', async () => {
    const directory = await loadRoutineDeviceDirectory({ readAppSettings: async () => ({}), deviceIdentity: async () => { throw new Error('no identity') } })
    expect(directory.local.id).toBe('')
  })

  it('a failing paired-device list still yields this device, and says the list is unknown', async () => {
    const directory = await loadRoutineDeviceDirectory({
      readAppSettings: async () => { throw new Error('no settings') },
      listPairedDevices: async () => { throw new Error('helper down') },
      deviceIdentity: async () => ({ deviceId: 'sync-local' }),
    })
    expect(directory.local.id).toBe('sync-local')
    expect(directory.paired).toEqual([])
    expect(directory.pairedUnknown).toBe(true)
  })
})

describe('loadRoutineDeviceDirectory — never waits on a stalled paired-device list', () => {
  it('a slow helper says it can\'t read the devices', async () => {
    const directory = await loadRoutineDeviceDirectory({
      readAppSettings: async () => ({ bluetoothDeviceIdentity: { deviceId: 'sync-mac', deviceName: 'Studio Mac' } }),
      listPairedDevices: () => new Promise(() => undefined),
      deviceIdentity: async () => ({ deviceId: 'sync-mac' }),
      pairedListTimeoutMs: 20,
    })
    expect(directory).toEqual({ local: { id: 'sync-mac', name: 'Studio Mac' }, paired: [], retired: [], pairedUnknown: true })
    expect(routineRunsOnChoice('sync-phone', directory)).toMatchObject({ editable: true, warning: "Can't read your paired devices right now." })
  })
})
