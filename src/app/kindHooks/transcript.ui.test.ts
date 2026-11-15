import { describe, expect, it } from 'vitest'
import { rowDockContextFixture } from './tests/rowDockContext'
import { transcriptUiHooks } from './transcript.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', name: 'Standup', title: '', excerpt: '', date: '2026-06-12', participants: [], pinned: false, archived: false }

describe('transcript ui hooks', () => {
  it('transcript row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = transcriptUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Standup')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual(['Fri, Jun 12, 26'])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('transcript', 'x_1', undefined)
  })
})

describe('transcript editorState', () => {
  it('transcript editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('transcript', transcriptUiHooks.editorState, false)
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})

describe('transcript unsavedAutosaveReady', () => {
  it('is ready once its recording has started', () => {
    const ctx = { objectFieldDraftsRef: { current: {} }, openedNoteReferencesRef: { current: new Map<string, string>() }, recordingStartedTranscriptIds: new Set(['transcript_a']) }
    expect(transcriptUiHooks.unsavedAutosaveReady('transcript_a', ctx)).toBe(true)
    expect(transcriptUiHooks.unsavedAutosaveReady('transcript_b', ctx)).toBe(false)
  })
})
