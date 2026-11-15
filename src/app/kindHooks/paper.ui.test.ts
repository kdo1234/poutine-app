import { describe, expect, it } from 'vitest'
import { rowDockContextFixture } from './tests/rowDockContext'
import { paperUiHooks } from './paper.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', name: 'Draft', date: '2026-06-12', participants: [], pinned: false, archived: false }

describe('paper ui hooks', () => {
  it('paper row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = paperUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Fri, Jun 12, 26 · Draft')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual(['Fri, Jun 12, 26'])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('paper', 'x_1', undefined)
  })
})

describe('paper editorState', () => {
  it('paper editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('paper', paperUiHooks.editorState, false)
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})
