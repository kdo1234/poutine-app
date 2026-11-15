import type { PoutineAppCommandId } from './appCommandTypes'

/** One command's palette and menu label, and the key the menu shows. */
export type CommandDefinition = {
  id: PoutineAppCommandId
  label: string
  section: 'File' | 'Edit' | 'New' | 'Navigate' | 'Chat' | 'Object' | 'Sync' | 'View' | 'Help'
  /** The command's first key in the shortcuts registry (menu-actions.yaml, S1): the one menus show. */
  accelerator?: string
  keywords?: string[]
}
