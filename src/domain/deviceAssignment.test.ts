import { describe, expect, it } from 'vitest'

import { formatLocalDate } from './dateDisplay'
import { deviceAssignmentChoice, deviceAssignmentDefaultMacId, deviceAssignmentName, deviceAssignmentRunsHere, thisDeviceLabel, unknownAssignedDeviceLabel, type DeviceAssignmentDirectory } from './deviceAssignment'
import { at } from '../test/at';

const now = new Date('2026-10-25T15:00:00')
const directory: DeviceAssignmentDirectory = {
  local: { id: 'device_mac', name: 'Studio Mac', platform: 'mac' },
  paired: [{ id: 'device_laptop', name: 'Laptop', platform: 'mac' }],
}

describe('deviceAssignmentRunsHere (RD-15: routines and tracker mirrors)', () => {
  it('runs only on the assigned device; an earlier id and an unassigned item run nowhere', () => {
    expect(deviceAssignmentRunsHere('device_mac', 'device_mac')).toBe(true)
    expect(deviceAssignmentRunsHere('device_mac', 'device_phone')).toBe(false)
    expect(deviceAssignmentRunsHere('device_legacy', 'device_mac')).toBe(false)
    for (const unassigned of ['', '   ', undefined]) expect(deviceAssignmentRunsHere(unassigned, 'device_mac')).toBe(false)
  })
})

describe('deviceAssignmentName', () => {
  it('names this device, a paired one, an unknown one, or none', () => {
    expect(deviceAssignmentName(directory, 'device_legacy')).toBe('an unknown device')
    expect(deviceAssignmentName(directory, 'device_laptop')).toBe('Laptop')
    expect(deviceAssignmentName(directory, 'device_gone')).toBe('an unknown device')
    expect(deviceAssignmentName(directory, '')).toBe('no device')
  })
})

describe('deviceAssignmentChoice — the "Runs on" picker', () => {
  const ids = (choice: ReturnType<typeof deviceAssignmentChoice>) => choice.options.map((option) => option.id)

  it('RD-6: an unassigned item shows an empty value (required), never "This device"', () => {
    expect(deviceAssignmentChoice(undefined, directory)).toEqual({ value: '', options: [{ id: 'device_mac', name: 'Studio Mac (this device)' }, { id: 'device_laptop', name: 'Laptop' }] })
  })

  it('shows an earlier id as an unknown device, not as this device', () => {
    const choice = deviceAssignmentChoice('device_legacy', directory)
    expect(choice.value).toBe('device_legacy')
    expect(choice.warning).toContain('does not know')
  })

  it('RD-5: an unknown or retired owner is a warned option in a picker that can move it', () => {
    const choice = deviceAssignmentChoice('device_gone', directory)
    expect(choice.value).toBe('device_gone')
    expect(choice.options[0]).toEqual({ id: 'device_gone', name: unknownAssignedDeviceLabel })
    expect(ids(choice)).toEqual(['device_gone', 'device_mac', 'device_laptop'])
    expect(choice.warning).toContain('does not know')
  })

  const fleet: DeviceAssignmentDirectory = {
    local: { id: 'device_mac', name: 'Studio Mac', platform: 'mac' },
    paired: [
      { id: 'device_mini', name: 'Mac mini', platform: 'mac', lastSeenAt: '2026-10-25T09:30:00' },
      { id: 'device_phone', name: 'iPhone', platform: 'ios', lastSeenAt: '2026-10-25T14:00:00' },
      { id: 'device_new', name: 'New Mac' },
    ],
    retired: [{ id: 'device_old', name: 'Old MacBook', platform: 'mac', lastSeenAt: '2026-10-24T08:00:00' }],
  }

  it('RD-5: lists this Mac and the paired Macs only, each paired Mac with when it was last seen', () => {
    const choice = deviceAssignmentChoice('device_mini', fleet, now)
    expect(choice.value).toBe('device_mini')
    expect(ids(choice)).toEqual(['device_mac', 'device_mini'])
    expect(at(choice.options, 1).name).toMatch(/^Mac mini \(last seen .+\)$/)
    expect(at(choice.options, 1).name).toContain(formatLocalDate('2026-10-25T09:30:00', 'dateTime', now))
    expect(choice.warning).toBeUndefined()
  })

  it('RD-5: on an iPhone this device is not offered; the paired Macs are', () => {
    expect(ids(deviceAssignmentChoice('', { ...fleet, local: { id: 'device_phone', name: 'iPhone', platform: 'ios' }, paired: fleet.paired.slice(0, 1) }, now))).toEqual(['device_mini'])
  })

  it.each([
    ['device_old', /^⚠ Old MacBook \(last seen .+\)$/, 'was unpaired'],
    ['device_phone', /^⚠ iPhone \(last seen .+\)$/, 'is not one'],
    ['device_new', /^⚠ New Mac$/, 'has not synced'],
  ])('RD-5: owner %s that can\'t run it shows "⚠ <name> (last seen …)" with a picker', (owner, label, warning) => {
    const choice = deviceAssignmentChoice(owner, fleet, now)
    expect(choice.value).toBe(owner)
    expect(at(choice.options, 0).name).toMatch(label)
    expect(ids(choice).slice(1)).toEqual(['device_mac', 'device_mini'])
    expect(choice.warning).toContain(warning)
  })
})

describe('deviceAssignmentDefaultMacId (ledger 926: an iPhone routine defaults to a Mac)', () => {
  const phone = { id: 'device_phone', name: 'iPhone', platform: 'ios' as const }
  it('is this device when it is a Mac', () => {
    expect(deviceAssignmentDefaultMacId(directory)).toBe('device_mac')
  })
  it('on an iPhone is the paired Mac seen most recently, never the iPhone or a Mac that has not synced', () => {
    expect(deviceAssignmentDefaultMacId({ local: phone, paired: [
      { id: 'device_old', name: 'Old', platform: 'mac', lastSeenAt: '2026-10-01T10:00:00Z' },
      { id: 'device_new', name: 'New', platform: 'mac', lastSeenAt: '2026-10-20T10:00:00Z' },
      { id: 'device_unsynced', name: 'Unsynced' },
    ] })).toBe('device_new')
  })
  it('is undefined when no Mac is known', () => {
    expect(deviceAssignmentDefaultMacId({ local: phone, paired: [] })).toBeUndefined()
  })
})

describe('thisDeviceLabel', () => {
  it('does not say "this device" twice for an unnamed device', () => {
    expect(thisDeviceLabel('Studio Mac')).toBe('Studio Mac (this device)')
    expect(thisDeviceLabel('This device')).toBe('This device')
  })
})
