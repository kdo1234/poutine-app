

/** The inline editor of a linked object: closed, editing (with its failure text) or saving. Cancel while saving closes it, so a late save result is ignored. */
export type LinkedObjectEditorState =
  | { kind: 'closed' }
  | { kind: 'editing'; draft: string; error: string }
  | { kind: 'saving'; draft: string }

export type LinkedObjectEditorEvent =
  | { type: 'open'; text: string }
  | { type: 'draft'; text: string }
  | { type: 'cancel' }
  | { type: 'saveStarted' }
  | { type: 'saved' }
  | { type: 'saveFailed'; message: string }

export const CLOSED_LINKED_OBJECT_EDITOR: LinkedObjectEditorState = { kind: 'closed' }

export function linkedObjectEditorReducer(state: LinkedObjectEditorState, event: LinkedObjectEditorEvent): LinkedObjectEditorState {
  switch (event.type) {
    case 'open': return { kind: 'editing', draft: event.text, error: '' }
    case 'draft': return state.kind === 'editing' ? { ...state, draft: event.text } : state
    case 'cancel': return CLOSED_LINKED_OBJECT_EDITOR
    case 'saveStarted': return state.kind === 'editing' ? { kind: 'saving', draft: state.draft } : state
    case 'saved': return state.kind === 'saving' ? CLOSED_LINKED_OBJECT_EDITOR : state
    case 'saveFailed': return state.kind === 'saving' ? { kind: 'editing', draft: state.draft, error: event.message } : state
  }
}
