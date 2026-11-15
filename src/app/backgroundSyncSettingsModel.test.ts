// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { powerStatusLine, pushResultLabel, sleepProxyLine } from './backgroundSyncSettingsModel'
import type { LanSyncPowerState } from '../platform/lanBackgroundSyncTypes'

const idle: LanSyncPowerState = { holding: false, reasons: [], onBattery: false, stayAwakeOnPower: false, pendingPeerIds: [] }
const now = Date.parse('2026-09-27T12:00:00Z')

describe('background sync settings model (L2)', () => {
  it('says why the Mac is (or is not) being kept awake', () => {
    const names = (id: string) => ({ iphone: 'Alex’s iPhone', ipad: 'iPad' })[id] ?? id
    expect(powerStatusLine(idle, names)).toBe('Everything is synced. This Mac sleeps normally.')
    expect(powerStatusLine({ ...idle, pendingPeerIds: ['iphone'] }, names))
      .toBe('Alex’s iPhone will catch up the next time it can reach this Mac.')
    expect(powerStatusLine({ ...idle, holding: true, reasons: ['unacked-commits'], pendingPeerIds: ['iphone', 'ipad'], unackedHoldUntil: now + 4 * 60_000 }, names, now))
      .toBe('Holding off sleep for up to 4 min so Alex’s iPhone and iPad can catch up.')
    expect(powerStatusLine({ ...idle, holding: true, reasons: ['sync-activity'] }, names)).toBe('Syncing now — sleep waits until it finishes.')
    expect(powerStatusLine({ ...idle, holding: true, reasons: ['sync-activity', 'stay-awake-on-power'], stayAwakeOnPower: true }, names))
      .toBe('Staying awake while on power (the display can still sleep).')
    expect(powerStatusLine({ ...idle, stayAwakeOnPower: true, onBattery: true }, names))
      .toBe('On battery — stay awake is paused. Everything is synced. This Mac sleeps normally.')
  })

  it('labels the last push to a device', () => {
    expect(pushResultLabel(undefined, now)).toBe('No push sent yet')
    expect(pushResultLabel({ status: 'sent', at: new Date(now - 2 * 60_000).toISOString() }, now)).toBe('Last push delivered to Apple 2 minutes ago')
    expect(pushResultLabel({ status: 'unregistered', at: new Date(now).toISOString(), reason: 'Unregistered' }, now))
      .toBe('Apple no longer accepts this device’s token — open Poutine on it to refresh it')
    expect(pushResultLabel({ status: 'failed', at: new Date(now).toISOString(), httpStatus: 403, reason: 'InvalidProviderToken' }, now))
      .toBe('Last push failed (InvalidProviderToken)')
    expect(pushResultLabel({ status: 'not-configured', at: new Date(now).toISOString() }, now)).toBe('Import your push key first')
  })

  it('explains the sleep-proxy check', () => {
    expect(sleepProxyLine(undefined)).toBe('Not checked yet.')
    expect(sleepProxyLine({ wakeForNetworkAccess: true, proxies: ['Living Room'], wakeable: true, checkedAt: '' }))
      .toBe('Wakeable via sleep proxy: Living Room keeps this Mac reachable while it sleeps.')
    expect(sleepProxyLine({ wakeForNetworkAccess: false, proxies: ['Living Room'], wakeable: false, checkedAt: '' }))
      .toBe('Turn on “Wake for network access” so Living Room can wake this Mac.')
    expect(sleepProxyLine({ wakeForNetworkAccess: true, proxies: [], wakeable: false, checkedAt: '' }))
      .toBe('No sleep proxy found on this network (an Apple TV, HomePod, or a Raspberry Pi running one).')
  })
})
