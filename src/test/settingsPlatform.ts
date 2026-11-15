import { vi } from 'vitest'
import type { AppSettingsChange } from '../platform/appSettingsChange'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from './testPlatformApi'

/**
 * Installs a platform whose app settings live in memory: reads return a copy, writes merge in,
 * and `broadcast` delivers a settings change as if another window had made it.
 */
export function installSettingsPlatform(initial: Record<string, unknown> = {}) {
  const settings: Record<string, unknown> = { ...initial }
  const listeners = new Set<(change: AppSettingsChange) => void>()
  const api = {
    readAppSettings: vi.fn(async () => structuredClone(settings)),
    writeAppSettings: vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(settings, patch)
      return { ok: true as const }
    }),
    onAppSettingsChanged: vi.fn((listener: (change: AppSettingsChange) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }),
  }
  initPlatformApi(testPlatformApi(api))
  return { api, settings, broadcast: (change: AppSettingsChange) => { for (const listener of listeners) listener(change) } }
}
