import { deviceAssignmentDefaultMacId, type AssignableDevice, type DeviceAssignmentDirectory } from '../domain/deviceAssignment'

/**
 * Which devices a routine can run on: this device plus the paired devices
 * (the same trust-store list the Sync panel reads, `pairedDeviceStore`).
 *
 * A routine's `runsOnDeviceId` is a sync device id, so this device's id is
 * its sync identity (`deviceIdentity()`: main mints it at boot on a Mac, the native
 * id on iOS) — the id its paired devices know it by. There is no other id: when
 * the identity can't be read the local id is empty and no routine runs here.
 * A paired list that can't be read is `pairedUnknown`, never "nobody is paired".
 *
 * Each device carries its platform and when it was last seen (from the trust store, RD-5),
 * so the "Runs on" picker lists the Macs; revoked devices are kept as `retired` only to
 * name an owner that was unpaired.
 *
 * Defined in this module so the cache does not import the directory loader (that import is a cycle).
 */
export type RoutineDeviceDirectory = DeviceAssignmentDirectory & {
  local: AssignableDevice
  paired: AssignableDevice[]
  retired?: AssignableDevice[]
  /** The paired list couldn't be read (failed or too slow): `paired` and `retired` are empty because they are unknown. */
  pairedUnknown?: boolean
}

/**
 * The cached routine device directory (primed by routineDevices.ts before the
 * routine starts) and this device's sync id. Split out so creating a routine
 * can default "Runs on" to this device without loading the directory loader and the
 * paired-device plumbing at startup (tests/perf/bundleBudget.perf.test.ts).
 */
let cachedDirectory: RoutineDeviceDirectory | null = null

export function setCachedRoutineDeviceDirectory(directory: RoutineDeviceDirectory) {
  cachedDirectory = directory
}

export function cachedRoutineDeviceDirectory(): RoutineDeviceDirectory | null {
  return cachedDirectory
}

/** This device's sync id once the directory has loaded; empty before, and no routine is assigned to an empty id. */
export function routineLocalDeviceId(): string {
  return cachedDirectory?.local.id ?? ''
}

/**
 * The device a new routine runs on by default: this device when it is a Mac, else the default Mac (an iPhone
 * hands its routines to a Mac). Empty when the directory has loaded and knows no Mac, so the panel asks.
 */
export function routineDefaultRunsOnDeviceId(): string {
  if (!cachedDirectory) return ''
  return deviceAssignmentDefaultMacId(cachedDirectory) ?? ''
}
