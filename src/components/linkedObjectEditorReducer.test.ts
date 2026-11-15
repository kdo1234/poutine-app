import { describe, expect, it } from 'vitest'
import { CLOSED_LINKED_OBJECT_EDITOR, linkedObjectEditorReducer, type LinkedObjectEditorState } from './linkedObjectEditorReducer'

describe('linkedObjectEditorReducer', () => {
  it('walks open, draft, save, fail, save, saved', () => {
    let state: LinkedObjectEditorState = linkedObjectEditorReducer(CLOSED_LINKED_OBJECT_EDITOR, { type: 'open', text: 'a' })
    expect(state).toEqual({ kind: 'editing', draft: 'a', error: '' })
    state = linkedObjectEditorReducer(state, { type: 'draft', text: 'ab' })
    state = linkedObjectEditorReducer(state, { type: 'saveStarted' })
    expect(state).toEqual({ kind: 'saving', draft: 'ab' })
    state = linkedObjectEditorReducer(state, { type: 'saveFailed', message: 'nope' })
    expect(state).toEqual({ kind: 'editing', draft: 'ab', error: 'nope' })
    state = linkedObjectEditorReducer(state, { type: 'saveStarted' })
    expect(linkedObjectEditorReducer(state, { type: 'saved' })).toBe(CLOSED_LINKED_OBJECT_EDITOR)
  })

  it('ignores a late save result after cancel and a draft while closed', () => {
    const saving: LinkedObjectEditorState = { kind: 'saving', draft: 'x' }
    const closed = linkedObjectEditorReducer(saving, { type: 'cancel' })
    expect(closed).toBe(CLOSED_LINKED_OBJECT_EDITOR)
    expect(linkedObjectEditorReducer(closed, { type: 'saved' })).toBe(closed)
    expect(linkedObjectEditorReducer(closed, { type: 'saveFailed', message: 'late' })).toBe(closed)
    expect(linkedObjectEditorReducer(closed, { type: 'draft', text: 'y' })).toBe(closed)
  })
})
