// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { iosMenus } from '../menu/iosMenus.gen'
import { poutineCommandDefinitions } from './commandDefinitions'
import { acceleratorParts, iosHardwareKeyCommands } from '../platform/iosKeyCommands'

describe('iOS hardware key commands', () => {
  it('maps every iOS key command to an existing command id with the same key and label', () => {
    const commands = iosHardwareKeyCommands(poutineCommandDefinitions)
    expect(commands.map((command) => command.id)).toEqual(iosMenus.flatMap((menu) => menu.items.map((item) => item.id)))
    expect(commands.length).toBeGreaterThanOrEqual(3)
    for (const command of commands) {
      const desktop = poutineCommandDefinitions.find((item) => item.id === command.id)
      expect(desktop?.accelerator, command.id).toBeTruthy()
      expect(command.label).toBe(desktop?.label)
      expect(acceleratorParts(desktop?.accelerator ?? '')).toEqual({
        key: command.key,
        command: command.command,
        shift: command.shift,
        alt: command.alt,
      })
    }
    expect(commands.some((command) => command.label === 'Save')).toBe(false)
    expect(commands.find((command) => command.id === 'new.task')).toMatchObject({ key: 'n', shift: false, command: true, label: 'New Task' })
    expect(commands.find((command) => command.id === 'navigate.search')).toMatchObject({ key: 'f', shift: true, command: true, label: 'Open Search' })
  })
})
