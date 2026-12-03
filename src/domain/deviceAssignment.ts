import { formatLocalDate } from './dateDisplay'
import { nowDate } from './dateKeys'

/**
 * ONE owner of "which device runs this" (RD-15): the gate, the label and the picker model that
 * routines (`schedule.runsOnDeviceId`) and tracker mirrors (`MirrorLink.runsOnDeviceId`) both
 * use. The assignment is explicit: an unassigned item runs nowhere (two devices would
 * otherwise both run it) and its picker is empty and required (RD-6); nothing claims an item by
 * running it. An owner this device can't list (an unknown or retired device) is shown with a
 * warning in a picker that can move it (RD-5), never as a dead read-only label.
 *
 * Both run on a Mac only (the provider keys, tracker tokens and the always-on runner live
 * there), so the picker lists this device when it is a Mac and the paired Macs, each with
 * when it was last seen. A peer's platform and last-seen time come from its signed heads,
 * kept in the sync trust store (swift/PoutineSyncCore DevicePlatform.swift).
 */
export type DevicePlatform = 'mac' | 'ios'

/** A device the directory knows: its platform, IANA time zone and last-seen time (ISO) once it has synced. */
export type AssignableDevice = { id: string; name: string; platform?: DevicePlatform; timeZone?: string; lastSeenAt?: string }

/** The only writer of `runsOnDeviceId`. An empty id clears it (`undefined`). */
export function deviceAssignmentField(deviceId: string): { runsOnDeviceId: string }
export function deviceAssignmentField(deviceId: string | undefined): { runsOnDeviceId: string | undefined }
export function deviceAssignmentField(deviceId: string | undefined): { runsOnDeviceId: string | undefined } {
  const id = deviceId?.trim()
  return { runsOnDeviceId: id ? id : undefined }
}

/** This device, its paired devices, and the retired (unpaired) ones. An earlier id is not this device. */
export type DeviceAssignmentDirectory = {
  local: AssignableDevice
  paired: readonly AssignableDevice[]
  /** Revoked devices, kept only to name an owner that was unpaired. */
  retired?: readonly AssignableDevice[]
}

/** Whether the item assigned to `runsOnDeviceId` runs on this device. */
export function deviceAssignmentRunsHere(runsOnDeviceId: string | undefined, deviceId: string): boolean {
  const owner = runsOnDeviceId?.trim() ?? ''
  return Boolean(owner) && owner === deviceId
}

/** The local device's name with "(this device)", unless the name already says it (an unnamed device is "This device"). */
export function thisDeviceLabel(name: string): string {
  return /^this device$/iu.test(name.trim()) ? name.trim() : `${name} (this device)`
}

/** The name of the device an item is assigned to, as a sentence part. */
export function deviceAssignmentName(directory: DeviceAssignmentDirectory, runsOnDeviceId: string | undefined): string {
  const owner = runsOnDeviceId?.trim() ?? ''
  if (!owner) return 'no device'
  if (owner === directory.local.id) return thisDeviceLabel(directory.local.name)
  return directory.paired.find((device) => device.id === owner)?.name ?? 'an unknown device'
}

export const unknownAssignedDeviceLabel = '⚠ Unknown device'

/** One "Runs on" option: a device id and its label. */
export type DeviceAssignmentOption = { id: string; name: string }

/** The "Runs on" picker: its value ('' when unassigned), its options, and a warning for an owner that can't run it. */
export type DeviceAssignmentChoice = {
  value: string
  options: DeviceAssignmentOption[]
  /** Set when the assigned device is not this Mac or a paired Mac. */
  warning?: string
}

function lastSeenSuffix(device: AssignableDevice, now: Date): string {
  return device.lastSeenAt ? ` (last seen ${formatLocalDate(device.lastSeenAt, 'dateTime', now)})` : ''
}

function ownerWarning(owner: AssignableDevice | undefined, retired: boolean): string {
  if (!owner) return 'It is assigned to a device this one does not know (not paired here, or retired). Choose the Mac that runs it.'
  if (retired) return `It is assigned to ${owner.name}, which was unpaired. Choose the Mac that runs it.`
  if (!owner.platform) return `${owner.name} has not synced since it was paired, so this device can't tell whether it is a Mac. Sync it, or choose the Mac that runs it.`
  return `It runs on a Mac only, and ${owner.name} is not one. Choose the Mac that runs it.`
}

/**
 * The Mac a new assignment defaults to: this device when it is a Mac, else the paired Mac seen most recently
 * (a Mac that has not synced yet sorts last). Undefined when no Mac is known (an iPhone with no Mac paired).
 */
export function deviceAssignmentDefaultMacId(directory: DeviceAssignmentDirectory): string | undefined {
  if (directory.local.platform === 'mac') return directory.local.id
  const macs = directory.paired.filter((device) => device.platform === 'mac')
  const seen = (device: AssignableDevice) => Date.parse(device.lastSeenAt ?? '') || 0
  return macs.reduce<AssignableDevice | undefined>((best, device) => (!best || seen(device) > seen(best) ? device : best), undefined)?.id
}

export function deviceAssignmentChoice(runsOnDeviceId: string | undefined, directory: DeviceAssignmentDirectory, now: Date = nowDate()): DeviceAssignmentChoice {
  const owner = runsOnDeviceId?.trim() ?? ''
  const options: DeviceAssignmentOption[] = [
    ...(directory.local.platform === 'mac' ? [{ id: directory.local.id, name: deviceAssignmentName(directory, directory.local.id) }] : []),
    ...directory.paired.filter((device) => device.platform === 'mac').map((device) => ({ id: device.id, name: `${device.name}${lastSeenSuffix(device, now)}` })),
  ]
  if (!owner) return { value: '', options }
  if (options.some((option) => option.id === owner)) return { value: owner, options }
  const retired = directory.retired?.find((device) => device.id === owner)
  const known = [directory.local, ...directory.paired].find((device) => device.id === owner) ?? retired
  return {
    value: owner,
    options: [{ id: owner, name: known ? `⚠ ${known.name}${lastSeenSuffix(known, now)}` : unknownAssignedDeviceLabel }, ...options],
    warning: ownerWarning(known, Boolean(retired)),
  }
}
