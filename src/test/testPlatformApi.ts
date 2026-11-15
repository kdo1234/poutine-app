import type { PlatformApi } from '../platform/platformApiTypes'

/**
 * A PlatformApi for tests: `overrides` plus the methods every platform must have. The
 * destructive confirm (CW1, required) answers Cancel unless a test overrides it.
 */
export function testPlatformApi(overrides: Partial<PlatformApi> = {}): PlatformApi {
  return { confirmDestructive: async () => ({ confirmed: false }), ...overrides } as PlatformApi
}
