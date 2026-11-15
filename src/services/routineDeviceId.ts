/* This device's local routine id, split from routineRunLease.ts so the routine
 * "Runs on" default can read it without loading the lease logic at startup. */

import { deviceStorage, deviceStorageKeys } from './deviceStore'

export function randomHolderId(prefix: string): string {
  return `${prefix}_${globalThis.crypto.randomUUID()}`
}

/**
 * This device's stable id: a random id minted once and kept in
 * browser storage, so it survives relaunches but never leaves this device
 * (renderer-local, not vault-synced — Electron and Capacitor renderers both
 * have browser storage). Used both for lease claimant identity here and, via
 * the routine runtime (`src/app/routineRuntime.ts`), to gate which routines this device may run
 * (src/domain/routineRunnerDevice.ts).
 */
export function localRoutineDeviceId(): string {
  const storage = deviceStorage()
  if (!storage) return randomHolderId('device')
  try {
    const existing = storage.getItem(deviceStorageKeys.routineDeviceId.name)
    if (existing) return existing
    const id = randomHolderId('device')
    storage.setItem(deviceStorageKeys.routineDeviceId.name, id)
    return id
  } catch {
    return randomHolderId('device')
  }
}
