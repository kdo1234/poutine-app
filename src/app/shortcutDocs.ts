import type { ShortcutDefinition } from '../menu/menuActionTypes'
import { appShortcuts } from '../menu/appShortcuts.gen'
import { editorShortcuts } from '../menu/editorShortcuts.gen'
import { panelShortcuts } from '../menu/panelShortcuts.gen'
import { poutineCommandDefinitions, type CommandDefinition } from './commandDefinitions'

/** The markers around the guide's generated shortcut table (CW3). */
const shortcutDocsBeginMarker = '<!-- shortcut-table:begin (generated from the shortcuts registry in menu-actions.yaml; do not edit) -->'
const shortcutDocsEndMarker = '<!-- shortcut-table:end -->'

/** The registry rows the guide lists: every key a user presses (the system's own keys are left out). */
const documentedShortcuts: readonly ShortcutDefinition[] = [...appShortcuts, ...editorShortcuts, ...panelShortcuts]

/** A registry accelerator as the guide writes it: `CommandOrControl+Alt+N` is `Cmd-Option-N`. */
export function guideShortcutLabel(accelerator: string): string {
  const names: Readonly<Record<string, string>> = { CommandOrControl: 'Cmd', Alt: 'Option', Control: 'Ctrl' }
  return accelerator
    .split('+')
    .map((part) => names[part] ?? part)
    .join('-')
}

/** Every key the guide must list, in registry order. */
export function registryShortcutAccelerators(shortcuts: readonly ShortcutDefinition[] = documentedShortcuts): string[] {
  return shortcuts.flatMap((row) => row.keys)
}

/** Where a scope-local key works, for its guide label. */
const scopeLabels: Readonly<Record<string, string>> = {
  window: 'Window',
  note: 'Note editor',
  code: 'Code editor',
  browser: 'Browser panel',
  flashcards: 'Flashcard review',
  chat: 'Chat',
}

/** A scope-local id as the guide labels it: `browser.focusAddress` is `Browser panel: focus address`. */
function scopedShortcutLabel(id: string): string {
  const [scope = '', name = ''] = id.split('.')
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return `${scopeLabels[scope] ?? scope}: ${words}`
}

/**
 * One row per registry key set, in registry order. An app command row has the command's label;
 * a scope-local key says where it works.
 */
function shortcutDocsRows(
  definitions: readonly CommandDefinition[] = poutineCommandDefinitions,
  shortcuts: readonly ShortcutDefinition[] = documentedShortcuts,
): Array<{ accelerators: readonly string[]; label: string }> {
  return shortcuts.map((row) => ({
    accelerators: row.keys,
    label: definitions.find((definition) => definition.id === row.id)?.label ?? scopedShortcutLabel(row.id),
  }))
}

/** The guide's shortcut table. */
export function shortcutDocsTable(definitions?: readonly CommandDefinition[], shortcuts?: readonly ShortcutDefinition[]): string {
  // One line per key, so a search of the guide for a key finds its row.
  const rows = shortcutDocsRows(definitions, shortcuts)
    .flatMap((row) => row.accelerators.map((accelerator) => `| ${guideShortcutLabel(accelerator)} | ${row.label} |`))
  return ['| Shortcut | Action |', '|---|---|', ...rows].join('\n')
}

/** The whole marked block, markers included. */
function shortcutDocsBlock(definitions?: readonly CommandDefinition[], shortcuts?: readonly ShortcutDefinition[]): string {
  return `${shortcutDocsBeginMarker}\n${shortcutDocsTable(definitions, shortcuts)}\n${shortcutDocsEndMarker}`
}

/** `markdown` with its marked block replaced by the generated one; undefined when the markers are missing. */
export function withShortcutDocsBlock(
  markdown: string,
  definitions?: readonly CommandDefinition[],
  shortcuts?: readonly ShortcutDefinition[],
): string | undefined {
  const begin = markdown.indexOf('<!-- shortcut-table:begin ')
  const end = markdown.indexOf(shortcutDocsEndMarker)
  if (begin < 0 || end < begin) return undefined
  return markdown.slice(0, begin) + shortcutDocsBlock(definitions, shortcuts) + markdown.slice(end + shortcutDocsEndMarker.length)
}
