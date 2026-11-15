import { describe, expect, it } from 'vitest'
import { pairedDeviceAnswer } from './pairedDeviceAnswer'

const device = (deviceId: string, isRevoked = false) => ({ deviceId, deviceName: deviceId, publicKey: 'pk', keyAgreementPublicKey: 'ka', keyId: `k-${deviceId}`, isRevoked })

describe('pairedDeviceAnswer', () => {
  it('a list answers known', async () => {
    expect(await pairedDeviceAnswer(async () => [device('phone'), device('ipad')])).toEqual({ known: true, deviceIds: new Set(['phone', 'ipad']) })
  })

  it("revoked isn't paired", async () => {
    expect(await pairedDeviceAnswer(async () => [device('phone'), device('old', true)])).toEqual({ known: true, deviceIds: new Set(['phone']) })
  })

  it('a rejection is unknown', async () => {
    expect(await pairedDeviceAnswer(async () => { throw new Error('helper not configured') })).toEqual({ known: false })
  })

  it('a timeout is unknown', async () => {
    expect(await pairedDeviceAnswer(() => new Promise(() => undefined), 20)).toEqual({ known: false })
  })

  it('an empty list that succeeded is known and empty', async () => {
    expect(await pairedDeviceAnswer(async () => [])).toEqual({ known: true, deviceIds: new Set() })
  })
})
