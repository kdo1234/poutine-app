/** Command definitions: the aggregate of every app command's label and section, with its key from the shortcuts registry (S1). The palette and the menu bar read it; the window key path reads the registry (keyboardMatch.ts). */

import { generatedSidebarItems } from '../domain/poutineRules'
import { objectKindDisplayNameForNewAction } from '../domain/objectKindConfig'
import { insertLiveTableLabel } from '../domain/noteFeatureCopy'
import type { PoutineAppCommandId } from '../platform/appCommandTypes'
import type { CommandDefinition } from '../platform/commandDefinition'
import { appCommandKeys } from './keyboardMatch'
import { tabNumberCommandIds } from './workspaceTabGroups'

export type { CommandDefinition }

function makeCommandDefinition(
  id: PoutineAppCommandId,
  label: string,
  section: CommandDefinition['section'],
  options: Pick<CommandDefinition, 'keywords'> = {},
): CommandDefinition {
  const accelerator = appCommandKeys(id)[0]
  return { id, label, section, ...(accelerator ? { accelerator } : {}), ...options }
}

const generatedObjectListItems = generatedSidebarItems
  .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'objectList' }> => item.kind === 'objectList')
  .filter((item) => item.showInSidebar)

function definitionsInOrder(commands: Array<Pick<CommandDefinition, 'id' | 'label' | 'section'> & { order: number }>): CommandDefinition[] {
  return commands.sort((left, right) => left.order - right.order).map(({ id, label, section }) => makeCommandDefinition(id, label, section))
}

const generatedNewCommandDefinitions = definitionsInOrder(generatedObjectListItems
  .filter((item): item is typeof item & { newActionId: PoutineAppCommandId } => Boolean(item.newActionId))
  .map((item) => ({
    id: item.newActionId,
    label: `New ${objectKindDisplayNameForNewAction(item.newActionId)}`,
    section: 'New' as const,
    order: item.newCommandOrder ?? item.commandOrder ?? item.sidebarOrder,
  })))

const generatedNavigateCommandDefinitions = definitionsInOrder(generatedObjectListItems
  .map((item) => ({
    id: item.actionId as PoutineAppCommandId,
    label: `Open ${item.label}`,
    section: 'Navigate' as const,
    order: item.commandOrder ?? item.sidebarOrder,
  })))

export const poutineCommandDefinitions: CommandDefinition[] = [
  // Cmd+K opens the palette. The note editor keeps that chord only with a selection or a caret in a link (KF6).
  makeCommandDefinition('commandPalette.open', 'Command Palette', 'Navigate', { keywords: ['search', 'actions'] }),
  makeCommandDefinition('quickEntry.open', 'Quick Entry', 'New', { keywords: ['inbox', 'capture', 'add'] }),
  makeCommandDefinition('inbox.captureSelection', 'Poutine: Send to Inbox', 'New', { keywords: ['service', 'clipping', 'selection', 'clipboard'] }),
  makeCommandDefinition('file.chooseVault', 'Choose Vault…', 'File', { keywords: ['open vault'] }),
  makeCommandDefinition('file.createVault', 'Create Vault…', 'File', { keywords: ['new vault', 'vault'] }),
  makeCommandDefinition('file.newWindow', 'New Window', 'File', { keywords: ['window'] }),
  makeCommandDefinition('file.restart', 'Restart Poutine', 'File', { keywords: ['relaunch', 'reopen'] }),
  makeCommandDefinition('file.revealVault', 'Reveal Vault in Finder', 'File', { keywords: ['finder', 'folder'] }),
  makeCommandDefinition('file.backupVault', 'Back Up Vault…', 'File', { keywords: ['backup', 'copy', 'folder'] }),
  makeCommandDefinition('help.open', 'Poutine Help', 'Help', { keywords: ['guide', 'manual', 'docs'] }),
  makeCommandDefinition('file.exportDiagnostics', 'Export Diagnostics…', 'Help', { keywords: ['support', 'repair', 'debug'] }),
  makeCommandDefinition('file.openSettings', 'Settings…', 'File', { keywords: ['preferences'] }),
  makeCommandDefinition('file.save', 'Save', 'File', { keywords: ['save'] }),
  // Edit ▸ Find (SM8, shortcuts-audit §4.1): the focused panel's find bar. A focused code editor keeps
  // ⌘F/⌘G/⌘⇧G for its own search, and the note editor keeps ⌘E for Code.
  makeCommandDefinition('find.open', 'Find…', 'Edit', { keywords: ['search in page'] }),
  makeCommandDefinition('find.next', 'Find Next', 'Edit'),
  makeCommandDefinition('find.previous', 'Find Previous', 'Edit'),
  makeCommandDefinition('find.useSelection', 'Use Selection for Find', 'Edit'),
  // SM12: ⌘Z undoes typing in a text field and the last delete otherwise. The menu label
  // names the delete ("Undo Delete Task"); the command name stays Undo.
  makeCommandDefinition('edit.undo', 'Undo', 'Edit', { keywords: ['undo delete'] }),
  makeCommandDefinition('edit.redo', 'Redo', 'Edit'),
  makeCommandDefinition('notes.insertLiveTable', insertLiveTableLabel, 'Edit', { keywords: ['live table', 'view', 'insert'] }),
  makeCommandDefinition('edit.undoGrade', 'Undo Grade', 'Edit', { keywords: ['undo review', 'flashcard'] }),
  makeCommandDefinition('learn.review', 'Review cards', 'Navigate', { keywords: ['flashcards', 'learn', 'due'] }),
  makeCommandDefinition('learn.makeCard', 'Make card', 'New', { keywords: ['flashcard', 'selection'] }),
  makeCommandDefinition('chat.attachFiles', 'Attach Files…', 'Chat', { keywords: ['attach', 'file', 'photo', 'paperclip'] }),
  ...generatedNewCommandDefinitions,
  ...generatedNavigateCommandDefinitions,
  makeCommandDefinition('navigate.newTab', 'New Tab', 'File', { keywords: ['open', 'tab', 'group'] }),
  makeCommandDefinition('navigate.reopenClosedTab', 'Reopen Closed Tab', 'Navigate', { keywords: ['tabs', 'undo close'] }),
  makeCommandDefinition('navigate.back', 'Back', 'Navigate', { keywords: ['history', 'previous'] }),
  makeCommandDefinition('navigate.forward', 'Forward', 'Navigate', { keywords: ['history', 'next'] }),
  makeCommandDefinition('navigate.closeOtherTabs', 'Close Other Tabs', 'Navigate', { keywords: ['tabs', 'close'] }),
  makeCommandDefinition('navigate.allTabs', 'Show All Tabs', 'View', { keywords: ['tabs', 'overview'] }),
  ...tabNumberCommandIds.map((id, index) => makeCommandDefinition(id, index === tabNumberCommandIds.length - 1 ? 'Last Tab' : `Tab ${index + 1}`, 'Navigate', { keywords: ['tab', 'go to'] })),
  makeCommandDefinition('navigate.nextTab', 'Next Tab', 'Navigate'),
  makeCommandDefinition('navigate.previousTab', 'Previous Tab', 'Navigate'),
  makeCommandDefinition('navigate.moveTabNextGroup', 'Move Tab to Next Group', 'Navigate', { keywords: ['tab', 'group', 'column'] }),
  makeCommandDefinition('navigate.moveTabPreviousGroup', 'Move Tab to Previous Group', 'Navigate', { keywords: ['tab', 'group', 'column'] }),
  makeCommandDefinition('navigate.closeTab', 'Close Tab', 'Navigate'),
  makeCommandDefinition('object.raw', 'Raw file', 'Object'),
  makeCommandDefinition('object.id', 'Copy ID', 'Object'),
  makeCommandDefinition('object.history', 'History', 'Object'),
  makeCommandDefinition('object.pin', 'Pin', 'Object'),
  makeCommandDefinition('object.undoDelete', 'Undo Deleted Object', 'Object', { keywords: ['restore deleted object'] }),
  // No accelerator (T7): reached from the palette; it focuses the open chat's model pill and opens its list.
  makeCommandDefinition('chat.chooseModel', 'Choose Model…', 'Navigate', { keywords: ['model', 'switch model', 'llm', 'harness'] }),
  makeCommandDefinition('sync.reindex', 'Rebuild Index', 'Sync'),
  makeCommandDefinition('sync.restartOllama', 'Restart Ollama', 'Sync', { keywords: ['model', 'server'] }),
  makeCommandDefinition('view.toggleSidebar', 'Show/Hide Sidebar', 'View', { keywords: ['sidebar', 'hide', 'show'] }),
]


/** A command's palette and menu label, the one wording a button that runs it shows. */
export function commandLabel(id: PoutineAppCommandId): string {
  return poutineCommandDefinitions.find((definition) => definition.id === id)?.label ?? id
}

/** The menu-bar label. Reveal names Explorer on Windows and Finder everywhere else. */
export function commandMenuLabel(id: PoutineAppCommandId, platform: NodeJS.Platform): string {
  if (id === 'file.revealVault' && platform === 'win32') return 'Reveal Vault in Explorer'
  return commandLabel(id)
}
