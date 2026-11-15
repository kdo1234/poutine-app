import type { PowerEventSource } from './lanSyncWakeTriggers'

/** Electron `powerMonitor` slice the battery watcher needs. Tests pass a fake. */
export type BatteryPowerSource = PowerEventSource & { isOnBatteryPower(): boolean }

export type BatteryWatch = {
  onBattery(): boolean
  subscribe(listener: (onBattery: boolean) => void): () => void
  dispose(): void
}

/** One host reading. `whenUnreadable` is the answer when the host throws (MLX uses battery, the shorter idle). */
export function readOnBattery(monitor: { isOnBatteryPower(): boolean }, whenUnreadable = false): boolean {
  try {
    return monitor.isOnBatteryPower()
  } catch {
    // best-effort: the host's battery reading is the given fallback when it throws
    return whenUnreadable
  }
}

/**
 * The Electron battery listener (concern `power-owner`). `resume` re-reads the
 * source after a wake; the sync policy still handles the wake hold itself.
 */
export function watchBattery(monitor: BatteryPowerSource): BatteryWatch {
  const listeners = new Set<(onBattery: boolean) => void>()
  let onBattery = readOnBattery(monitor)
  let disposed = false

  function set(next: boolean) {
    if (disposed || next === onBattery) return
    onBattery = next
    for (const listener of listeners) listener(next)
  }

  const onAc = () => set(false)
  const onBatteryEvent = () => set(true)
  const onResume = () => set(readOnBattery(monitor))
  monitor.on('on-ac', onAc)
  monitor.on('on-battery', onBatteryEvent)
  monitor.on('resume', onResume)

  return {
    onBattery: () => onBattery,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dispose() {
      disposed = true
      listeners.clear()
      monitor.removeListener('on-ac', onAc)
      monitor.removeListener('on-battery', onBatteryEvent)
      monitor.removeListener('resume', onResume)
    },
  }
}
