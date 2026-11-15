import { describe, expect, it } from 'vitest'
import { physicalIosDevices } from './mobile-deploy-devices.mjs'

const device = (overrides) => ({
  identifier: 'id',
  hardwareProperties: { platform: 'iOS', deviceType: 'iPhone', reality: 'physical' },
  connectionProperties: { pairingState: 'paired' },
  deviceProperties: { name: 'Phone' },
  ...overrides,
})

describe('physical iOS deploy targets', () => {
  it('keeps paired physical iPhones and iPads', () => {
    const phone = device({})
    const pad = device({
      identifier: 'pad',
      hardwareProperties: { platform: 'iOS', deviceType: 'iPad', reality: 'physical' },
      deviceProperties: { name: 'Pad' },
    })
    expect(physicalIosDevices([phone, pad])).toEqual([
      { id: 'id', name: 'Phone', type: 'iPhone' },
      { id: 'pad', name: 'Pad', type: 'iPad' },
    ])
  })

  it('skips simulators, watches, and unpaired devices', () => {
    const simulator = device({
      identifier: 'sim',
      hardwareProperties: { platform: 'iOS', deviceType: 'iPhone', reality: 'simulated' },
      deviceProperties: { name: 'iPhone 16' },
    })
    const watch = device({
      identifier: 'watch',
      hardwareProperties: { platform: 'watchOS', deviceType: 'Apple Watch', reality: 'physical' },
      deviceProperties: { name: 'Watch' },
    })
    const unpaired = device({
      identifier: 'loose',
      connectionProperties: { pairingState: 'unpaired' },
    })
    expect(physicalIosDevices([simulator, watch, unpaired])).toEqual([])
  })

  it('keeps a physical device whose listing omits reality', () => {
    const phone = device({ hardwareProperties: { platform: 'iOS', deviceType: 'iPhone' } })
    expect(physicalIosDevices([phone])).toEqual([{ id: 'id', name: 'Phone', type: 'iPhone' }])
  })
})
