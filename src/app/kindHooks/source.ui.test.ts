import { describe, expect, it } from 'vitest'
import { rowDockContextFixture } from './tests/rowDockContext'
import { sourceUiHooks } from './source.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', name: 'Spec', pinned: false, archived: false }

describe('source ui hooks', () => {
  it('source row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = sourceUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Spec')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual([])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('source', 'x_1', undefined)
  })
})

describe('source editorState', () => {
  it('source editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('source', sourceUiHooks.editorState, false)
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})
