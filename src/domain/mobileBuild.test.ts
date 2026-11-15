import { afterEach, describe, expect, it, vi } from 'vitest'
import { isMobileBuild, shouldUseDesktopMlxBridge } from './mobileBuild'

describe('mobile build flag', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('is mobile only when the bundle says so, and that build has no desktop MLX bridge', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    expect(isMobileBuild()).toBe(true)
    expect(shouldUseDesktopMlxBridge()).toBe(false)
    vi.stubGlobal('__PLATFORM__', 'desktop')
    expect(isMobileBuild()).toBe(false)
    expect(shouldUseDesktopMlxBridge()).toBe(true)
  })
})
