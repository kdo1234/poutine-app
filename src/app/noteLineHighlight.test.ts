import { describe, expect, it } from 'vitest'
import { consumeNoteOpenLine, noteBodyLineHighlight, notePanelHighlightLine, panelWithOpenHighlight, passNoteOpenLine } from './noteLineHighlight'

describe('noteBodyLineHighlight', () => {
  it('keeps one rich-text line and skips plain text and source', () => {
    expect(noteBodyLineHighlight({ lineIndex: 0, plainText: false, source: false })).toBe(0)
    expect(noteBodyLineHighlight({ lineIndex: 4, plainText: false, source: false })).toBe(4)
    expect(noteBodyLineHighlight({ lineIndex: 4, plainText: true, source: false })).toBeUndefined()
    expect(noteBodyLineHighlight({ lineIndex: 4, plainText: false, source: true })).toBeUndefined()
    expect(noteBodyLineHighlight({ lineIndex: undefined, plainText: false, source: false })).toBeUndefined()
    expect(noteBodyLineHighlight({ lineIndex: -1, plainText: false, source: false })).toBeUndefined()
    expect(noteBodyLineHighlight({ lineIndex: 1.5, plainText: false, source: false })).toBeUndefined()
  })

  it('gives the open owner the line once, for that note only', () => {
    passNoteOpenLine('note_alpha', 2)
    expect(consumeNoteOpenLine('note_other')).toBeUndefined()
    passNoteOpenLine('note_alpha', 2)
    expect(consumeNoteOpenLine('note_alpha')).toBe(2)
    expect(consumeNoteOpenLine('note_alpha')).toBeUndefined()
    expect(notePanelHighlightLine({})).toBeUndefined()
    expect(notePanelHighlightLine({ highlightLine: 0 })).toBe(0)
    expect(notePanelHighlightLine({ highlightLine: -1 })).toBeUndefined()
  })

  it('copies the line onto a reused panel and clears it on a later open', () => {
    const kept = { id: 'note:a' }
    expect(panelWithOpenHighlight(kept, {})).toBe(kept)
    const marked = panelWithOpenHighlight(kept, { highlightLine: 0 })
    expect(marked).toEqual({ id: 'note:a', highlightLine: 0 })
    expect(panelWithOpenHighlight(marked, { highlightLine: 0 })).toBe(marked)
    expect(panelWithOpenHighlight(marked, {})).toEqual({ id: 'note:a' })
    expect('highlightLine' in panelWithOpenHighlight(marked, {})).toBe(false)
  })
})
