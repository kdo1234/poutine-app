import { describe, expect, it } from 'vitest'
import { decideRoutineLease, parseRoutineLease, routineLeaseRenewWithinMs, routineLeaseTtlMs, serializeRoutineLease } from './routineLease'

const start = Date.parse('2026-07-06T05:00:00.000Z')
const mac = { deviceId: 'device_mac', holderId: 'mac-process' }
const phone = { deviceId: 'device_phone', holderId: 'phone-session' }

describe('decideRoutineLease', () => {
  it('grants and writes a lease when none exists', () => {
    const decision = decideRoutineLease(null, mac, start)
    expect(decision).toMatchObject({ granted: true, write: { deviceId: 'device_mac', holderId: 'mac-process' } })
    expect(Date.parse(decision.granted ? decision.write?.expiresAt ?? '' : '')).toBe(start + routineLeaseTtlMs)
  })

  it('denies another device until expiry, then lets it take over', () => {
    const lease = decideRoutineLease(null, mac, start)
    const held = lease.granted ? lease.write : null
    expect(decideRoutineLease(held, phone, start + routineLeaseTtlMs - 1)).toMatchObject({ granted: false, heldBy: { deviceId: 'device_mac' } })
    expect(decideRoutineLease(held, phone, start + routineLeaseTtlMs)).toMatchObject({ granted: true, write: { deviceId: 'device_phone' } })
  })

  it('a different process on the same device is a different holder', () => {
    const lease = decideRoutineLease(null, mac, start)
    const held = lease.granted ? lease.write : null
    expect(decideRoutineLease(held, { ...mac, holderId: 'other-process' }, start + 1).granted).toBe(false)
  })

  it('the holder renews only inside the renew window', () => {
    const lease = decideRoutineLease(null, mac, start)
    const held = lease.granted ? lease.write : null
    expect(decideRoutineLease(held, mac, start + 30_000)).toEqual({ granted: true, write: null })
    const renewAt = start + routineLeaseTtlMs - routineLeaseRenewWithinMs
    const renewed = decideRoutineLease(held, mac, renewAt)
    expect(renewed.granted && renewed.write && Date.parse(renewed.write.expiresAt)).toBe(renewAt + routineLeaseTtlMs)
  })

  it('treats an unreadable lease or one expiring implausibly far ahead as free', () => {
    expect(parseRoutineLease('not json')).toBeNull()
    const bogus = { format: 'poutine.routine-lease.v1' as const, deviceId: 'device_skewed', holderId: 'x', acquiredAt: new Date(start).toISOString(), expiresAt: new Date(start + 365 * 86_400_000).toISOString() }
    expect(parseRoutineLease(serializeRoutineLease(bogus))).toEqual(bogus)
    expect(decideRoutineLease(bogus, mac, start).granted).toBe(true)
  })
})

