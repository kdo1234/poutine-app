import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error - the rules script is plain JavaScript without declarations
import { validateMenuActions } from '../../scripts/poutine-rules.mjs'
import { poutineCommandDefinitions } from '../app/commandDefinitions'
import { createMenuActionRegistry, menuActionEntries } from './menuActionRegistryModel'
import { ariaKeyShortcut, menuRowShortcut, shortcutHint } from '../app/keyboardMatch'
import { tabMenuActions } from './tab.gen'
import { panelMenuActions } from './panel.gen'
import { objectOverflowMenuActions } from './objectOverflow.gen'
import { menuRegistryYaml } from './menuRegistryYaml.testkit'

describe('the menu-actions registry (M1, HUB4)', () => {
  it('binds each surface id to its registered or local handler, in registry order, with the registry label', () => {
    const registry = createMenuActionRegistry()
    const expand = vi.fn()
    const remove = registry.register('expand', () => ({ run: expand, active: true }))
    registry.register('raw', ({ id }) => (id === 'note:one' ? { run: vi.fn() } : null))
    const entries = menuActionEntries(tabMenuActions, { id: 'note:one' }, {
      registry,
      platform: 'desktop',
      local: { closeAll: { run: vi.fn() }, closeRight: { run: vi.fn(), disabledReason: 'No tabs to the right.' } },
    })
    expect(entries.map((entry) => [entry.id, entry.label, entry.disabledReason])).toEqual([
      ['expand', 'Restore panel size', undefined],
      ['raw', 'Raw file', undefined],
      ['closeRight', 'Close tabs to right', 'No tabs to the right.'],
      ['closeAll', 'Close all tabs', undefined],
    ])
    entries[0]!.onSelect()
    expect(expand).toHaveBeenCalledTimes(1)
    remove()
    expect(menuActionEntries(tabMenuActions, { id: 'list:tasks' }, { registry, platform: 'desktop' })).toEqual([])
    expect(menuActionEntries(tabMenuActions, { id: 'x' }, { registry, platform: 'phone', local: { closeAll: { run: vi.fn() } } })).toEqual([])
  })

  it('writes the shortcut hint as the menu bar does', () => {
    expect(shortcutHint('CommandOrControl+W')).toBe('⌘W')
    expect(shortcutHint('CommandOrControl+Alt+Shift+Space')).toBe('⌥⇧⌘Space')
  })

  it('writes the shortcut hint as Windows does: Ctrl, never the Win key, joined by plus', () => {
    expect(shortcutHint('CommandOrControl+Shift+K', 'windows')).toBe('Ctrl+Shift+K')
    expect(shortcutHint('CommandOrControl+Alt+Shift+Space', 'windows')).toBe('Ctrl+Alt+Shift+Space')
    expect(shortcutHint('CommandOrControl+W', 'mac')).toBe('⌘W')
    expect(menuRowShortcut('CommandOrControl+W', 'windows')).toEqual({ shortcut: 'Ctrl+W', keyShortcuts: 'Control+W' })
  })

  it('a key chord is a row\'s shortcut, a click (a pointer row) only its hint, so no click reaches aria-keyshortcuts', () => {
    expect(menuRowShortcut('CommandOrControl+W', 'mac')).toEqual({ shortcut: '⌘W', keyShortcuts: 'Meta+W' })
    expect(menuRowShortcut('CommandOrControl+Click')).toEqual({ hint: '⌘-click' })
    expect(menuRowShortcut('MiddleClick')).toEqual({ hint: 'Middle-click' })
    expect(menuRowShortcut(undefined)).toEqual({})
  })

  it('a row\'s aria-keyshortcuts is the ARIA form of the registry chord, never its glyph text (UI-5)', () => {
    expect(ariaKeyShortcut('CommandOrControl+Shift+W', 'mac')).toBe('Shift+Meta+W')
    expect(ariaKeyShortcut('CommandOrControl+Shift+W', 'other')).toBe('Control+Shift+W')
    expect(ariaKeyShortcut('Control+CommandOrControl+1', 'ipad')).toBe('Control+Meta+1')
    expect(ariaKeyShortcut('Alt+Up', 'mac')).toBe('Alt+ArrowUp')
    expect(ariaKeyShortcut('CommandOrControl+Alt+Shift+Space', 'mac')).toBe('Alt+Shift+Meta+Space')
  })

  it('a registry action linked to an app command has that command label, and its row that command\'s registry key (S1)', () => {
    const { menu } = menuRegistryYaml()
    const rows = [...tabMenuActions, ...panelMenuActions, ...objectOverflowMenuActions]
    const linked = Object.entries(menu.actions).filter(([, action]) => action.command)
    expect(linked.length).toBeGreaterThan(0)
    for (const [id, action] of linked) {
      const command = poutineCommandDefinitions.find((item) => item.id === action.command)
      expect(command, `${id} names app command ${action.command}`).toBeDefined()
      expect(command!.label.toLocaleLowerCase(), id).toBe(action.label.toLocaleLowerCase())
      for (const row of rows.filter((candidate) => candidate.id === id)) expect('shortcut' in row ? row.shortcut : undefined, id).toBe(command!.accelerator)
    }
  })

  it('an object action that is also an app command (object.<id>) has that command label (one label per id)', () => {
    const { objects } = menuRegistryYaml()
    const commandsById = new Map<string, string>(poutineCommandDefinitions.map((item) => [item.id, item.label]))
    const actions = Object.entries(objects.actions as Record<string, { label: string }>)
    const linked = actions.filter(([id]) => commandsById.has(`object.${id}`))
    expect(linked.map(([id]) => id)).toEqual(expect.arrayContaining(['raw', 'id']))
    for (const [id, action] of linked) {
      expect(commandsById.get(`object.${id}`), id).toBe(action.label)
    }
  })

  it('rejects an id with two label sources, an unknown surface id and a missing label', () => {
    const errors: string[] = []
    validateMenuActions({
      objectActions: { actions: { raw: { label: 'Raw file' } } },
      menuActions: { actions: { raw: { label: 'Open raw', group: 'object', platform: 'all' }, bare: { group: 'x', platform: 'all' } }, surfaces: { tab: ['raw', 'nope'] } },
    }, errors)
    expect(errors.join('\n')).toMatch(/raw: also an object-actions.yaml id/)
    expect(errors.join('\n')).toMatch(/bare: needs a label/)
    expect(errors.join('\n')).toMatch(/nope is not a menu-actions.yaml or object-actions.yaml id/)
    const ok: string[] = []
    const { menu, objects } = menuRegistryYaml()
    validateMenuActions({ menuActions: menu, objectActions: objects }, ok)
    expect(ok).toEqual([])
  })
})
