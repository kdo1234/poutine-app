import { describe, expect, it } from 'vitest'
import { rowDockContextFixture } from './tests/rowDockContext'
import { cardUiHooks } from './card.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', title: 'Capital?', dueDate: '2026-06-13', suspended: true, pinned: false, archived: false }

describe('card ui hooks', () => {
  it('card row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = cardUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Capital?')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual(['Due 2026-06-13', 'Suspended'])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('card', 'x_1', undefined)
  })

  it('a pinned row shows Pinned', () => {
    const item = cardUiHooks.rowDockItem({ ...row, pinned: true } as never, {}, rowDockContextFixture())
    expect(item.metaItems?.[0]?.label).toBe('Pinned')
  })})

describe('card editorState', () => {
  it('card editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('card', cardUiHooks.editorState, false, { field: 'front', value: 'Edited' })
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})
