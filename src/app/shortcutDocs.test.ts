// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { CommandDefinition } from './commandDefinitions'
import type { ShortcutDefinition } from '../menu/menuActionTypes'
import { shortcutDocsTable } from './shortcutDocs'

const shortcuts: ShortcutDefinition[] = [
  { id: 'file.save', keys: ['CommandOrControl+S'], scope: 'app' },
  { id: 'navigate.search', keys: ['CommandOrControl+Shift+F', 'CommandOrControl+L'], scope: 'app' },
  { id: 'navigate.chats', keys: ['Control+CommandOrControl+1'], scope: 'app' },
  { id: 'browser.focusAddress', keys: ['CommandOrControl+L'], scope: 'panel:browser' },
]

const definitions: CommandDefinition[] = [
  { id: 'file.save', label: 'Save', section: 'File', accelerator: 'CommandOrControl+S' },
  { id: 'navigate.search', label: 'Open Search', section: 'Navigate', accelerator: 'CommandOrControl+Shift+F' },
]

describe('shortcut docs', () => {
  it('lists every registry key: one row per key, a command by its label, a scope-local key by where it works', () => {
    const table = shortcutDocsTable(definitions, shortcuts)
    expect(table).toContain('| Cmd-S | Save |')
    expect(table).toContain('| Cmd-Shift-F | Open Search |')
    expect(table).toContain('| Cmd-L | Open Search |')
    expect(table).toContain('| Ctrl-Cmd-1 | navigate: chats |')
    expect(table).toContain('| Cmd-L | Browser panel: focus address |')
  })
})
