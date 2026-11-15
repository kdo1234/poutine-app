import { useEffect, useState } from 'react'
import { cachedRoutineDeviceDirectory, primeRoutineDeviceDirectory, type RoutineDeviceDirectory } from './routineDevices'

/** This device + paired devices for a routine panel's "Runs on" picker
 *  (refreshed when the panel mounts, so a newly paired device shows up). */
export function useRoutineDeviceDirectory(): RoutineDeviceDirectory | null {
  const [directory, setDirectory] = useState<RoutineDeviceDirectory | null>(cachedRoutineDeviceDirectory)
  useEffect(() => {
    let disposed = false
    void (async () => {
      const pending = primeRoutineDeviceDirectory()
      let next: Awaited<typeof pending>
      try {
        next = await pending
      } catch {
        // best-effort: a failed device-directory refresh keeps the last one
        return
      }
      if (!disposed) setDirectory(next)
    })()
    return () => { disposed = true }
  }, [])
  return directory
}
