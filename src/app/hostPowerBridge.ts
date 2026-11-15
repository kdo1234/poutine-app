import { noteHostPower } from '../domain/powerState'
import type { LanBackgroundSyncStatus } from '../platform/lanBackgroundSyncTypes'
import { platformApi } from '../platform/platformApi'

function sourceFromStatus(status: LanBackgroundSyncStatus) {
  if (typeof status.power?.onBattery !== 'boolean') return null
  return status.power.onBattery ? 'battery' as const : 'ac' as const
}

let users = 0
let stopBridge: (() => void) | null = null

function startHostPowerBridge(): () => void {
  const api = platformApi()
  if (!api) return () => {}
  const apply = (status: LanBackgroundSyncStatus) => {
    const next = sourceFromStatus(status)
    if (next) noteHostPower(next)
  }
  const pending = api.lanBackgroundSyncStatus?.()
  if (pending !== undefined) void (async () => {
    try {
      return apply(await pending)
    } catch {
      // best-effort: a power-status read keeps the last source
    }
  })()
  return api.onLanBackgroundSyncStatus?.(apply) ?? (() => {})
}

/** Keep the domain power source fed from the Mac power watcher (one subscription). */
export function retainHostPowerBridge(): () => void {
  users += 1
  if (users === 1) stopBridge = startHostPowerBridge()
  return () => {
    users -= 1
    if (users > 0) return
    users = 0
    stopBridge?.()
    stopBridge = null
  }
}
