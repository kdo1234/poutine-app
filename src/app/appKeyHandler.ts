import type { PoutineAppCommand, PoutineAppCommandId } from '../platform/appCommandTypes'
import { isPanelFindCommandId, type PanelFindRunner } from './panelFindCommands'
import { appKeysSuspended } from '../components/modalLayer'
import { isEditableUndoTarget } from './editUndoTarget'
import { appCommandForKeyboardEvent, codeEditorKeepsChord, elementFromTarget, isImeCompositionKeyEvent, isSystemWindowChord, noteEditorShortcutForEvent, selectionAllowsLink } from './keyboardMatch'

export type AppKeyActions = {
  runAppCommand: (id: PoutineAppCommandId) => void
  /** Edit ▸ Find; false when there is nothing to find (the key then goes on). */
  runFind: PanelFindRunner
}

/** A focused code editor or note editor keeps the chords it handles. */
function focusedEditorKeepsChord(event: KeyboardEvent): boolean {
  const element = elementFromTarget(event.target)
  if (!element) return false
  if (element.closest('.cm-editor')) return codeEditorKeepsChord(event)
  if (element.closest('.markdown-body-content, .mdxeditor-root-contenteditable')) return noteEditorShortcutForEvent(event, selectionAllowsLink(element)) !== null
  return false
}

/** A command main forwarded from a browser panel's key goes through the same modal hold as a window key (KF1). */
export function shouldRunAppCommand(command: PoutineAppCommand): boolean {
  return !(command.browserPanelId && appKeysSuspended())
}

/**
 * The one window keydown path for app commands, Find among them, matched against the shortcuts
 * registry (S1). The native menu shows the same accelerators and does not register them, so this
 * runs once per press.
 */
export function handleAppKeyDown(event: KeyboardEvent, actions: AppKeyActions): void {
  if (event.defaultPrevented) return
  // An IME composition owns its keys (KF4); an open modal holds every app command but the
  // system's window chords (KF1: ⌘W behind the palette closed the tab underneath).
  if (isImeCompositionKeyEvent(event)) return
  if (appKeysSuspended() && !isSystemWindowChord(event)) return
  if (focusedEditorKeepsChord(event)) return
  const id = appCommandForKeyboardEvent(event)
  if (!id) return
  // A text field keeps ⌘Z (SM12). The menu click calls webContents.undo(); this key does too, by not taking it.
  if ((id === 'edit.undo' || id === 'edit.redo') && isEditableUndoTarget(elementFromTarget(event.target))) return
  if (isPanelFindCommandId(id)) {
    if (actions.runFind(id)) event.preventDefault()
    return
  }
  // Prevented, the key is handled: Chromium never hands it back to the menu bar, so a macOS
  // Services item on the same chord (⇧⌘M, ⇧⌘A, ⇧⌘F) does not also run (KF16). History is not
  // ⇧⌘Y: Make New Sticky Note still fires when the app binds that chord.
  event.preventDefault()
  actions.runAppCommand(id)
}
