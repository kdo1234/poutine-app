// @vitest-environment node
import { shownAppError } from '../test/shownAppError'
import { describe, expect, it } from 'vitest'
import { createNote } from '../domain/markdown'
import type { NoteRecord } from '../domain/types'
import { noteEditorError, noteRemovedElsewhereMessage, notePanelEditable, notePanelSource } from './notePanelSource'

const note: NoteRecord = { ...createNote('Kept', 'Kept body'), id: 'note_kept1234' }
const loaded = { status: 'loaded' as const, object: note, path: 'note/note_kept1234.md', fromCache: false }

describe('note panel source (READ-2, READ-3: unknown is not absent)', () => {
  it('an unknown note (the persisted-id set failed or lags) is loaded from its file, never shown as a blank editable note', () => {
    expect(notePanelSource({ persisted: false, createdHere: false, lazy: { status: 'idle' } })).toEqual({ status: 'loading', loadFile: true })
    expect(notePanelSource({ persisted: false, createdHere: false, lazy: { status: 'loading' } })).toEqual({ status: 'loading', loadFile: true })
    expect(notePanelSource({ persisted: false, createdHere: false, lazy: loaded })).toEqual({ status: 'file', loadFile: true })
  })

  it('an unknown note whose file can\'t be read is unavailable, not a new note', () => {
    expect(notePanelSource({ persisted: false, createdHere: false, lazy: { status: 'error', path: 'note/x.md', error: 'EACCES' } }))
      .toEqual({ status: 'unavailable', loadFile: true, error: 'EACCES' })
  })

  it('a note is new only when this window created it or its file confirms it does not exist', () => {
    expect(notePanelSource({ persisted: false, createdHere: true, lazy: { status: 'idle' } })).toEqual({ status: 'new', loadFile: false })
    expect(notePanelSource({ persisted: false, createdHere: false, lazy: { status: 'missing', path: 'note/x.md', error: 'missing' } })).toEqual({ status: 'new', loadFile: true })
  })

  it('a persisted note is editable once loaded; missing or unreadable is unavailable', () => {
    expect(notePanelSource({ persisted: true, createdHere: false, lazy: { status: 'loading' } })).toEqual({ status: 'loading', loadFile: true })
    expect(notePanelSource({ persisted: true, createdHere: false, lazy: loaded })).toEqual({ status: 'file', loadFile: true })
    expect(notePanelSource({ persisted: true, createdHere: false, lazy: { status: 'missing', path: 'note/x.md', error: 'gone' } })).toEqual({ status: 'unavailable', loadFile: true, error: 'gone' })
  })

  it('a note the panel showed from its file, then gone (deleted or renamed elsewhere), is removed: not editable, even with a draft (FR6, FR7)', () => {
    const missing = { status: 'missing' as const, path: 'note/x.md', error: 'gone' }
    for (const createdHere of [false, true]) {
      const source = notePanelSource({ persisted: false, createdHere, shownFromFile: true, lazy: missing })
      expect(source).toEqual({ status: 'removed', loadFile: true, error: noteRemovedElsewhereMessage })
      expect(notePanelEditable(source)).toBe(false)
    }
    expect(notePanelSource({ persisted: false, createdHere: true, shownFromFile: true, lazy: loaded })).toEqual({ status: 'file', loadFile: true })
  })

  it('files an editor error under the note\'s own file (NF1)', () => {
    expect(noteEditorError('note_kept1234', 'Parsing failed')).toEqual(shownAppError({ path: 'note/note_kept1234.md', message: 'Parsing failed' }))
  })
})
