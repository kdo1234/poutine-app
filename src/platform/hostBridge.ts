import type { PlatformApi } from './platformApiTypes'
import { isMobileBuild } from '../domain/mobileBuild'
import { platformApi } from './platformApi'

/**
 * Host-bridge reads that stay off the capability gate.
 * They live outside platformApi.ts so a test mock of that module does not drop them.
 */

/** Installed physical RAM, or null when the host cannot say. A Windows host with local inference off still reports it. */
export function hostSystemMemoryBytes(): number | null {
  try {
    const api = platformApi()
    if (!api || typeof api.systemMemoryBytes !== 'function') return null
    const value = api.systemMemoryBytes()
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
  } catch {
    // best-effort: host memory is unknown when the platform cannot say
    return null
  }
}

/** The desktop MLX bridge, or null on a mobile build and when the host has none. */
export function desktopMlxBridge(): PlatformApi['mlx'] | null {
  if (isMobileBuild()) return null
  const api = platformApi()
  if (!api) return null
  return api.mlx ?? null
}
