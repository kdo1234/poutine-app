import { describe, expect, it, vi } from 'vitest'
import { installColourTray } from './colourTray'
import type { ResidentTrayDeps } from './darwin/tray'

function deps(overrides: Partial<ResidentTrayDeps> = {}) {
  const tray = { setToolTip: vi.fn(), setContextMenu: vi.fn() }
  const image = { resize: vi.fn(() => image) }
  const all = {
    isDev: true, cwd: '/app', resourcesPath: '/res', exists: () => true, loadImage: () => image, createTray: vi.fn(() => tray),
    recentVaults: () => [], buildMenu: vi.fn((items: unknown[]) => items), openVault: vi.fn(), newWindow: vi.fn(), quit: vi.fn(), log: vi.fn(),
    ...overrides,
  } as unknown as ResidentTrayDeps
  return { all, tray }
}

describe('installColourTray', () => {
  it('builds New Window, Open Recent and Quit, with a placeholder when no vault is recent', () => {
    const { all, tray } = deps()
    expect(installColourTray('win32', all)).toBe(true)
    const items = (tray.setContextMenu.mock.calls[0] as unknown[])[0] as Array<{ label?: string; submenu?: Array<{ label: string }> }>
    expect(items.map((item) => item.label ?? '-')).toEqual(['New Window', 'Open Recent', '-', 'Quit'])
    expect(items[1]?.submenu?.[0]?.label).toBe('No Recent Vaults')
  })

  it('lists recent vaults and is false when the icon file is missing', () => {
    const { all, tray } = deps({ recentVaults: () => ['/v/a'] })
    expect(installColourTray('linux', all)).toBe(true)
    const items = (tray.setContextMenu.mock.calls[0] as unknown[])[0] as Array<{ submenu?: Array<{ label: string }> }>
    expect(items[1]?.submenu?.[0]?.label).toBe('/v/a')
    expect(installColourTray('linux', deps({ exists: () => false }).all)).toBe(false)
  })
})
