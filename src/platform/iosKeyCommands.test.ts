import { describe, expect, it } from 'vitest'
import { iosMenus } from '../menu/iosMenus.gen'
import type { CommandDefinition } from './commandDefinition'
import { acceleratorParts, iosHardwareKeyCommandById, iosHardwareKeyCommands } from './iosKeyCommands'

describe('iOS hardware key commands', () => {
  it('splits an accelerator into the key and the modifiers the menu shows', () => {
    expect(acceleratorParts('CommandOrControl+Shift+F')).toEqual({ key: 'f', command: true, shift: true, alt: false })
    expect(acceleratorParts('Cmd+Option+N')).toEqual({ key: 'n', command: true, shift: false, alt: true })
    expect(acceleratorParts('')).toEqual({ key: '', command: false, shift: false, alt: false })
  })

  it('builds one command per iOS menu item from the definitions the caller passes', () => {
    const definitions: CommandDefinition[] = iosMenus.flatMap((menu) => menu.items.map((item) => ({
      id: item.id,
      label: item.title,
      section: 'File',
      accelerator: 'CommandOrControl+N',
    })))
    const commands = iosHardwareKeyCommands(definitions)
    expect(commands.map((command) => command.id)).toEqual(iosMenus.flatMap((menu) => menu.items.map((item) => item.id)))
    expect(commands.every((command) => command.key === 'n' && command.command && !command.shift && !command.alt)).toBe(true)
    expect(iosHardwareKeyCommandById('not-a-command', definitions)).toBeUndefined()
    expect(iosHardwareKeyCommandById(definitions[0]?.id ?? '', [])).toBeUndefined()
  })

  it('refuses a menu id the caller did not give a key', () => {
    expect(() => iosHardwareKeyCommands([])).toThrow(/is not a desktop command with a key/)
  })
})
