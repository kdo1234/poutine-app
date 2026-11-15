import { describe, expect, it } from 'vitest'
import type { DeleteOperationEntry } from './objectDeleteOperation'
import { deleteUndoMenuLabel, editUndoMenuStateFor, isEditableUndoTarget } from './editUndoTarget'

const entryOf = (kind: string, count = 1): DeleteOperationEntry => ({
  trashDir: '.poutine/delete-undo/1-op',
  manifest: { opId: 'op', deletedAt: '2026-11-02T00:00:00.000Z', title: 'Deleted', members: Array.from({ length: count }, (_, index) => ({ kind, id: `id_${index}`, title: `Item ${index}`, files: [], assets: [] })) },
})

describe('edit undo target (SM12)', () => {
  it('treats a text field and an editor as text undo, and a button or the page as the delete stack', () => {
    const input = document.createElement('input')
    const area = document.createElement('textarea')
    const button = document.createElement('button')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const readOnly = document.createElement('input')
    readOnly.readOnly = true
    const editor = document.createElement('div')
    editor.className = 'cm-editor'
    const line = document.createElement('div')
    editor.append(line)
    const note = document.createElement('div')
    note.className = 'markdown-body-content'
    note.contentEditable = 'true'
    document.body.append(input, area, button, checkbox, readOnly, editor, note)

    expect(isEditableUndoTarget(input)).toBe(true)
    expect(isEditableUndoTarget(area)).toBe(true)
    expect(isEditableUndoTarget(line)).toBe(true)
    expect(isEditableUndoTarget(note)).toBe(true)
    expect(isEditableUndoTarget(button)).toBe(false)
    expect(isEditableUndoTarget(checkbox)).toBe(false)
    expect(isEditableUndoTarget(readOnly)).toBe(false)
    expect(isEditableUndoTarget(document.body)).toBe(false)
    expect(isEditableUndoTarget(null)).toBe(false)
  })

  it('labels the delete stack by kind and keeps Undo when a text field is focused', () => {
    expect(deleteUndoMenuLabel('task')).toBe('Undo Delete Task')
    expect(deleteUndoMenuLabel(undefined)).toBe('Undo')
    const input = document.createElement('input')
    document.body.append(input)
    expect(editUndoMenuStateFor([entryOf('task')], input)).toMatchObject({
      editableFocused: true,
      undoLabel: 'Undo Delete Task',
      canUndo: true,
      canRedo: false,
    })
    expect(editUndoMenuStateFor([entryOf('note')], document.body)).toMatchObject({
      editableFocused: false,
      undoLabel: 'Undo Delete Note',
    })
    expect(editUndoMenuStateFor([entryOf('task', 3)], document.body)).toMatchObject({
      undoLabel: 'Undo delete 3 items',
    })
    expect(editUndoMenuStateFor([entryOf('chat')], document.body).undoLabel).toBe('Undo')
    expect(editUndoMenuStateFor([], document.body).canUndo).toBe(false)
  })
})
