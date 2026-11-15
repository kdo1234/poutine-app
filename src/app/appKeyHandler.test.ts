import { afterEach, describe, expect, it } from 'vitest'
import { openOverlayLayer } from '../components/modalLayer'
import { handleAppKeyDown, shouldRunAppCommand, type AppKeyActions } from './appKeyHandler'
import { setDeviceClass } from './deviceClass'
import { acceleratorMatchesEvent, isEnterKey, isEscapeKey, isImeCompositionKeyEvent, noteEditorKeyAction } from './keyboardMatch'
import { appShortcuts } from '../menu/appShortcuts.gen'
import { systemShortcuts } from '../menu/systemShortcuts.gen'

function recording() {
  const ids: string[] = []
  const find: string[] = []
  const actions: AppKeyActions = {
    runAppCommand: (id) => { ids.push(id) },
    runFind: (id) => { find.push(id); return true },
  }
  return { ids, find, actions }
}

/** Dispatches a keydown; true when a handler prevented it. */
function press(target: EventTarget, init: KeyboardEventInit): boolean {
  return !target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

describe('app key handler', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    for (const cleanup of cleanups) cleanup()
    cleanups.length = 0
    setDeviceClass('mac')
    document.body.replaceChildren()
  })

  function listen(target: EventTarget, actions: AppKeyActions) {
    const handler = (event: Event) => handleAppKeyDown(event as KeyboardEvent, actions)
    target.addEventListener('keydown', handler)
    cleanups.push(() => target.removeEventListener('keydown', handler))
  }

  it('leaves keys that belong to an IME composition alone (KF4, Z2)', () => {
    const recorder = recording()
    listen(window, recorder.actions)
    press(document.body, { key: 'n', code: 'KeyN', metaKey: true, isComposing: true })
    press(document.body, { key: 'n', code: 'KeyN', metaKey: true, keyCode: 229 })
    expect(recorder.ids).toEqual([])
    expect(isEnterKey({ key: 'Enter', isComposing: true })).toBe(false)
    expect(isEscapeKey({ key: 'Escape', keyCode: 229 })).toBe(false)
    expect(isImeCompositionKeyEvent({ nativeEvent: { isComposing: true } })).toBe(true)
    expect(isEnterKey({ key: 'Enter' })).toBe(true)
    expect(isEscapeKey({ key: 'Escape' })).toBe(true)
  })

  it('holds a key forwarded from a browser panel while a modal is open, and runs a menu command (KF1)', () => {
    const dialog = document.createElement('div')
    document.body.append(dialog)
    expect(shouldRunAppCommand({ id: 'file.newWindow', browserPanelId: 'browser:1' })).toBe(true)
    const close = openOverlayLayer({ root: () => dialog, modal: true })
    expect(shouldRunAppCommand({ id: 'file.newWindow', browserPanelId: 'browser:1' })).toBe(false)
    expect(shouldRunAppCommand({ id: 'file.newWindow' })).toBe(true)
    close()
    dialog.remove()
    expect(shouldRunAppCommand({ id: 'file.newWindow', browserPanelId: 'browser:1' })).toBe(true)
  })

  it('lets a text field keep ⌘Z and undoes a delete from the page (SM12)', () => {
    const recorded = recording()
    listen(document.body, recorded.actions)
    const input = document.createElement('input')
    document.body.append(input)
    press(input, { key: 'z', code: 'KeyZ', metaKey: true })
    expect(recorded.ids).toEqual([])
    press(document.body, { key: 'z', code: 'KeyZ', metaKey: true })
    press(document.body, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true })
    expect(recorded.ids).toEqual(['edit.undo', 'edit.redo'])
  })

  it('runs one command once for one keydown', () => {
    const recorded = recording()
    const event = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', metaKey: true, bubbles: true, cancelable: true })
    handleAppKeyDown(event, recorded.actions)
    handleAppKeyDown(event, recorded.actions)
    expect(recorded.ids).toEqual(['file.save'])
    expect(event.defaultPrevented).toBe(true)
  })

  it('does not treat Ctrl as Command on a Mac or an iPad', () => {
    const mac = recording()
    listen(document.body, mac.actions)
    press(document.body, { key: 'k', code: 'KeyK', ctrlKey: true })
    press(document.body, { key: 'f', code: 'KeyF', ctrlKey: true })
    expect(mac.ids).toEqual([])
    expect(mac.find).toEqual([])

    setDeviceClass('ipad')
    const ipad = recording()
    handleAppKeyDown(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true }), ipad.actions)
    expect(ipad.ids).toEqual([])
    expect(acceleratorMatchesEvent('CommandOrControl+K', { key: 'k', code: 'KeyK', ctrlKey: true }, 'windows')).toBe(true)
    expect(acceleratorMatchesEvent('CommandOrControl+K', { key: 'k', code: 'KeyK', metaKey: true }, 'windows')).toBe(false)
  })

  it('leaves a focused code editor its find and select-matches keys', () => {
    const host = document.createElement('div')
    host.className = 'cm-editor'
    const content = document.createElement('div')
    content.className = 'cm-content'
    host.appendChild(content)
    document.body.appendChild(host)
    const recorded = recording()
    listen(content, recorded.actions)
    press(content, { key: 'L', code: 'KeyL', metaKey: true, shiftKey: true })
    press(content, { key: 'G', code: 'KeyG', metaKey: true, shiftKey: true })
    press(content, { key: 'f', code: 'KeyF', metaKey: true })
    expect(recorded.ids).toEqual([])
    expect(recorded.find).toEqual([])
  })

  it('leaves Cmd+K, Cmd+E, and Cmd+Opt+2 to the note editor', () => {
    const host = document.createElement('div')
    host.className = 'markdown-body-editor'
    const content = document.createElement('div')
    content.className = 'markdown-body-content'
    content.textContent = 'some words'
    host.appendChild(content)
    document.body.appendChild(host)
    const range = document.createRange()
    range.selectNodeContents(content)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    const recorded = recording()
    listen(content, recorded.actions)
    press(content, { key: 'k', code: 'KeyK', metaKey: true })
    press(content, { key: 'e', code: 'KeyE', metaKey: true })
    press(content, { key: '2', code: 'Digit2', metaKey: true, altKey: true })
    expect(recorded.ids).toEqual([])
    expect(recorded.find).toEqual([])
    expect(noteEditorKeyAction({ key: 'e', code: 'KeyE', metaKey: true }, content)).toBe('code')
    expect(noteEditorKeyAction({ key: '2', code: 'Digit2', metaKey: true, altKey: true }, content)).toBe('heading')
    expect(noteEditorKeyAction({ key: 'k', code: 'KeyK', metaKey: true }, content)).toBe('link')
    expect(noteEditorKeyAction({ key: 'k', code: 'KeyK', ctrlKey: true }, content)).toBeNull()
    // KF6: with no selection and no link under the caret, Cmd+K is the palette's.
    window.getSelection()?.removeAllRanges()
    expect(noteEditorKeyAction({ key: 'k', code: 'KeyK', metaKey: true }, content)).toBeNull()
    press(content, { key: 'k', code: 'KeyK', metaKey: true })
    expect(recorded.ids).toEqual(['commandPalette.open'])
  })

  it.each([
    ['AZERTY: the layout letter z on the KeyW key', { key: 'z', code: 'KeyW' }, 'CommandOrControl+Z', true],
    ['AZERTY: the physical W key is not Command-W', { key: 'z', code: 'KeyW' }, 'CommandOrControl+W', false],
    ['Dvorak: the layout letter k on the KeyV key', { key: 'k', code: 'KeyV' }, 'CommandOrControl+K', true],
    ['Option changed the character, so code decides', { key: '\u02da', code: 'KeyK', altKey: true }, 'CommandOrControl+Alt+K', true],
    ['a Cyrillic letter falls back to code', { key: '\u0446', code: 'KeyW' }, 'CommandOrControl+W', true],
    ['digits keep code (AZERTY 1 types &)', { key: '&', code: 'Digit1' }, 'CommandOrControl+1', true],
  ])('layout-letter-match: %s', (_name, event, accelerator, expected) => {
    expect(acceleratorMatchesEvent(accelerator, { ...event, metaKey: true }, 'mac')).toBe(expected)
  })

  it('runs the palette and Pin outside a text editor', () => {
    const recorded = recording()
    listen(document.body, recorded.actions)
    press(document.body, { key: 'k', code: 'KeyK', metaKey: true })
    press(document.body, { key: 'd', code: 'KeyD', metaKey: true })
    expect(recorded.ids).toEqual(['commandPalette.open', 'object.pin'])
  })

  // KF16: a macOS Services item on an app key (⇧⌘M man page, ⇧⌘A, ⇧⌘F Spotlight) runs
  // only when the window leaves the key unhandled. Each such key runs its command once and is prevented.
  // History is Option-Command-Y, not ⇧⌘Y (Make New Sticky Note).
  it('handles and prevents every app key a Services item also claims, so the Services item never also runs', () => {
    const services: readonly string[] = systemShortcuts.filter((row) => row.owner === 'services').flatMap((row) => row.keys)
    const shared = appShortcuts.filter((row) => row.scope === 'app' && row.keys.some((key) => services.includes(key)))
    expect(shared.map((row) => row.id).sort()).toEqual(['chat.attachFiles', 'navigate.search', 'new.transcript'])
    expect(shared.some((row) => row.id === 'object.history')).toBe(false)
    for (const row of shared) {
      const accelerator = row.keys.find((key) => services.includes(key))!
      const letter = accelerator.split('+').at(-1)!
      const recorded = recording()
      listen(document.body, recorded.actions)
      const prevented = press(document.body, { key: letter.toUpperCase(), code: `Key${letter.toUpperCase()}`, metaKey: true, shiftKey: true })
      expect(prevented, accelerator).toBe(true)
      expect(recorded.ids, accelerator).toEqual([row.id])
      cleanups.splice(0).forEach((cleanup) => cleanup())
    }
  })

  it('runs Edit ▸ Find from the registry keys when no editor keeps them (SM8)', () => {
    const recorded = recording()
    listen(document.body, recorded.actions)
    press(document.body, { key: 'f', code: 'KeyF', metaKey: true })
    press(document.body, { key: 'G', code: 'KeyG', metaKey: true, shiftKey: true })
    press(document.body, { key: 'g', code: 'KeyG', metaKey: true })
    press(document.body, { key: 'e', code: 'KeyE', metaKey: true })
    expect(recorded.ids).toEqual([])
    expect(recorded.find).toEqual(['find.open', 'find.previous', 'find.next', 'find.useSelection'])
  })

  it('lets a find key with nothing to find go on to the page', () => {
    const recorded = recording()
    recorded.actions.runFind = () => false
    listen(document.body, recorded.actions)
    const event = new KeyboardEvent('keydown', { key: 'g', code: 'KeyG', metaKey: true, bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })
})
