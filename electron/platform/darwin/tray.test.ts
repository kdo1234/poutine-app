import { expect, it } from 'vitest'
import { installMacTray } from './tray'

it('does not install a menu-bar tray when the icon is missing', () => {
  expect(installMacTray({
    platform: 'darwin', isDev: true, cwd: '/missing', resourcesPath: '/missing', exists: () => false,
    loadImage: () => { throw new Error('no icon') },
    createTray: () => { throw new Error('no icon') },
    buildMenu: () => ({}), open: () => {}, newWindow: () => {}, recentVaults: () => [],
    openVault: () => {}, syncNow: () => {}, quit: () => {}, log: () => {},
  })).toBe(false)
})
