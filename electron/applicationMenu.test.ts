import { describe, expect, it, vi } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'
import { applicationMenuSettingsChanged, applicationMenuTemplate, dockMenuTemplate, keepOnTopMenuItemId, recentVaultLabels, recentVaultMenu } from './applicationMenu'
import { poutineCommandDefinitions } from '../src/app/commandDefinitions'
import { appShortcuts } from '../src/menu/appShortcuts.gen'
import { at } from '../src/test/at';

function template(platform: NodeJS.Platform = 'darwin') {
  const closeWindow = vi.fn()
  const menu = applicationMenuTemplate({
    platform,
    isPackaged: true,
    command: (id) => {
      const definition = poutineCommandDefinitions.find((command) => command.id === id)
      return { id, label: definition?.label ?? id, accelerator: definition?.accelerator, registerAccelerator: false }
    },
    sendToInbox: { id: 'inbox.captureSelection', label: 'Poutine: Send to Inbox', accelerator: poutineCommandDefinitions.find((command) => command.id === 'inbox.captureSelection')?.accelerator },
    vaultItems: [{ id: 'file.chooseVault', label: 'Choose Vault…', accelerator: poutineCommandDefinitions.find((command) => command.id === 'file.chooseVault')?.accelerator }, { label: 'Open Recent Vault', enabled: false }, { label: 'Back Up Vault…' }],
    keepOnTop: { checked: false, enabled: true, toggle: vi.fn() },
    closeWindow,
  })
  return { menu, closeWindow }
}

const entry = (item: MenuItemConstructorOptions) => item.id ?? item.role ?? item.label ?? item.type
const submenu = (menu: MenuItemConstructorOptions[], label: string) =>
  (menu.find((item) => item.label === label)?.submenu ?? []) as MenuItemConstructorOptions[]

describe('application menu (SM8)', () => {
  it('reuses the one template on Windows, minus the Mac-only roles and any stray separator (WN14)', () => {
    const roles = (menu: MenuItemConstructorOptions[]) => menu.flatMap((top) => ((top.submenu ?? []) as MenuItemConstructorOptions[]).map((item) => item.role))
    const mac = template('darwin').menu
    const win = template('win32').menu
    expect(win.map((top) => top.label)).toEqual(mac.map((top) => top.label))
    expect(roles(mac)).toEqual(expect.arrayContaining(['services', 'hide', 'hideOthers', 'unhide', 'front']))
    for (const role of ['services', 'hide', 'hideOthers', 'unhide', 'front']) expect(roles(win)).not.toContain(role)
    expect(submenu(win, 'Poutine').map(entry)).toEqual(['about', 'separator', 'file.openSettings', 'separator', 'file.restart', 'separator', 'quit'])
  })

  it('puts Settings… in the app menu, after About, and nowhere else', () => {
    const { menu } = template()
    expect(submenu(menu, 'Poutine').slice(0, 3).map(entry)).toEqual(['about', 'separator', 'file.openSettings'])
    expect(submenu(menu, 'Poutine')[2]).toMatchObject({ label: 'Settings…', accelerator: 'CommandOrControl+,' })
    expect(submenu(menu, 'File').map(entry)).not.toContain('file.openSettings')
  })

  it('closes the tab with ⌘W, the others with ⌥⌘W and the window with a registered ⇧⌘W in File', () => {
    const { menu, closeWindow } = template()
    const file = submenu(menu, 'File')
    expect(file.map(entry).slice(-4)).toEqual(['navigate.closeTab', 'navigate.closeOtherTabs', 'Close Window', 'file.save'])
    const close = file.find((item) => item.label === 'Close Window')
    expect(close).toMatchObject({ accelerator: 'CommandOrControl+Shift+W' })
    expect(close?.registerAccelerator).toBeUndefined()
    ;(close?.click as () => void)()
    expect(closeWindow).toHaveBeenCalledTimes(1)
  })

  // Gate (S1, shortcuts-audit section 5 test 7): every window key of the registry is a menu bar item
  // showing that key, so a key is never invisible and a menu never shows a key the registry lacks.
  it('shows every app, global and menu key of the shortcuts registry on its menu bar item', () => {
    const { menu } = template()
    const items: MenuItemConstructorOptions[] = []
    const walk = (list: MenuItemConstructorOptions[]) => {
      for (const item of list) {
        items.push(item)
        if (Array.isArray(item.submenu)) walk(item.submenu)
      }
    }
    walk(menu)
    const menuItemFor: Record<string, string> = { 'window.close': 'Close Window' }
    for (const row of appShortcuts) {
      const item = items.find((candidate) => (menuItemFor[row.id] ? candidate.label === menuItemFor[row.id] : candidate.id === row.id))
      expect(item, `${row.id} is on the menu bar`).toBeDefined()
      expect(item!.accelerator, row.id).toBe(row.keys[0])
    }
    const shown = items.filter((item) => item.accelerator).map((item) => item.accelerator)
    for (const accelerator of shown) expect(appShortcuts.some((row) => row.keys[0] === accelerator), accelerator).toBe(true)
  })

  it('has an Edit ▸ Find submenu on the find bar commands with the audit keys', () => {
    const { menu } = template()
    const find = submenu(submenu(menu, 'Edit') as MenuItemConstructorOptions[], 'Find')
    expect(find.map((item) => [item.label, item.accelerator])).toEqual([
      ['Find…', 'CommandOrControl+F'],
      ['Find Next', 'CommandOrControl+G'],
      ['Find Previous', 'CommandOrControl+Shift+G'],
      ['Use Selection for Find', 'CommandOrControl+E'],
    ])
    expect(submenu(menu, 'Edit').slice(0, 3).map(entry)).toEqual(['edit.undo', 'edit.redo', 'separator'])
    expect(submenu(menu, 'Edit')[0]).toMatchObject({ label: 'Undo', accelerator: 'CommandOrControl+Z' })
    expect(submenu(menu, 'Edit')[1]).toMatchObject({ label: 'Redo', accelerator: 'CommandOrControl+Shift+Z' })
  })

  it('gives the Window and Help menus their roles, and Help a Poutine Help item first', () => {
    const { menu } = template()
    expect(menu.find((item) => item.label === 'Window')?.role).toBe('windowMenu')
    expect(menu.find((item) => item.label === 'Help')?.role).toBe('help')
    expect(submenu(menu, 'Help').map(entry)).toEqual(['help.open', 'separator', 'file.exportDiagnostics'])
    expect(at(submenu(menu, 'Help'), 0).label).toBe('Poutine Help')
    expect(submenu(menu, 'Window').map(entry)).toEqual(['minimize', 'zoom', 'separator', keepOnTopMenuItemId, 'separator', 'front'])
  })

  it('lists the registry commands the menu bar has always carried, and no Close role that skips the tab close', () => {
    const ids: string[] = []
    const roles: string[] = []
    const walk = (items: MenuItemConstructorOptions[]) => {
      for (const item of items) {
        if (item.id) ids.push(item.id)
        if (item.role) roles.push(item.role)
        if (Array.isArray(item.submenu)) walk(item.submenu)
      }
    }
    walk(template().menu)
    expect(ids).toEqual(expect.arrayContaining(['navigate.search', 'navigate.sources', 'new.source', 'file.restart', 'sync.reindex', 'file.save', 'navigate.closeTab']))
    expect(roles).not.toContain('close')
    expect(roles).not.toContain('viewMenu')
  })

  it('writes an ellipsis, not three dots, on every item that asks for more', () => {
    const labels: string[] = []
    const walk = (items: MenuItemConstructorOptions[]) => {
      for (const item of items) {
        if (item.label) labels.push(item.label)
        if (Array.isArray(item.submenu)) walk(item.submenu)
      }
    }
    walk(template().menu)
    expect(labels.filter((label) => label.includes('...'))).toEqual([])
    expect(labels).toEqual(expect.arrayContaining(['Choose Vault…', 'Back Up Vault…', 'Export Diagnostics…', 'Settings…', 'Find…']))
  })
})

describe('application menu settings (SM18)', () => {
  it('lists recent vaults by folder name, adds the parent only to names that repeat, and ends with Clear Menu', () => {
    expect(recentVaultLabels(['/Users/example/Vaults/Work', '/Users/example/Vaults/Home', '/Volumes/Backup/Work'])).toEqual(['Work — Vaults', 'Home', 'Work — Backup'])
    const open = vi.fn()
    const clear = vi.fn()
    const menu = recentVaultMenu(['/Users/example/Vaults/Work', '/Users/example/Vaults/Home'], { open, clear })
    const items = menu.submenu as MenuItemConstructorOptions[]
    expect(items.map(entry)).toEqual(['Work', 'Home', 'separator', 'Clear Menu'])
    at(items, 1).click?.({} as never, undefined, {} as never)
    expect(open).toHaveBeenCalledWith('/Users/example/Vaults/Home', undefined)
    at(items, 3).click?.({} as never, undefined, {} as never)
    expect(clear).toHaveBeenCalledTimes(1)
    expect(recentVaultMenu([], { open, clear })).toEqual({ label: 'Open Recent Vault', enabled: false })
  })

  it('rebuilds only for a setting the menu shows, and gives Keep Window on Top an id a focus can set', () => {
    expect(applicationMenuSettingsChanged(['theme', 'recentVaults'])).toBe(true)
    expect(applicationMenuSettingsChanged(['theme', 'workspaceTabs'])).toBe(false)
    const keepOnTop = submenu(template().menu, 'Window').find((item) => item.label === 'Keep Window on Top')
    expect(keepOnTop?.id).toBe(keepOnTopMenuItemId)
  })

})

describe('dock menu (SM14)', () => {
  it('is New Window, then Open Recent Vault', () => {
    const newWindow = vi.fn()
    const recent = recentVaultMenu(['/v/a'], { open: vi.fn(), clear: vi.fn() })
    const menu = dockMenuTemplate({ newWindow, recentVaults: recent })
    expect(menu.map((item) => item.label)).toEqual(['New Window', 'Open Recent Vault'])
    ;(at(menu, 0).click as () => void)()
    expect(newWindow).toHaveBeenCalledOnce()
  })
})
