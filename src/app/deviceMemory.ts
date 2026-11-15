import type { DeviceMemory, OnDevicePlatform } from '../domain/onDeviceModels'
import { mobileMlxAvailableMemoryBytes } from '../services/ai'
import { hostSystemMemoryBytes } from '../platform/hostBridge'

/**
 * Memory figures for model fit checks: installed RAM on the Mac (host bridge),
 * the process's allocatable memory on iOS (`os_proc_available_memory` via
 * PoutineDiagnostics). Unknown values stay null — never guessed.
 */
export async function readDeviceMemory(platform: OnDevicePlatform): Promise<DeviceMemory> {
  if (platform === 'mac') return { platform, totalBytes: hostSystemMemoryBytes() }
  try {
    const { PoutineDiagnostics } = await import('../platform/capacitorPlatformApi')
    const snapshot = await PoutineDiagnostics.snapshotMemory({ reason: 'on_device_models' })
    return { platform, availableBytes: mobileMlxAvailableMemoryBytes(snapshot) }
  } catch {
    return { platform, availableBytes: null }
  }
}
