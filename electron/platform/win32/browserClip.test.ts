import { describe, expect, it } from 'vitest'
import { generatedPlatformCapabilities } from '../../../src/domain/poutineRules'
import { defaultBrowserClipPort } from '../../browserClipPort'
import { clipServerPortFor } from '../desktopFeatures'
import { windowsClipServerPort } from './browserClip'

describe('Windows clip server', () => {
  it('allows a normal profile and does not bind the default port for a temporary one', () => {
    const row = generatedPlatformCapabilities('windows')
    expect(row.browserClip).toBe(true)
    expect(row.safariMailClipping).toBe(false)
    const normal = { env: {}, isTemporaryProfile: false }
    expect(windowsClipServerPort(normal)).toBe(defaultBrowserClipPort)
    expect(clipServerPortFor('win32', normal)).toBe(defaultBrowserClipPort)
    expect(windowsClipServerPort({ env: {}, isTemporaryProfile: true })).toBeNull()
    expect(clipServerPortFor('win32', { env: {}, isTemporaryProfile: true })).toBeNull()
    expect(windowsClipServerPort({ env: { POUTINE_CLIP_SERVER_PORT: String(defaultBrowserClipPort) }, isTemporaryProfile: true })).toBeNull()
    expect(windowsClipServerPort({ env: { POUTINE_CLIP_SERVER_PORT: '50123' }, isTemporaryProfile: true })).toBe(50123)
    expect(clipServerPortFor('linux', normal)).toBe(defaultBrowserClipPort)
    expect(clipServerPortFor('darwin', normal)).toBe(defaultBrowserClipPort)
    expect(clipServerPortFor('darwin', { env: {}, isTemporaryProfile: true })).toBeNull()
  })
})
