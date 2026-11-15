import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { runPageFind } from './panelFind'

describe('runPageFind', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    initPlatformApi(testPlatformApi())
  })

  it('finds in a browser panel\'s page through main, and falls back to the app window when the panel has no page', async () => {
    const find = vi.fn(() => true)
    Object.defineProperty(window, 'find', { value: find, configurable: true, writable: true })
    const browserFind = vi.fn(async (panelId: string) => (panelId === 'browser:1' ? { ok: true as const } : { ok: false as const, reason: 'no-panel' as const }))
    initPlatformApi(testPlatformApi({ browserFind }))
    runPageFind(' cat ', true, 'browser:1')
    await Promise.resolve()
    expect(browserFind).toHaveBeenCalledWith('browser:1', 'cat', true)
    expect(find).not.toHaveBeenCalled()
    runPageFind('cat', false, 'note:1')
    expect(find).not.toHaveBeenCalled()
    expect(browserFind).toHaveBeenCalledTimes(1)
    runPageFind('cat')
    expect(browserFind).toHaveBeenCalledTimes(1)
    expect(find).toHaveBeenCalledTimes(1)
  })
})
