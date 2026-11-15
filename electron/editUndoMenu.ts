import { editableFocusScript, editUndoItemLabel } from '../src/app/editUndoTarget'
import type { EditUndoMenuState } from '../src/platform/platformApiTypes'

export type EditableWebContents = {
  isDestroyed(): boolean
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
  undo(): void
  redo(): void
}

const empty: EditUndoMenuState = {
  editableFocused: false,
  undoLabel: 'Undo',
  redoLabel: 'Redo',
  canUndo: false,
  canRedo: false,
}

let current = empty

/** False when `next` is the state the menu already shows. */
export function replaceEditUndoMenuState(next: EditUndoMenuState): boolean {
  if (
    current.editableFocused === next.editableFocused
    && current.undoLabel === next.undoLabel
    && current.redoLabel === next.redoLabel
    && current.canUndo === next.canUndo
    && current.canRedo === next.canRedo
  ) return false
  current = next
  return true
}

function menuLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const cleaned = value.replace(/[\r\n]/g, ' ').trim().slice(0, 80)
  return cleaned || fallback
}

/** The renderer's menu report, or null when it is not that shape. */
export function readEditUndoMenuState(value: unknown): EditUndoMenuState | null {
  if (!value || typeof value !== 'object') return null
  const state = value as Record<string, unknown>
  if (typeof state.editableFocused !== 'boolean' || typeof state.canUndo !== 'boolean' || typeof state.canRedo !== 'boolean') return null
  if (typeof state.undoLabel !== 'string' || typeof state.redoLabel !== 'string') return null
  return {
    editableFocused: state.editableFocused,
    undoLabel: menuLabel(state.undoLabel, 'Undo'),
    redoLabel: menuLabel(state.redoLabel, 'Redo'),
    canUndo: state.canUndo,
    canRedo: state.canRedo,
  }
}

export function editUndoMenuItemLabel(which: 'undo' | 'redo'): string {
  return editUndoItemLabel(which, current)
}

/**
 * Edit ▸ Undo/Redo (SM12). A focused text field uses `webContents.undo()` / `redo()`.
 * Anything else goes to the delete stack. A page whose focus can't be read keeps its own undo.
 */
export async function runEditUndoFromMenu(deps: {
  which: 'undo' | 'redo'
  focused: EditableWebContents | null
  send: () => void
}): Promise<'editing' | 'stack'> {
  const focused = deps.focused
  if (focused && !focused.isDestroyed()) {
    let editable: boolean
    try {
      editable = await focused.executeJavaScript(editableFocusScript, true) === true
    } catch {
      editable = true
    }
    if (editable) {
      if (deps.which === 'undo') focused.undo()
      else focused.redo()
      return 'editing'
    }
  }
  deps.send()
  return 'stack'
}
