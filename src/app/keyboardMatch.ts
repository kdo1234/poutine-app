import { getDeviceClass, isIPadDeviceClass, isMacDeviceClass, isPhoneDeviceClass, isWindowsDeviceClass, type DeviceClass } from './deviceClass'
import type { PoutineAppCommandId } from '../platform/appCommandTypes'
import type { ShortcutDefinition } from '../menu/menuActionTypes'
import { appShortcuts } from '../menu/appShortcuts.gen'
import { editorShortcuts } from '../menu/editorShortcuts.gen'
import { panelShortcuts } from '../menu/panelShortcuts.gen'
import { systemShortcuts } from '../menu/systemShortcuts.gen'

/** A key event, or a test double with the same fields. `code` is the physical key. */
export type KeyboardLikeEvent = {
  key: string
  code?: string
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

/**
 * CommandOrControl is the Command key on Mac, iPad, and iPhone. Ctrl is a
 * different key there (Cocoa text editing). Anywhere else, CommandOrControl
 * is Ctrl and Command is not that key.
 */
function commandKeyIsMeta(deviceClass: string = getDeviceClass()): boolean {
  const known = deviceClass as DeviceClass
  return isMacDeviceClass(known) || isIPadDeviceClass(known) || isPhoneDeviceClass(known)
}

/**
 * The registry writes a Mac-only chord as `Control+CommandOrControl+<key>` (Control-Command, as in
 * macOS Show Sidebar). Where Command is not a key that is Control twice, which lands on plain Ctrl+<key>
 * and collides with Save (Ctrl+S) and Tab N (Ctrl+1..9). There the chord is Control+Alt.
 */
export function chordFor(accelerator: string, metaPrimary: boolean): string {
  if (metaPrimary) return accelerator
  const parts = accelerator.split('+')
  const modifiers = parts.slice(0, -1)
  if (!modifiers.includes('CommandOrControl') || !(modifiers.includes('Control') || modifiers.includes('Ctrl'))) return accelerator
  const kept = modifiers.filter((part) => part !== 'CommandOrControl')
  return [...kept, 'Alt', parts.at(-1) ?? ''].join('+')
}

/** The chord for a main-process menu on `platform`: Control-Command chords are Mac-only (see chordFor). */
export function chordForPlatform(accelerator: string, platform: NodeJS.Platform): string {
  return chordFor(accelerator, platform === 'darwin')
}

function chordForDevice(accelerator: string, deviceClass: string | undefined): string {
  return chordFor(accelerator, commandKeyIsMeta(deviceClass))
}

function keyFromCode(code: string | undefined): string | undefined {
  if (!code) return undefined
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  switch (code) {
    case 'Period': return '.'
    case 'Comma': return ','
    case 'Slash': return '/'
    case 'Backslash': return '\\'
    case 'BracketLeft': return '['
    case 'BracketRight': return ']'
    case 'Minus': return '-'
    case 'Equal': return '='
    case 'Quote': return "'"
    case 'Semicolon': return ';'
    case 'Backquote': return '`'
    case 'Space': return ' '
    case 'Tab': return 'tab'
    case 'Enter': return 'enter'
    case 'Escape': return 'escape'
    default: return undefined
  }
}

/** A key event as the IME guard reads it: a DOM event, a React event (its `nativeEvent`) or a test double. */
export type CompositionLikeEvent = { nativeEvent?: { isComposing?: boolean }; isComposing?: boolean; keyCode?: number }

/**
 * True for keydowns that belong to an IME composition (Enter committing CJK text, Escape
 * cancelling a candidate). Every Enter and Escape handler and the app's key commands ignore
 * them (Z2, KF4).
 */
export function isImeCompositionKeyEvent(event: CompositionLikeEvent): boolean {
  return Boolean(event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229)
}

/** Enter outside an IME composition. */
export function isEnterKey(event: KeyboardLikeEvent & CompositionLikeEvent): boolean {
  return event.key === 'Enter' && !isImeCompositionKeyEvent(event)
}

/**
 * Done in the view-query editor (A7): Command-Return on Mac, iPad, and iPhone,
 * Ctrl+Enter elsewhere. Shift-Enter stays a newline. An IME composition is not Done.
 */
export function isCommitKey(event: KeyboardLikeEvent & CompositionLikeEvent, deviceClass?: string): boolean {
  if (!isEnterKey(event) || event.shiftKey || event.altKey) return false
  if (commandKeyIsMeta(deviceClass)) return Boolean(event.metaKey) && !event.ctrlKey
  return Boolean(event.ctrlKey) && !event.metaKey
}

/** The DOM key name for Escape. Listeners and dispatched events use this, not a second literal. */
export const escapeKeyName = 'Escape'

/** Escape outside an IME composition. */
export function isEscapeKey(event: KeyboardLikeEvent & CompositionLikeEvent): boolean {
  return event.key === escapeKeyName && !isImeCompositionKeyEvent(event)
}

/**
 * The key a chord names: the layout policy for non-QWERTY keyboards (WN24, decided with KF5; the
 * shortcuts registry header and docs/architecture/concern-owners.md record it). A letter is matched by
 * the layout letter `event.key` when that is a single ASCII letter (AZERTY, Dvorak and Dvorak-QWERTY
 * Command all agree with Safari and Chrome), and by `code` when Option changed the character or the
 * key is non-Latin. Digits and punctuation keep `code`, so Shift and Option combinations and AZERTY
 * Command-1 still work.
 */
function physicalKey(event: KeyboardLikeEvent): string {
  if (/^[A-Za-z]$/.test(event.key)) return event.key.toLowerCase()
  return keyFromCode(event.code) ?? (event.key === ' ' ? ' ' : event.key.toLowerCase())
}

/** Electron's names for the keys the DOM calls ArrowRight and so on. */
const namedAcceleratorKeys: Readonly<Record<string, string>> = { right: 'arrowright', left: 'arrowleft', up: 'arrowup', down: 'arrowdown', plus: '=' }

function keysEqual(acceleratorKey: string, event: KeyboardLikeEvent): boolean {
  const key = physicalKey(event)
  if (acceleratorKey === 'space') return key === ' ' || key === 'space'
  return key === (namedAcceleratorKeys[acceleratorKey] ?? acceleratorKey)
}

/**
 * Exact modifier match. An extra modifier (Ctrl on a Command chord, Command
 * on a Control chord, Shift, Option) does not match.
 */
export function acceleratorMatchesEvent(accelerator: string, event: KeyboardLikeEvent, deviceClass: string = getDeviceClass()): boolean {
  const parts = chordForDevice(accelerator, deviceClass).split('+').filter((part) => part.length > 0)
  const key = parts.at(-1)?.toLowerCase()
  if (!key) return false
  const modifiers = new Set(parts.slice(0, -1))
  const wantsCommandOrControl = modifiers.has('CommandOrControl')
  const wantsCommand = modifiers.has('Command') || modifiers.has('Cmd') || modifiers.has('Meta')
  const wantsControl = modifiers.has('Control') || modifiers.has('Ctrl')
  const wantsShift = modifiers.has('Shift')
  const wantsAlt = modifiers.has('Alt') || modifiers.has('Option')
  const metaPrimary = commandKeyIsMeta(deviceClass)
  const needMeta = wantsCommand || (wantsCommandOrControl && metaPrimary)
  const needCtrl = wantsControl || (wantsCommandOrControl && !metaPrimary)
  if (Boolean(event.metaKey) !== needMeta) return false
  if (Boolean(event.ctrlKey) !== needCtrl) return false
  if (Boolean(event.shiftKey) !== wantsShift) return false
  if (Boolean(event.altKey) !== wantsAlt) return false
  return keysEqual(key, event)
}

/** True when one of a registry row's keys is this event. */
function shortcutMatchesEvent(row: Pick<ShortcutDefinition, 'keys'>, event: KeyboardLikeEvent, deviceClass?: string): boolean {
  return row.keys.some((accelerator) => acceleratorMatchesEvent(accelerator, event, deviceClass))
}

/** A registry row by id, from one scope module; a missing id is a registry bug. */
function shortcutRow<const Rows extends readonly ShortcutDefinition[]>(rows: Rows, id: Rows[number]['id']): Rows[number] {
  const row = rows.find((candidate) => candidate.id === id)
  if (!row) throw new Error(`shortcut ${id} is not in the shortcuts registry`)
  return row
}

type AppCommandShortcut = Extract<(typeof appShortcuts)[number], { scope: 'app' | 'global' }>
/** Every app and global shortcut id is an app command (tsc fails here otherwise). */
const appShortcutIdsAreCommands: AppCommandShortcut['id'] extends PoutineAppCommandId ? true : never = true
void appShortcutIdsAreCommands

/** The app command a key chord runs on the window key path (app and global keys). */
export function appCommandForKeyboardEvent(event: KeyboardLikeEvent, deviceClass?: string): PoutineAppCommandId | undefined {
  const row = appShortcuts.find((candidate): candidate is AppCommandShortcut => candidate.scope !== 'menu' && shortcutMatchesEvent(candidate, event, deviceClass))
  return row?.id
}

/** An app command's keys, the first being the one menus show; empty when it has none. */
export function appCommandKeys(id: string): readonly string[] {
  return appShortcuts.find((row) => row.id === id && row.scope !== 'menu')?.keys ?? []
}

/** A main-only menu item's key (Close Window). */
export function menuItemKey(id: Extract<(typeof appShortcuts)[number], { scope: 'menu' }>['id']): string {
  return shortcutRow(appShortcuts, id).keys[0]
}

/** A scope-local key's first accelerator (editor tooltips, a panel's own key). */
export function scopedShortcutKey(id: (typeof editorShortcuts)[number]['id'] | (typeof panelShortcuts)[number]['id']): string {
  const row = editorShortcuts.find((candidate) => candidate.id === id) ?? panelShortcuts.find((candidate) => candidate.id === id)
  if (!row) throw new Error(`shortcut ${id} is not in the shortcuts registry`)
  return row.keys[0]
}

/** True when the event is that panel's own key (panel:browser, panel:flashcards). */
export function panelShortcutMatches(id: (typeof panelShortcuts)[number]['id'], event: KeyboardLikeEvent, deviceClass?: string): boolean {
  return shortcutMatchesEvent(shortcutRow(panelShortcuts, id), event, deviceClass)
}

/** The system keys that still run while a modal holds the app's keys (⌘Q, ⌘H, ⌘M; KF1). */
export function isSystemWindowChord(event: KeyboardLikeEvent, deviceClass?: string): boolean {
  return systemShortcuts.some((row) => 'whileModal' in row && row.whileModal && shortcutMatchesEvent(row, event, deviceClass))
}

/** Select All (⌘A; the registry's `system.selectAll`): a list in selection mode selects every row. */
export function isSelectAllKey(event: KeyboardLikeEvent, deviceClass?: string): boolean {
  return shortcutMatchesEvent(shortcutRow(systemShortcuts, 'system.selectAll'), event, deviceClass)
}

/** Glyphs for Electron key names in a hint. */
const hintKeyGlyphs: Readonly<Record<string, string>> = { Right: '→', Left: '←', Up: '↑', Down: '↓', Tab: '⇥', Plus: '+', Enter: '↩', Return: '↩', Escape: '⎋' }

/** Windows writes a chord as words joined by "+": `CommandOrControl+Shift+K` is `Ctrl+Shift+K`; Command is the Win key. */
function windowsShortcutHint(parts: readonly string[], has: (...names: string[]) => boolean): string {
  const key = parts.at(-1) ?? ''
  const label = key.length === 1 ? key.toUpperCase() : key
  const modifiers = [
    has('Control', 'Ctrl', 'CommandOrControl') ? 'Ctrl' : '',
    has('Alt', 'Option') ? 'Alt' : '',
    has('Shift') ? 'Shift' : '',
    has('Command', 'Cmd') ? 'Win' : '',
  ].filter(Boolean)
  if (key === 'Click') return modifiers.length ? `${modifiers.join('+')}+click` : 'Click'
  if (key === 'MiddleClick') return 'Middle-click'
  return [...modifiers, label].join('+')
}

/**
 * The one hint formatter (S1): an accelerator as the Mac menu bar writes it, modifiers in Apple's
 * order. `CommandOrControl+Shift+W` is `⇧⌘W`, `Control+CommandOrControl+1` is `⌃⌘1`. Menus, the
 * palette and editor tooltips all use it.
 */
export function shortcutHint(accelerator: string, deviceClass?: string): string {
  const parts = chordForDevice(accelerator, deviceClass).split('+')
  const key = parts.at(-1) ?? ''
  const has = (...names: string[]) => parts.slice(0, -1).some((part) => names.includes(part))
  if (isWindowsDeviceClass((deviceClass ?? getDeviceClass()) as DeviceClass)) return windowsShortcutHint(parts, has)
  const glyph = hintKeyGlyphs[key] ?? (key.length === 1 ? key.toUpperCase() : key)
  const modifiers = `${has('Control', 'Ctrl') ? '⌃' : ''}${has('Alt', 'Option') ? '⌥' : ''}${has('Shift') ? '⇧' : ''}${has('CommandOrControl', 'Command', 'Cmd') ? '⌘' : ''}`
  // A pointer row (an open placement's click) reads as the Mac writes it: ⌘-click, Middle-click.
  if (key === 'Click') return modifiers ? `${modifiers}-click` : 'Click'
  if (key === 'MiddleClick') return 'Middle-click'
  return `${modifiers}${glyph}`
}

const ariaKeyNames: Readonly<Record<string, string>> = { Right: 'ArrowRight', Left: 'ArrowLeft', Up: 'ArrowUp', Down: 'ArrowDown', Return: 'Enter', Esc: 'Escape' }

/**
 * An accelerator in the ARIA form `aria-keyshortcuts` wants (UI-5): modifier names and a key
 * name joined by "+", `CommandOrControl+Shift+W` is `Meta+Shift+W` where Command is that key and
 * `Control+Shift+W` anywhere else. Never the glyph text ("⇧⌘W"), which a screen reader cannot read
 * as keys.
 */
export function ariaKeyShortcut(accelerator: string, deviceClass?: string): string {
  const parts = chordForDevice(accelerator, deviceClass).split('+')
  const key = parts.at(-1) ?? ''
  const commandName = commandKeyIsMeta(deviceClass) ? 'Meta' : 'Control'
  const modifierNames: Readonly<Record<string, string>> = { Control: 'Control', Ctrl: 'Control', Alt: 'Alt', Option: 'Alt', Shift: 'Shift', CommandOrControl: commandName, Command: 'Meta', Cmd: 'Meta' }
  const held = new Set(parts.slice(0, -1).map((part) => modifierNames[part] ?? part))
  const modifiers = ['Control', 'Alt', 'Shift', 'Meta'].filter((name) => held.has(name))
  return [...modifiers, ariaKeyNames[key] ?? (key.length === 1 ? key.toUpperCase() : key)].join('+')
}

/**
 * A menu row's hint from a registry accelerator: a key chord is the row's `shortcut` (shown) and
 * its `keyShortcuts` (the ARIA form, its `aria-keyshortcuts`); a click (a `pointer` row, whose key
 * is Click or MiddleClick) is only a `hint`, shown but never announced as a keyboard shortcut.
 */
export function menuRowShortcut(accelerator: string | undefined, deviceClass?: string): { shortcut?: string; keyShortcuts?: string; hint?: string } {
  if (!accelerator) return {}
  const key = accelerator.split('+').at(-1)
  return key === 'Click' || key === 'MiddleClick'
    ? { hint: shortcutHint(accelerator, deviceClass) }
    : { shortcut: shortcutHint(accelerator, deviceClass), keyShortcuts: ariaKeyShortcut(accelerator, deviceClass) }
}

/**
 * Note-editor chords advertised on the toolbar: Link, Code, Heading 2, Checklist, and Promote to task. Link answers Command-K
 * only with a selection or a caret in a link (`linkAvailable`, KF6); otherwise the key falls
 * through to the palette.
 */
export function noteEditorShortcutForEvent(event: KeyboardLikeEvent, linkAvailable: boolean, deviceClass?: string): NoteEditorShortcut | null {
  const matches = (id: 'note.link' | 'note.code' | 'note.heading' | 'note.check-list' | 'note.promote-task') => shortcutMatchesEvent(shortcutRow(editorShortcuts, id), event, deviceClass)
  if (linkAvailable && matches('note.link')) return 'link'
  if (matches('note.code')) return 'code'
  if (matches('note.heading')) return 'heading'
  if (matches('note.check-list')) return 'checklist'
  if (matches('note.promote-task')) return 'promote'
  return null
}

/** CodeMirror search keymap chords a focused code editor keeps (the registry's editor:code keys). */
export function codeEditorKeepsChord(event: KeyboardLikeEvent, deviceClass?: string): boolean {
  return editorShortcuts.some((row) => row.scope === 'editor:code' && shortcutMatchesEvent(row, event, deviceClass))
}

export type NoteEditorShortcut = 'link' | 'code' | 'heading' | 'checklist' | 'promote'

export function elementFromTarget(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target
  if (target instanceof Node) return target.parentElement
  return null
}

/** True when the document selection is non-empty or its caret is inside a link (KF6). */
export function selectionAllowsLink(element: Element): boolean {
  const selection = element.ownerDocument.getSelection()
  if (!selection) return false
  if (!selection.isCollapsed) return true
  const anchor = selection.anchorNode
  const anchorElement = anchor instanceof Element ? anchor : anchor?.parentElement
  return Boolean(anchorElement?.closest('a'))
}

/** The note body owns its chords. A CodeMirror surface inside it does not. */
export function noteEditorKeyAction(event: KeyboardLikeEvent, target: EventTarget | null): NoteEditorShortcut | null {
  const element = elementFromTarget(target)
  if (!element) return null
  if (element.closest('.cm-editor')) return null
  if (!element.closest('.markdown-body-content, .mdxeditor-root-contenteditable')) return null
  return noteEditorShortcutForEvent(event, selectionAllowsLink(element))
}
