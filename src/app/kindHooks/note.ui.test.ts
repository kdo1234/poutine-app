import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { relatedControlsFor } from '../../domain/objectListConfig'
import type { RelatedFilterControlContext } from './kindHooks'
import { rowDockContextFixture } from './tests/rowDockContext'
import { noteUiHooks } from './note.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', title: 'Hello', excerpt: '', pinned: false, archived: false }

describe('note ui hooks', () => {
  it('note row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = noteUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Hello')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual([])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('note', 'x_1', undefined)
  })
})

describe('note editorState', () => {
  it('note editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('note', noteUiHooks.editorState, false, { field: 'body', value: 'Edited' })
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })

  it('naturalSearch declares its pattern', () => {
    const spec = noteUiHooks.naturalSearch()
    expect(spec.priority).toBe(2)
    expect(spec.pattern.test('notes')).toBe(true)
  })

  it('relatedFilterControls renders', () => {
    const ctx: RelatedFilterControlContext = {
      relatedControls: relatedControlsFor('person', 'note'),
      relatedRecord: undefined,
      relatedParentId: undefined,
      updateRelated: () => undefined,
      taskListProjectOptions: [], taskListAssigneeOptions: [], listPersonOptions: [], listProjectOptions: [], listTaskOptions: [], listTranscriptOptions: [],
      projectSelectLabel: (id) => id, personLabel: (id) => id, taskSelectLabel: (id) => id, transcriptSelectLabel: (id) => id, taskListProjectLabel: (id) => id,
    }
    const html = renderToStaticMarkup(noteUiHooks.relatedFilterControls(ctx))
    expect(html).toContain('aria-label="Related note list filters"')
    expect(html).toContain('Related note archive filter')
  })
})

describe('note dockRowDrag', () => {
  it('a note row drags only inside a task, among its notes', () => {
    const dragDrop = { beginNoteRowDrag: vi.fn(), dragNoteOverNote: vi.fn() }
    expect(noteUiHooks.dockRowDrag({ id: 'n1', title: 'N' } as never, true, { dragDrop: dragDrop as never })).toBeUndefined()
    const drag = noteUiHooks.dockRowDrag({ id: 'n1', title: 'N', reorderTaskId: 't1' } as never, true, { dragDrop: dragDrop as never })
    drag?.over({} as never)
    expect(dragDrop.dragNoteOverNote).toHaveBeenCalledWith({}, 'n1', 't1')
  })
})

describe('note unsavedAutosaveReady (NF4)', () => {
  const context = (draft: Record<string, unknown> | undefined) => ({
    objectFieldDraftsRef: { current: { note_a: draft } },
    openedNoteReferencesRef: { current: new Map<string, string>() },
    recordingStartedTranscriptIds: new Set<string>(),
  })
  it('waits for a body, or a change to the references it opened with', () => {
    const ctx = context({ body: '', project: 'project_a' })
    expect(noteUiHooks.unsavedAutosaveReady('note_a', ctx)).toBe(false)
    ctx.objectFieldDraftsRef.current = { note_a: { body: 'Text', project: 'project_a' } }
    expect(noteUiHooks.unsavedAutosaveReady('note_a', ctx)).toBe(true)
    ctx.objectFieldDraftsRef.current = { note_a: { body: '', project: 'project_b' } }
    expect(noteUiHooks.unsavedAutosaveReady('note_a', ctx)).toBe(true)
  })
  it('is held back on save-all', () => {
    expect(noteUiHooks.heldBackOnSaveAll()).toBe(true)
  })
})
