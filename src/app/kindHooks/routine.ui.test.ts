import { describe, expect, it } from 'vitest'
import { rowDockContextFixture } from './tests/rowDockContext'
import { routineUiHooks } from './routine.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', name: 'Daily', cron: '0 9 * * *', enabled: false, pinned: false, archived: false }

describe('routine ui hooks', () => {
  it('routine row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = routineUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Daily')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual(['0 9 * * *', 'Disabled'])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('routine', 'x_1', undefined)
  })

  it('a pinned row shows Pinned', () => {
    const item = routineUiHooks.rowDockItem({ ...row, pinned: true } as never, {}, rowDockContextFixture())
    expect(item.metaItems?.[0]?.label).toBe('Pinned')
  })})

describe('routine editorState', () => {
  it('routine editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('routine', routineUiHooks.editorState, false)
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})
