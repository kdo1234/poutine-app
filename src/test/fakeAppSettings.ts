import { vi } from 'vitest'
import { withMapEntries, type AppSettingsEntriesChange } from '../platform/appSettingsChange'

/**
 * The platform's settings patch and entries ops over one in-memory settings object, for test fakes:
 * `read` returns the current settings, `write` stores the next ones.
 */
export function inMemoryAppSettingsWriters(read: () => Record<string, unknown>, write: (next: Record<string, unknown>) => void) {
  return {
    writeAppSettings: vi.fn(async (patch: Record<string, unknown>) => {
      write({ ...read(), ...patch })
      return { ok: true as const }
    }),
    writeAppSettingsEntries: vi.fn(async (key: string, change: AppSettingsEntriesChange) => {
      const current = read()
      write({ ...current, [key]: withMapEntries(current[key], change) })
      return { ok: true as const }
    }),
  }
}
