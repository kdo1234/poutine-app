import { describe, expect, it } from 'vitest'
import { platformCapabilitiesFor } from './platformCapabilities'

describe('platformCapabilitiesFor', () => {
  it('reads the capability table for the device class it is given', () => {
    expect(platformCapabilitiesFor('mac').paperDrawing).toBe(true)
    expect(platformCapabilitiesFor('windows').paperDrawing).toBe(false)
    expect(platformCapabilitiesFor('windows').speechCapture).toBe(false)
    expect(platformCapabilitiesFor('iphone').quickCapture).toBe(true)
    expect(platformCapabilitiesFor('ipad').lanSync).toBe(true)
  })
})
