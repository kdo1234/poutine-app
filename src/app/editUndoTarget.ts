import { isObjectKind, objectKindDisplayName } from '../domain/objectKindConfig'
import type { DeleteOperationEntry } from './objectDeleteOperation'
import type { ObjectKind } from '../domain/types'
import type { EditUndoMenuState } from '../platform/platformApiTypes'

/** Editors and fields whose Undo is the text undo, not the delete stack (SM12). */
const editableUndoSelector = '.cm-editor, .markdown-body-content, .mdxeditor-root-contenteditable'

const nonEditingInputTypes = ['button', 'checkbox', 'radio', 'file', 'submit', 'reset', 'range', 'color', 'hidden']

/** True when `element` is a text field or an editor. A button, the page, and a read-only field are not. */
export function isEditableUndoTarget(element: Element | null): boolean {
  if (!element) return false
  if (element.closest(editableUndoSelector)) return true
  if (element instanceof HTMLElement && element.isContentEditable) return true
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled
  if (element instanceof HTMLInputElement) {
    if (nonEditingInputTypes.includes(element.type) || element.disabled || element.readOnly) return false
    return true
  }
  return false
}

/** The same check, run in a focused webContents (the menu click has no DOM event). */
export const editableFocusScript = `(() => {
  const el = document.activeElement
  if (!el || el === document.body || el === document.documentElement) return false
  if (el.closest && el.closest(${JSON.stringify(editableUndoSelector)})) return true
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA') return !el.readOnly && !el.disabled
  if (tag === 'INPUT') {
    const type = String(el.type || '').toLowerCase()
    if (${JSON.stringify(nonEditingInputTypes)}.includes(type)) return false
    return !el.readOnly && !el.disabled
  }
  return false
})()`

/** Edit ▸ Undo's label for a delete: "Undo Delete Task". "Undo" when the stack is empty. */
export function deleteUndoMenuLabel(kind: ObjectKind | undefined): string {
  return kind ? `Undo Delete ${objectKindDisplayName(kind)}` : 'Undo'
}

/** What the Edit menu shows. A focused text field keeps the plain Undo and Redo labels. */
export function editUndoMenuStateFor(entries: readonly DeleteOperationEntry[], active: Element | null): EditUndoMenuState {
  const top = entries[0]
  const count = top?.manifest.members.length ?? 0
  const kind = top?.manifest.members[0]?.kind
  return {
    editableFocused: isEditableUndoTarget(active),
    undoLabel: count > 1 ? `Undo delete ${count} items` : deleteUndoMenuLabel(kind && isObjectKind(kind) ? kind : undefined),
    redoLabel: 'Redo',
    canUndo: entries.length > 0,
    canRedo: false,
  }
}

export function editUndoItemLabel(which: 'undo' | 'redo', state: EditUndoMenuState): string {
  if (state.editableFocused) return which === 'undo' ? 'Undo' : 'Redo'
  return which === 'undo' ? state.undoLabel : state.redoLabel
}
