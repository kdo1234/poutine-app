import { describe, expect, it, vi } from 'vitest'
import { editUndoMenuItemLabel, readEditUndoMenuState, replaceEditUndoMenuState, runEditUndoFromMenu, type EditableWebContents } from './editUndoMenu'

function contents(result: unknown, destroyed = false) {
  const undo = vi.fn()
  const redo = vi.fn()
  const executeJavaScript = vi.fn(async () => result)
  const focused: EditableWebContents = {
    isDestroyed: () => destroyed,
    executeJavaScript,
    undo,
    redo,
  }
  return { focused, undo, redo, executeJavaScript }
}

describe('edit undo menu (SM12)', () => {
  it('refuses a menu report that is not the state shape and keeps a short label', () => {
    expect(readEditUndoMenuState(null)).toBeNull()
    expect(readEditUndoMenuState({ editableFocused: true, canUndo: false, canRedo: false })).toBeNull()
    expect(readEditUndoMenuState({
      editableFocused: false,
      undoLabel: 'Undo Delete Task\nextra',
      redoLabel: 'Redo',
      canUndo: true,
      canRedo: false,
    })?.undoLabel).toBe('Undo Delete Task extra')
  })

  it('calls webContents undo when an editable is focused, and the delete stack otherwise', async () => {
    const editing = contents(true)
    const send = vi.fn()
    await expect(runEditUndoFromMenu({ which: 'undo', focused: editing.focused, send })).resolves.toBe('editing')
    expect(editing.undo).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()

    const page = contents(false)
    await expect(runEditUndoFromMenu({ which: 'redo', focused: page.focused, send })).resolves.toBe('stack')
    expect(page.redo).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps the page undo when focus cannot be read, and ignores a destroyed contents', async () => {
    const broken = contents(false)
    broken.executeJavaScript.mockRejectedValue(new Error('no'))
    const send = vi.fn()
    await runEditUndoFromMenu({ which: 'undo', focused: broken.focused, send })
    expect(broken.undo).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()

    const gone = contents(true, true)
    await expect(runEditUndoFromMenu({ which: 'undo', focused: gone.focused, send })).resolves.toBe('stack')
    expect(gone.undo).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('shows Undo while typing and Undo Delete Task when the stack is the action', () => {
    const stack = {
      editableFocused: false,
      undoLabel: 'Undo Delete Task',
      redoLabel: 'Redo',
      canUndo: true,
      canRedo: false,
    }
    const typing = { ...stack, editableFocused: true }
    expect(replaceEditUndoMenuState(stack)).toBe(true)
    expect(editUndoMenuItemLabel('undo')).toBe('Undo Delete Task')
    expect(replaceEditUndoMenuState(typing)).toBe(true)
    expect(editUndoMenuItemLabel('undo')).toBe('Undo')
    expect(editUndoMenuItemLabel('redo')).toBe('Redo')
    expect(replaceEditUndoMenuState(typing)).toBe(false)
  })
})
