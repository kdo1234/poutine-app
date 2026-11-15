import { describe, expect, it } from 'vitest'
import { rowDockContextFixture } from './tests/rowDockContext'
import { reportUiHooks } from './report.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', title: 'Weekly', status: 'ok', generatedAt: '', routineId: '', pinned: false, archived: false }

describe('report ui hooks', () => {
  it('report row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = reportUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Weekly')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual([])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('report', 'x_1', undefined)
  })

  it('a pinned row shows Pinned', () => {
    const item = reportUiHooks.rowDockItem({ ...row, pinned: true } as never, {}, rowDockContextFixture())
    expect(item.metaItems?.[0]?.label).toBe('Pinned')
  })})

describe('report editorState', () => {
  it('report editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('report', reportUiHooks.editorState, false, { field: 'title', value: 'Edited' })
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})
