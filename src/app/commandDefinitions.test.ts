// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { generatedSidebarItems } from '../domain/poutineRules'
import { commandMenuLabel, poutineCommandDefinitions } from './commandDefinitions'
import { appCommandForKeyboardEvent, appCommandKeys } from './keyboardMatch'
import type { PoutineAppCommandId } from '../platform/appCommandTypes'

describe('command definitions', () => {
  it('defines app-specific menu and command palette actions across Mac command groups', () => {
    const sections = new Set(poutineCommandDefinitions.map((command) => command.section))
    expect(sections).toEqual(new Set(['File', 'Edit', 'New', 'Navigate', 'Chat', 'Object', 'Sync', 'View', 'Help']))
    expect(poutineCommandDefinitions.map((command) => command.id)).toContain('commandPalette.open')
    expect(poutineCommandDefinitions.map((command) => command.id)).toContain('quickEntry.open')
    expect(poutineCommandDefinitions.map((command) => command.id)).toContain('inbox.captureSelection')
    expect(poutineCommandDefinitions.map((command) => command.id)).toContain('file.restart')
    expect(poutineCommandDefinitions.map((command) => command.id)).toContain('sync.restartOllama')
    expect(poutineCommandDefinitions.find((command) => command.id === 'file.backupVault')?.label).toBe('Back Up Vault…')
    expect(poutineCommandDefinitions.find((command) => command.id === 'file.backupVault')?.accelerator).toBeUndefined()
    expect(poutineCommandDefinitions.find((command) => command.id === 'object.history')?.label).toBe('History')
    expect(poutineCommandDefinitions.find((command) => command.id === 'sync.reindex')?.label).toBe('Rebuild Index')
    expect(commandMenuLabel('file.revealVault', 'darwin')).toBe('Reveal Vault in Finder')
    expect(commandMenuLabel('file.revealVault', 'win32')).toBe('Reveal Vault in Explorer')
    expect(commandMenuLabel('file.backupVault', 'win32')).toBe('Back Up Vault…')
  })

  // The approved map (KF13, addendum 5): each chord as a Mac keyboard really sends it (key and code
  // under Shift and Option), and the command it runs.
  it.each([
    [{ key: 't', code: 'KeyT', metaKey: true }, 'navigate.newTab'],
    [{ key: 'w', code: 'KeyW', metaKey: true }, 'navigate.closeTab'],
    [{ key: '∑', code: 'KeyW', metaKey: true, altKey: true }, 'navigate.closeOtherTabs'],
    [{ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true }, 'navigate.nextTab'],
    [{ key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true }, 'navigate.previousTab'],
    [{ key: 'Tab', code: 'Tab', ctrlKey: true }, 'navigate.nextTab'],
    [{ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true }, 'navigate.previousTab'],
    [{ key: 'ArrowRight', code: 'ArrowRight', metaKey: true, altKey: true }, 'navigate.nextTab'],
    [{ key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, altKey: true }, 'navigate.previousTab'],
    [{ key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }, 'navigate.reopenClosedTab'],
    [{ key: '[', code: 'BracketLeft', metaKey: true }, 'navigate.back'],
    [{ key: ']', code: 'BracketRight', metaKey: true }, 'navigate.forward'],
    [{ key: '1', code: 'Digit1', metaKey: true }, 'navigate.tab1'],
    [{ key: '8', code: 'Digit8', metaKey: true }, 'navigate.tab8'],
    [{ key: '9', code: 'Digit9', metaKey: true }, 'navigate.lastTab'],
    [{ key: '|', code: 'Backslash', metaKey: true, shiftKey: true }, 'navigate.allTabs'],
    [{ key: 's', code: 'KeyS', metaKey: true, ctrlKey: true }, 'view.toggleSidebar'],
    [{ key: '1', code: 'Digit1', metaKey: true, ctrlKey: true }, 'navigate.chats'],
    [{ key: '9', code: 'Digit9', metaKey: true, ctrlKey: true }, 'navigate.calendar'],
    [{ key: 'n', code: 'KeyN', metaKey: true }, 'new.task'],
    [{ key: 'N', code: 'KeyN', metaKey: true, shiftKey: true }, 'new.note'],
    [{ key: 'M', code: 'KeyM', metaKey: true, shiftKey: true }, 'new.transcript'],
    [{ key: 'E', code: 'KeyE', metaKey: true, shiftKey: true }, 'new.paper'],
    [{ key: 'P', code: 'KeyP', metaKey: true, shiftKey: true }, 'new.project'],
    [{ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true }, 'new.source'],
    [{ key: ' ', code: 'Space', metaKey: true, shiftKey: true }, 'quickEntry.open'],
    [{ key: 'F', code: 'KeyF', metaKey: true, shiftKey: true }, 'navigate.search'],
    [{ key: 'l', code: 'KeyL', metaKey: true }, 'navigate.search'],
    [{ key: 'k', code: 'KeyK', metaKey: true }, 'commandPalette.open'],
    [{ key: 's', code: 'KeyS', metaKey: true }, 'file.save'],
    [{ key: 'f', code: 'KeyF', metaKey: true }, 'find.open'],
    [{ key: 'g', code: 'KeyG', metaKey: true }, 'find.next'],
    [{ key: 'G', code: 'KeyG', metaKey: true, shiftKey: true }, 'find.previous'],
    [{ key: 'e', code: 'KeyE', metaKey: true }, 'find.useSelection'],
    [{ key: 'd', code: 'KeyD', metaKey: true }, 'object.pin'],
    [{ key: '¨', code: 'KeyU', metaKey: true, altKey: true }, 'object.raw'],
    [{ key: 'I', code: 'KeyI', metaKey: true, shiftKey: true }, 'object.id'],
    [{ key: '¥', code: 'KeyY', metaKey: true, altKey: true }, 'object.history'],
    [{ key: 'z', code: 'KeyZ', metaKey: true }, 'edit.undo'],
    [{ key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true }, 'edit.redo'],
    [{ key: '˜', code: 'KeyN', metaKey: true, altKey: true }, 'file.newWindow'],
  ] as const)('%o runs %s', (event, id) => {
    expect(appCommandForKeyboardEvent(event, 'mac')).toBe(id)
  })

  it('rejects Ctrl for Command, an extra modifier, a reserved key and the keys the map moved away', () => {
    for (const event of [
      { key: 'k', code: 'KeyK', ctrlKey: true },
      { key: 'f', code: 'KeyF', ctrlKey: true },
      { key: 'o', code: 'KeyO', ctrlKey: true },
      { key: 'k', code: 'KeyK', metaKey: true, ctrlKey: true },
      { key: 'S', code: 'KeyS', metaKey: true, shiftKey: true },
      { key: 'Tab', code: 'Tab', ctrlKey: true, metaKey: true },
      { key: 'R', code: 'KeyR', metaKey: true, shiftKey: true },
      { key: 'L', code: 'KeyL', metaKey: true, shiftKey: true },
      { key: '>', code: 'Period', metaKey: true, shiftKey: true },
      { key: 'H', code: 'KeyH', metaKey: true, shiftKey: true },
      { key: 'Y', code: 'KeyY', metaKey: true, shiftKey: true },
    ]) expect(appCommandForKeyboardEvent(event, 'mac'), JSON.stringify(event)).toBeUndefined()
  })

  it('writes an ellipsis, not three dots, on a command that asks for more (SM8)', () => {
    expect(poutineCommandDefinitions.filter((command) => command.label.includes('...')).map((command) => command.label)).toEqual([])
    expect(poutineCommandDefinitions.find((command) => command.id === 'file.openSettings')?.label).toBe('Settings…')
    expect(poutineCommandDefinitions.find((command) => command.id === 'notes.insertLiveTable')?.label).toBe('Insert live table…')
  })

  it('takes each command\'s menu key from the shortcuts registry (S1), and Reindex has none', () => {
    const accelerators = poutineCommandDefinitions.map((command) => command.accelerator).filter((accelerator): accelerator is string => Boolean(accelerator))
    expect(new Set(accelerators).size).toBe(accelerators.length)
    for (const command of poutineCommandDefinitions) expect(command.accelerator, command.id).toBe(appCommandKeys(command.id)[0])
    expect(poutineCommandDefinitions.find((command) => command.id === 'sync.reindex')?.accelerator).toBeUndefined()
    expect(poutineCommandDefinitions.find((command) => command.accelerator === 'CommandOrControl+Shift+T')?.id).toBe('navigate.reopenClosedTab')
  })

  it('derives object navigation and creation commands from the generated registry', () => {
    const objectListItems = generatedSidebarItems.filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'objectList' }> => item.kind === 'objectList' && item.showInSidebar)
    const commandIds = new Set(poutineCommandDefinitions.map((command) => command.id))
    for (const item of objectListItems) {
      expect(commandIds.has(item.actionId as PoutineAppCommandId)).toBe(true)
      if (item.newActionId) expect(commandIds.has(item.newActionId as PoutineAppCommandId)).toBe(true)
    }
    expect(poutineCommandDefinitions.find((command) => command.id === 'navigate.search')?.label).toBe('Open Search')
  })
})
