import { expect, it } from 'vitest'
import { installWindowsTray } from './tray'

it('does not install a notification-area icon when the icon file is missing', () => {
  expect(installWindowsTray({
    platform: 'win32', isDev: true, cwd: '/missing', resourcesPath: '/missing', exists: () => false,
    loadImage: () => { throw new Error('no icon') },
    createTray: () => { throw new Error('no icon') },
    buildMenu: () => ({}), open: () => {}, newWindow: () => {}, recentVaults: () => [],
    openVault: () => {}, syncNow: () => {}, quit: () => {}, log: () => {},
  })).toBe(false)
})
