import { afterEach, describe, expect, it } from 'vitest'
import { chatLockReason, setChatDeviceIdentity } from '../services/chatVault'
import { setChatDeviceFromBoot } from './chatDeviceBoot'

const ownChat = (id: string) => chatLockReason({ startedOnDeviceId: id, startedOnDeviceName: 'x' })

describe('setChatDeviceFromBoot', () => {
  afterEach(() => setChatDeviceIdentity(null))

  it('uses the native device id of an iPad, the same id the sync identity gets', async () => {
    await setChatDeviceFromBoot({ deviceIdentity: async () => ({ deviceId: 'seed_id' }), getDeviceInfo: async () => ({ kind: 'ipad', deviceId: 'native-ipad-1', name: 'iPad' }) } as never)
    expect([ownChat('native-ipad-1'), ownChat('seed_id')]).toEqual([null, expect.stringContaining('x')])
  })

  it('sets no identity when the native device facts cannot be read: the seed id is a different id, so this device would lock its own chats', async () => {
    setChatDeviceIdentity(null)
    await setChatDeviceFromBoot({ deviceIdentity: async () => ({ deviceId: 'seed_id' }), getDeviceInfo: async () => { throw new Error('plugin unavailable') } } as never)
    expect([ownChat('seed_id'), ownChat('native-ipad-1')]).toEqual([expect.stringContaining('x'), expect.stringContaining('x')])
  })

  it('uses the id the saved sync identity holds, the one the sync panel keeps, not the boot seed', async () => {
    await setChatDeviceFromBoot({
      deviceIdentity: async () => ({ deviceId: 'seed_id' }),
      readAppSettings: async () => ({ bluetoothDeviceIdentity: { deviceId: 'saved_id', deviceName: 'Mac', publicKey: 'k' } }),
    } as never)
    expect([ownChat('saved_id'), ownChat('seed_id')]).toEqual([null, expect.stringContaining('x')])
  })
})
