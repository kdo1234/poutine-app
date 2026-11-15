import type { CommandDefinition } from './commandDefinition'
import { iosMenus } from '../menu/iosMenus.gen'
import type { PoutineAppCommandId } from './appCommandTypes'

/**
 * Hardware-keyboard commands the iPadOS menu bar shows (SM14, KF15). Each id is a desktop
 * command from the shortcuts registry's iosMenus, and the key, modifiers, and label are that
 * command's. Save is a desktop command and is not in this list.
 * Callers pass the definitions: this module must not import src/app (platform-not-app).
 */
const iosHardwareKeyCommandIds: readonly PoutineAppCommandId[] = iosMenus.flatMap((menu) => menu.items.map((item) => item.id))

export type IosHardwareKeyCommand = {
  id: PoutineAppCommandId
  label: string
  /** Last accelerator token, lower case. */
  key: string
  command: boolean
  shift: boolean
  alt: boolean
}

export function acceleratorParts(accelerator: string): Omit<IosHardwareKeyCommand, 'id' | 'label'> {
  const parts = accelerator.split('+')
  return {
    key: (parts.at(-1) ?? '').toLowerCase(),
    command: parts.includes('CommandOrControl') || parts.includes('Command') || parts.includes('Cmd'),
    shift: parts.includes('Shift'),
    alt: parts.includes('Alt') || parts.includes('Option'),
  }
}

export function iosHardwareKeyCommands(definitions: readonly CommandDefinition[]): IosHardwareKeyCommand[] {
  return iosHardwareKeyCommandIds.map((id) => {
    const command = definitions.find((item) => item.id === id)
    if (!command?.accelerator) throw new Error(`iOS key command ${id} is not a desktop command with a key`)
    return { id, label: command.label, ...acceleratorParts(command.accelerator) }
  })
}

export function iosHardwareKeyCommandById(id: string, definitions: readonly CommandDefinition[] = []): IosHardwareKeyCommand | undefined {
  if (!iosHardwareKeyCommandIds.includes(id as PoutineAppCommandId)) return undefined
  const command = definitions.find((item) => item.id === id)
  if (!command?.accelerator) return undefined
  return { id: id as PoutineAppCommandId, label: command.label, ...acceleratorParts(command.accelerator) }
}
