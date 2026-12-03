import { expect, it } from 'vitest'
import { installLinuxTray } from './tray'

it('does not install a tray when the icon is missing', () => {
  expect(installLinuxTray({
    platform: 'linux', isDev: true, cwd: '/missing', resourcesPath: '/missing', exists: () => false,
    loadImage: () => { throw new Error('no icon') },
    createTray: () => { throw new Error('no icon') },
    buildMenu: () => ({}), open: () => {}, newWindow: () => {}, recentVaults: () => [],
    openVault: () => {}, syncNow: () => {}, quit: () => {}, log: () => {},
  })).toBe(false)
})
