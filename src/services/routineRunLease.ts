import { deviceStorage } from './deviceStore'
import { localRoutineDeviceId, randomHolderId } from './routineDeviceId'
import {
  decideRoutineLease,
  expiredRoutineLease,
  isRoutineLeaseHolder,
  parseRoutineLease,
  serializeRoutineLease,
  type RunLeasePurpose,
  type RoutineLeaseClaimant,
} from '../domain/routineLease'
import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'

/**
 * The renderer's handle on the routine run lease for one vault — at most one
 * runner among this device's windows (src/domain/routineLease.ts). Which
 * device runs a routine is its "Runs on" field, not this lease.
 *
 * Desktop: the Electron main process owns the lease (electron/routineLeaseOwner.ts),
 * arbitrating between its windows with a lease file in app data.
 * Mobile (no main process): the lease is kept in this device's browser storage
 * (shared by every window/scene of the app, never synced). Nothing is written
 * to the vault, and a lease file an older build left there is not read or deleted.
 * Without device-local storage nothing may run (fail closed: no duplicate runs).
 */

export type RoutineRunLease = {
  acquire: () => Promise<boolean>
  release: () => Promise<void>
}

export type RoutineRunLeaseOptions = {
  api?: PlatformApi | null
  /** The vault's durable id: the lease is keyed by it (one runner per vault, whatever
   *  folder path it is reached through), falling back to the root before stamping. */
  vaultId?: string
  deviceId?: string
  holderId?: string
  now?: () => number
  /** Device-local store for the mobile lease (default: the device store). */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
  /** Which lease (default the routine's; the tracker mirror has its own). */
  purpose?: RunLeasePurpose
}

function leaseStorageKey(root: string, vaultId: string | undefined, purpose: RunLeasePurpose): string {
  const prefix = purpose === 'routine' ? 'poutine.routine.lease' : `poutine.${purpose}.lease`
  return vaultId ? `${prefix}:vault:${vaultId}` : `${prefix}:${root}`
}

export function createRoutineRunLease(root: string, options: RoutineRunLeaseOptions = {}): RoutineRunLease {
  const api = options.api === undefined ? platformApi() : options.api
  const purpose = options.purpose ?? 'routine'
  if (api?.acquireRoutineLease) {
    const acquireRoutineLease = api.acquireRoutineLease.bind(api)
    const releaseRoutineLease = api.releaseRoutineLease?.bind(api)
    const vaultId = options.vaultId
    const ask = (call: (root: string, vaultId?: string, purpose?: RunLeasePurpose) => Promise<unknown>) => (
      purpose !== 'routine' ? call(root, vaultId, purpose) : vaultId ? call(root, vaultId) : call(root)
    )
    let held = false
    return {
      acquire: async () => {
        held = (await (ask(acquireRoutineLease) as Promise<{ granted: boolean }>).catch(() => ({ granted: false }))).granted
        return held
      },
      release: async () => {
        if (!held) return
        held = false
        // best-effort: releasing the lease is cleanup once the run has finished
        if (releaseRoutineLease) await ask(releaseRoutineLease).catch(() => undefined)
      },
    }
  }
  const storage = options.storage === undefined ? deviceStorage() : options.storage
  if (!storage) return { acquire: () => Promise.resolve(false), release: () => Promise.resolve() }
  const claimant: RoutineLeaseClaimant = {
    deviceId: options.deviceId ?? localRoutineDeviceId(),
    holderId: options.holderId ?? randomHolderId('session'),
  }
  const now = options.now ?? Date.now
  const key = leaseStorageKey(root, options.vaultId, purpose)

  // Browser storage is synchronous: read-decide-write cannot interleave with
  // another window's claim inside this JS context; the read-back catches a
  // concurrent writer in another web view of the same app.
  function claim(): boolean {
    try {
      const decision = decideRoutineLease(parseRoutineLease(storage?.getItem(key)), claimant, now())
      if (!decision.granted) return false
      if (!decision.write) return true
      storage?.setItem(key, serializeRoutineLease(decision.write))
      return isRoutineLeaseHolder(parseRoutineLease(storage?.getItem(key)), claimant)
    } catch {
      // best-effort: storage that cannot be written reads as not held
      return false
    }
  }

  let held = false
  return {
    acquire() {
      held = claim()
      return Promise.resolve(held)
    },
    // Browser storage is synchronous, so the release completes before the promise resolves.
    release() {
      if (!held) return Promise.resolve()
      held = false
      try {
        const current = parseRoutineLease(storage.getItem(key))
        if (current && isRoutineLeaseHolder(current, claimant)) {
          storage.setItem(key, serializeRoutineLease(expiredRoutineLease(current, now())))
        }
      } catch {
        // best-effort: storage that cannot be written lets the lease run out
      }
      return Promise.resolve()
    },
  }
}
