import { basename, dirname } from 'node:path'
import type { MenuItemConstructorOptions } from 'electron'
import type { PoutineAppCommandId } from '../src/platform/appCommandTypes'
import { viewMenuItems } from './viewMenu'
import { menuItemKey } from '../src/app/keyboardMatch'
import { tabNumberCommandIds } from '../src/app/workspaceTabGroups'

export type ApplicationMenuDeps = {
  platform: NodeJS.Platform
  isPackaged: boolean
  /** A registry command's item: label and shortcut from poutineCommandDefinitions, the shortcut shown, not registered. */
  command: (id: PoutineAppCommandId) => MenuItemConstructorOptions
  /** File ▸ Poutine: Send to Inbox (its global shortcut is shown). */
  sendToInbox: MenuItemConstructorOptions
  /** File's vault group: Choose Vault…, Open Recent Vault, Reveal and Backup (main owns the backup command). */
  vaultItems: MenuItemConstructorOptions[]
  keepOnTop: { checked: boolean; enabled: boolean; toggle: () => void }
  closeWindow: () => void
}

const separator: MenuItemConstructorOptions = { type: 'separator' }

/** The Keep Window on Top item: a window focus sets its check by id, it never rebuilds the menu (SM18). */
export const keepOnTopMenuItemId = 'window.keepOnTop'

/** The settings the menu bar shows: main rebuilds the menu when one of them changes, never on a focus (SM18). */
const applicationMenuSettingKeys: readonly string[] = ['recentVaults']

export function applicationMenuSettingsChanged(keys: readonly string[]) {
  return keys.some((key) => applicationMenuSettingKeys.includes(key))
}

/** Each recent vault by its folder name; two with the same name also show their parent folder. */
export function recentVaultLabels(paths: readonly string[]): string[] {
  const names = paths.map((path) => basename(path) || path)
  return names.map((name, index) => names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} — ${basename(dirname(paths[index] ?? ''))}`)
}

/** File ▸ Open Recent Vault: the vaults by name, then Clear Menu (SM18); disabled when the list is empty. */
export function recentVaultMenu(paths: readonly string[], deps: { open: (path: string, browserWindow: unknown) => void; clear: () => void }): MenuItemConstructorOptions {
  if (paths.length === 0) return { label: 'Open Recent Vault', enabled: false }
  const labels = recentVaultLabels(paths)
  return {
    label: 'Open Recent Vault',
    submenu: [
      ...paths.map((path, index): MenuItemConstructorOptions => ({ label: labels[index], click: (_item, browserWindow) => deps.open(path, browserWindow) })),
      separator,
      { label: 'Clear Menu', click: deps.clear },
    ],
  }
}

/** The Dock icon's menu (SM14): New Window, then Open Recent Vault (the same item as File's). */
export function dockMenuTemplate(deps: { newWindow: () => void; recentVaults: MenuItemConstructorOptions }): MenuItemConstructorOptions[] {
  return [{ label: 'New Window', click: deps.newWindow }, deps.recentVaults]
}

/**
 * The menu bar in the standard Mac places (SM8): Settings… in the app menu, Close Tab and
 * Close Window (⇧⌘W) in File, Edit ▸ Find on the find bar, a Window menu macOS fills with
 * the open windows and tiling items (`role: 'windowMenu'`), and a Help menu with Help search
 * (`role: 'help'`) and Poutine Help. Close Window is a main-only item, so its shortcut is a
 * registered accelerator; every registry command keeps the renderer as its one key path. Every
 * key shown comes from the shortcuts registry (S1, menu-actions.yaml).
 */
export function applicationMenuTemplate(deps: ApplicationMenuDeps): MenuItemConstructorOptions[] {
  const template = fullApplicationMenuTemplate(deps)
  return deps.platform === 'darwin' ? template : template.map(withoutMacOnlyItems)
}

// WN14: the Windows in-window menu is this same template minus the roles only the Mac has.
const macOnlyRoles = new Set<string>(['services', 'hide', 'hideOthers', 'unhide', 'front'])

function withoutMacOnlyItems(menu: MenuItemConstructorOptions): MenuItemConstructorOptions {
  if (!Array.isArray(menu.submenu)) return menu
  const kept = menu.submenu.filter((item) => !(item.role && macOnlyRoles.has(item.role)))
  const tidy = kept.filter((item, index) => item.type !== 'separator' || (index > 0 && index < kept.length - 1 && kept[index - 1]?.type !== 'separator'))
  return { ...menu, submenu: tidy }
}

function fullApplicationMenuTemplate(deps: ApplicationMenuDeps): MenuItemConstructorOptions[] {
  const { command } = deps
  return [
    {
      label: 'Poutine',
      submenu: [
        { role: 'about' },
        separator,
        command('file.openSettings'),
        separator,
        command('file.restart'),
        separator,
        { role: 'services' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator,
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        command('navigate.newTab'),
        command('file.newWindow'),
        separator,
        command('quickEntry.open'),
        // The shortcut is shown here. On the Mac it sends the frontmost app's selection
        // (this item, with Poutine frontmost, sends Poutine's own). On Windows both this
        // item and the shortcut read the clipboard at that moment.
        deps.sendToInbox,
        separator,
        command('new.chat'),
        command('new.task'),
        command('new.note'),
        command('new.project'),
        command('new.person'),
        command('new.transcript'),
        command('new.paper'),
        command('new.source'),
        command('learn.makeCard'),
        separator,
        ...deps.vaultItems,
        separator,
        command('navigate.reopenClosedTab'),
        command('navigate.closeTab'),
        command('navigate.closeOtherTabs'),
        { label: 'Close Window', accelerator: menuItemKey('window.close'), click: deps.closeWindow },
        command('file.save'),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // SM12: not the edit-menu role. A text field uses webContents.undo(); otherwise the delete stack.
        command('edit.undo'),
        command('edit.redo'),
        separator,
        command('edit.undoGrade'),
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
        separator,
        {
          label: 'Find',
          submenu: [command('find.open'), command('find.next'), command('find.previous'), command('find.useSelection')],
        },
        separator,
        { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
      ],
    },
    {
      label: 'Navigate',
      submenu: [
        command('commandPalette.open'),
        separator,
        command('navigate.chats'),
        command('navigate.tasks'),
        command('navigate.notes'),
        command('navigate.projects'),
        command('navigate.people'),
        command('navigate.transcripts'),
        command('navigate.papers'),
        command('navigate.sources'),
        command('navigate.calendar'),
        command('navigate.search'),
        command('chat.chooseModel'),
        separator,
        command('navigate.back'),
        command('navigate.forward'),
        separator,
        command('navigate.nextTab'),
        command('navigate.previousTab'),
        command('navigate.moveTabNextGroup'),
        command('navigate.moveTabPreviousGroup'),
        { label: 'Go to Tab', submenu: tabNumberCommandIds.map((id) => command(id)) },
      ],
    },
    {
      label: 'Chat',
      submenu: [command('chat.attachFiles')],
    },
    {
      label: 'Object',
      submenu: [command('object.raw'), command('object.id'), command('object.history'), command('object.pin')],
    },
    {
      label: 'Sync',
      submenu: [command('sync.reindex'), command('sync.restartOllama')],
    },
    {
      label: 'View',
      submenu: viewMenuItems({ isPackaged: deps.isPackaged, toggleSidebar: command('view.toggleSidebar'), allTabs: command('navigate.allTabs') }),
    },
    {
      label: 'Window',
      role: 'windowMenu',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        separator,
        { id: keepOnTopMenuItemId, label: 'Keep Window on Top', type: 'checkbox', checked: deps.keepOnTop.checked, enabled: deps.keepOnTop.enabled, click: deps.keepOnTop.toggle },
        separator,
        { role: 'front' },
      ],
    },
    {
      label: 'Help',
      role: 'help',
      submenu: [command('help.open'), separator, command('file.exportDiagnostics')],
    },
  ]
}
