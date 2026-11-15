import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from './platformApi'
import type { PlatformApi } from './platformApiTypes'
import { desktopMlxBridge, hostSystemMemoryBytes } from './hostBridge'

const mlx = { ensureServer: async () => undefined } as unknown as PlatformApi['mlx']

function install(api: Partial<PlatformApi>) {
  initPlatformApi(api as PlatformApi)
}

describe('hostBridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    install({})
  })

  it('reads installed RAM and ignores a missing or non-positive report', () => {
    expect(hostSystemMemoryBytes()).toBeNull()
    install({ systemMemoryBytes: () => 16 })
    expect(hostSystemMemoryBytes()).toBe(16)
    install({ systemMemoryBytes: () => 0 })
    expect(hostSystemMemoryBytes()).toBeNull()
    install({ systemMemoryBytes: () => { throw new Error('no host') } })
    expect(hostSystemMemoryBytes()).toBeNull()
  })

  it('returns the desktop MLX bridge and nothing on a mobile build', () => {
    install({ mlx })
    expect(desktopMlxBridge()).toBe(mlx)
    vi.stubGlobal('__PLATFORM__', 'mobile')
    expect(desktopMlxBridge()).toBeNull()
  })
})
