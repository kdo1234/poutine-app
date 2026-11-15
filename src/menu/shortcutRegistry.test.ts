// @vitest-environment node
// The shortcuts registry gate (S1, item 80; shortcuts-audit section 5 tests 1-3): it reads
// menu-actions.yaml at test time (HUB4), never through a runtime import, and checks every key
// across scopes. The menu bar test (electron/applicationMenu.test.ts) checks that menus show the keys,
// the matcher table (src/app/commandDefinitions.test.ts) that each key runs its command.
import { describe, expect, it } from 'vitest'
import { menuRegistryYaml, type RegistryShortcut } from './menuRegistryYaml.testkit'
import { appCommandRunnerHandledCommandIds } from '../app/appCommandRunner'
import { appActionForCommandId } from '../app/appActions'
import { markdownCommands } from '../components/MarkdownBodyEditorModel'
import { scopedShortcutKey, shortcutHint } from '../app/keyboardMatch'
import type { PoutineAppCommandId } from '../platform/appCommandTypes'
import { at } from '../test/at';

/** The scopes that share the window's key path: no two of their keys may be one chord. */
const windowScopes = new Set(['app', 'global', 'menu', 'reserved'])

/** A chord as a Mac reads it: Command for CommandOrControl, modifiers sorted, key in lower case. */
export function normalizedChord(accelerator: string): string {
  const parts = accelerator.split('+')
  const key = parts.at(-1)!.toLowerCase()
  const names: Record<string, string> = { CommandOrControl: 'Cmd', Command: 'Cmd', Cmd: 'Cmd', Control: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Option: 'Alt', Shift: 'Shift' }
  const modifiers = [...new Set(parts.slice(0, -1).map((part) => names[part] ?? part))].sort()
  return [...modifiers, key].join('+')
}

/**
 * Chords macOS claims for Services (they fire on selected text even when the app binds the key, KF16) and for
 * system functions. No app, global or menu key may take one. Each carries what it does. The one exception is
 * named with its reason: Attach Files in the chat composer shares the Man Page Index service's key and the
 * window key path takes it first. Shift-Command-M and -F are also Services chords but are bound here and not seen taking text selections; add a chord here when a hand check shows macOS taking it.
 */
export const macReservedChords: Record<string, string> = {
  'Cmd+Shift+y': 'Services: Make New Sticky Note',
  'Cmd+Shift+a': 'Services: Search man Page Index in Terminal',
  'Cmd+Shift+b': 'Services: Send File to Bluetooth Device',
  'Cmd+Shift+l': 'Services: Search With Google',
  'Cmd+Shift+3': 'System: screenshot of the screen',
  'Cmd+Shift+4': 'System: screenshot of a selection',
  'Cmd+Shift+5': 'System: screenshot and recording options',
  'Cmd+Shift+q': 'System: log out',
  'Alt+Cmd+escape': 'System: Force Quit',
  'Ctrl+Cmd+f': 'System: full screen',
}
export const macReservedExceptions: Record<string, string> = {
  'chat.attachFiles': 'Mail\'s Attach Files chord; the window key path takes it before the Man Page Index service',
}

/** Every problem the registry has; empty when it is sound. */
export function shortcutRegistryProblems(shortcuts: Record<string, RegistryShortcut>): string[] {
  const problems: string[] = []
  const rows = Object.entries(shortcuts).flatMap(([id, entry]) => entry.keys.map((key) => ({ id, entry, chord: normalizedChord(key) })))
  const familyOf = (scope: string) => (windowScopes.has(scope) ? 'window' : scope)
  // No two keys per scope (the window scopes are one).
  const seen = new Map<string, string>()
  for (const row of rows) {
    const slot = `${familyOf(row.entry.scope)} ${row.chord}`
    const other = seen.get(slot)
    if (other && other !== row.id) problems.push(`${row.id} and ${other} are both ${row.chord} in scope ${familyOf(row.entry.scope)}`)
    seen.set(slot, row.id)
  }
  const windowKey = new Map(rows.filter((row) => windowScopes.has(row.entry.scope)).map((row) => [row.chord, row.id]))
  const systemKey = new Map(rows.filter((row) => row.entry.scope === 'system' && row.entry.owner !== 'services').map((row) => [row.chord, row.id]))
  for (const row of rows) {
    if (row.entry.scope === 'system') continue
    const overrides = row.entry.overrides ?? {}
    // A scope-local key that shadows a window key names it, with why.
    const shadowed = windowScopes.has(row.entry.scope) ? undefined : windowKey.get(row.chord)
    if (shadowed && !(shadowed in overrides)) problems.push(`${row.id} (${row.entry.scope}) is ${row.chord}, which is ${shadowed}: name it in overrides with a reason`)
    // No key takes a menu role, macOS or developer key, unless it says it shadows it.
    const system = systemKey.get(row.chord)
    if (system && !(system in overrides)) problems.push(`${row.id} is ${row.chord}, which the system owns (${system})`)
  }
  // No window key takes a chord macOS reserves for Services or the system.
  for (const row of rows) {
    const reserved = macReservedChords[row.chord]
    if (reserved && windowScopes.has(row.entry.scope) && !(row.id in macReservedExceptions)) problems.push(`${row.id} is ${row.chord}, which macOS reserves (${reserved})`)
  }
  // An override names a key its entry really shares.
  for (const [id, entry] of Object.entries(shortcuts)) {
    const chords = new Set(entry.keys.map(normalizedChord))
    for (const target of Object.keys(entry.overrides ?? {})) {
      if (!(shortcuts[target]?.keys ?? []).some((key) => chords.has(normalizedChord(key)))) problems.push(`${id} overrides ${target}, but they share no key`)
    }
  }
  return problems
}

describe('the shortcuts registry (S1)', () => {
  const { menu } = menuRegistryYaml()
  const shortcuts = menu.shortcuts

  it('has no two keys per scope, names what each scope-local key shadows, and takes no system key', () => {
    expect(shortcutRegistryProblems(shortcuts)).toEqual([])
  })

  it('catches a duplicate, an unnamed shadow, a taken system key and a stale override', () => {
    const planted: Record<string, RegistryShortcut> = {
      ...shortcuts,
      'object.pin': { keys: ['CommandOrControl+K'], scope: 'app' },
      'note.link': { keys: ['CommandOrControl+K'], scope: 'editor:note' },
      'object.history': { keys: ['CommandOrControl+Q'], scope: 'app' },
      'object.id': { keys: ['CommandOrControl+Shift+Y'], scope: 'app' },
      'note.code': { keys: ['CommandOrControl+Alt+2'], scope: 'editor:note', overrides: { 'find.useSelection': 'stale' } },
    }
    const problems = shortcutRegistryProblems(planted)
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringContaining('object.pin and commandPalette.open'),
      expect.stringContaining('note.link (editor:note) is Cmd+k, which is'),
      expect.stringContaining('object.history is Cmd+q, which the system owns'),
      expect.stringContaining('object.id is Cmd+Shift+y, which macOS reserves (Services: Make New Sticky Note)'),
      expect.stringContaining('note.code overrides find.useSelection, but they share no key'),
    ]))
  })

  it('runs every app and global key: the runner or an app action handles each id', () => {
    const handled = new Set<string>(appCommandRunnerHandledCommandIds)
    const unhandled = Object.entries(shortcuts)
      .filter(([, entry]) => entry.scope === 'app' || entry.scope === 'global')
      .map(([id]) => id)
      .filter((id) => !handled.has(id) && !appActionForCommandId(id as PoutineAppCommandId, 'same-group'))
    expect(unhandled).toEqual([])
  })

  it('implements the approved map (KF13): the moved keys, and Reindex with none', () => {
    const first = (id: string) => shortcuts[id]?.keys[0]
    expect({
      newTab: first('navigate.newTab'), tab1: first('navigate.tab1'), lastTab: first('navigate.lastTab'), chats: first('navigate.chats'),
      sidebar: first('view.toggleSidebar'), allTabs: first('navigate.allTabs'), task: first('new.task'), transcript: first('new.transcript'),
      paper: first('new.paper'), pin: first('object.pin'), raw: first('object.raw'), id: first('object.id'), history: first('object.history'),
      reopen: first('navigate.reopenClosedTab'), reindex: first('sync.reindex'),
    }).toEqual({
      newTab: 'CommandOrControl+T', tab1: 'CommandOrControl+1', lastTab: 'CommandOrControl+9', chats: 'Control+CommandOrControl+1',
      sidebar: 'Control+CommandOrControl+S', allTabs: 'CommandOrControl+Shift+\\', task: 'CommandOrControl+N', transcript: 'CommandOrControl+Shift+M',
      paper: 'CommandOrControl+Shift+E', pin: 'CommandOrControl+D', raw: 'CommandOrControl+Alt+U', id: 'CommandOrControl+Shift+I', history: 'CommandOrControl+Alt+Y',
      reopen: 'CommandOrControl+Shift+T', reindex: undefined,
    })
    expect(at(shortcuts, 'navigate.nextTab').keys).toEqual(['CommandOrControl+Shift+]', 'Control+Tab', 'CommandOrControl+Alt+Right'])
    expect(at(shortcuts, 'navigate.search').keys).toEqual(['CommandOrControl+Shift+F', 'CommandOrControl+L'])
  })

  it('gives every note editor tooltip the registry key, through the one hint formatter', () => {
    const hinted = markdownCommands.filter((command) => command.shortcut)
    expect(hinted.map((command) => command.id)).toEqual(['heading', 'bold', 'italic', 'code', 'check-list', 'link', 'undo', 'redo', 'promote-task'])
    for (const command of hinted) expect(command.shortcut, command.id).toBe(shortcutHint(scopedShortcutKey(`note.${command.id}` as 'note.bold')))
  })
})
