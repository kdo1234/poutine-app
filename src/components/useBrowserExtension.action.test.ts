import { describe, expect, it } from 'vitest'
import { macShareSidebarAction } from './useBrowserExtension'

const off = { available: false, registered: false, enabled: false, reason: 'Mac share extensions are only available on macOS.' }

describe('macShareSidebarAction', () => {
  it('hides the button when this host has no share extension', () => {
    expect(macShareSidebarAction(off, false)).toBeNull()
    expect(macShareSidebarAction({ ...off, available: true }, false)).toBeNull()
  })

  it('shows setup on a Mac where the extension is not enabled yet', () => {
    const status = { available: false, registered: false, enabled: false }
    expect(macShareSidebarAction(status, true)).toBe(status)
  })

  it('hides the button once the extension is enabled', () => {
    expect(macShareSidebarAction({ available: true, registered: true, enabled: true }, true)).toBeNull()
  })
})
