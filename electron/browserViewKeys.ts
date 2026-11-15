/**
 * App shortcuts while a browser panel has focus (SM2, KF14). Keys typed in a WebContentsView never
 * reach the renderer's keydown path, and the menu shows registry shortcuts without registering
 * them, so main reads each key with `before-input-event` and matches it with the same registry
 * matcher (appCommandForKeyboardEvent). The browser's own keys (the registry's panel:browser scope)
 * act on the panel first.
 */
import type { PoutineAppCommandId } from '../src/platform/appCommandTypes'
import { appCommandForKeyboardEvent, panelShortcutMatches, type KeyboardLikeEvent } from '../src/app/keyboardMatch'

/** The fields of Electron's `Input` the match reads. */
export type BrowserViewInput = {
  type: string
  key: string
  code: string
  meta: boolean
  control: boolean
  shift: boolean
  alt: boolean
  isAutoRepeat?: boolean
}

type BrowserPanelKeyAction = 'back' | 'forward' | 'reload' | 'focusAddress'

export type BrowserViewKey =
  | { type: 'panel'; action: BrowserPanelKeyAction }
  | { type: 'command'; id: PoutineAppCommandId }

const panelKeys = [
  ['browser.back', 'back'],
  ['browser.forward', 'forward'],
  ['browser.reload', 'reload'],
  ['browser.focusAddress', 'focusAddress'],
] as const satisfies ReadonlyArray<readonly [string, BrowserPanelKeyAction]>

/** What a key down in a browser panel does; null leaves it to the page. */
export function browserViewKeyFor(input: BrowserViewInput, deviceClass?: string): BrowserViewKey | null {
  if (input.type !== 'keyDown') return null
  const event: KeyboardLikeEvent = {
    key: input.key,
    code: input.code,
    metaKey: input.meta,
    ctrlKey: input.control,
    shiftKey: input.shift,
    altKey: input.alt,
  }
  const panelKey = panelKeys.find(([id]) => panelShortcutMatches(id, event, deviceClass))
  if (panelKey) return { type: 'panel', action: panelKey[1] }
  const id = appCommandForKeyboardEvent(event, deviceClass)
  // ⌘Z stays with the page (its text undo). The app's delete undo is the Edit menu when no field is focused.
  if (!id || id === 'edit.undo' || id === 'edit.redo') return null
  return { type: 'command', id }
}
