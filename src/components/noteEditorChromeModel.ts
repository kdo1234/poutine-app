import { noteToolbarLayout, type MarkdownCommandId, type NoteToolbarSurface } from './MarkdownBodyEditorModel'

/**
 * Pure model of the keyboard pill and bottom bar (N1; docs/ui-component-strategy.md "Note
 * Editor Toolbar"): which of the shared toolbar layouts shows, Promote to task in a checklist
 * item, and where the pill sits above the keyboard.
 */

export type NoteChromeSurface = Extract<NoteToolbarSurface, 'pill' | 'pill-table' | 'pill-source' | 'bottom'>

/**
 * A pill or bottom bar's button groups. Promote to task shows only while the caret is in a
 * checklist item (TIN3: the hover button needs a mouse); on the bottom bar it follows Checklist.
 */
export function noteChromeGroups(surface: NoteChromeSurface, inChecklist: boolean): MarkdownCommandId[][] {
  return noteToolbarLayout[surface].map((group) => group.flatMap((id): MarkdownCommandId[] => {
    if (id === 'promote-task') return inChecklist ? [id] : []
    if (id === 'check-list' && surface === 'bottom' && inChecklist) return [id, 'promote-task']
    return [id]
  }))
}

export type NoteKeyboardToolbarGeometry = {
  /** Layout viewport height (`window.innerHeight`). */
  layoutHeight: number
  /** Keyboard height reported by the native keyboard plugin (0 when hidden). */
  keyboardHeight: number
  /** `window.visualViewport`, when available. */
  viewport?: { height: number; offsetTop: number } | null
}

/**
 * Distance from the layout viewport's bottom edge to the top of the keyboard:
 * where the pill's bottom edge goes. Uses whichever of the native plugin and
 * the visual viewport reports the taller keyboard, so the pill never ends up
 * under the keyboard when the page scrolls inside the visual viewport.
 */
export function noteKeyboardToolbarBottom({ layoutHeight, keyboardHeight, viewport }: NoteKeyboardToolbarGeometry): number {
  const fromViewport = viewport ? layoutHeight - viewport.height - viewport.offsetTop : 0
  return Math.max(0, Math.round(keyboardHeight), Math.round(fromViewport))
}
