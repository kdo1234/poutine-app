import { describe, expect, it } from 'vitest'
import { noteRecordFixture, recordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { queryListRows, upsertReadModelRows } from './index'
import { queryTagSuggestions } from './tagQueries'

function taggedIndex() {
  const index = nodeTestIndex()
  index.indexWorkspace([], [], [], '/vault')
  const db = testReadModelDb(index)
  upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_00000001', name: 'Weed beds', tags: ['garden', 'home'] }), 'task/task_00000001.toml')
  upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_00000002', name: 'Fix tap', tags: ['home'] }), 'task/task_00000002.toml')
  upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_00000003', name: 'Untagged' }), 'task/task_00000003.toml')
  upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_00000001', body: 'Seed list', tags: ['garden', 'gardening'] }), 'note/note_00000001.md')
  upsertReadModelRows(db, 'card', recordFixture('card', { id: 'card_00000001', front: 'Mitosis', tags: ['biology'] }), 'card/card_00000001.md')
  upsertReadModelRows(db, 'card', recordFixture('card', { id: 'card_00000002', front: 'Untagged card' }), 'card/card_00000002.md')
  return db
}

describe('task, note and card tags in the read model', () => {
  it('filters a list to one tag, in any case and with or without its #', () => {
    const db = taggedIndex()
    const ids = (tag: string) => queryListRows(db, { kind: 'task', filters: { tag }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id).sort()
    expect(ids('home')).toEqual(['task_00000001', 'task_00000002'])
    expect(ids('#Garden')).toEqual(['task_00000001'])
    expect(queryListRows(db, { kind: 'note', filters: { tag: 'garden' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['note_00000001'])
  })

  it('finds a card by its tag and not an untagged one', () => {
    const db = taggedIndex()
    const ids = (tag: string) => queryListRows(db, { kind: 'card', filters: { tag }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)
    expect(ids('Biology')).toEqual(['card_00000001'])
    expect(ids('garden')).toEqual([])
    const rows = queryListRows(db, { kind: 'card', page: { limit: 20, offset: 0 } }).rows
    expect(Object.fromEntries(rows.map((row) => [row.id, row.tags]))).toEqual({ card_00000001: ['biology'], card_00000002: [] })
  })

  it('gives each row its sorted tags', () => {
    const db = taggedIndex()
    const rows = queryListRows(db, { kind: 'task', page: { limit: 20, offset: 0 } }).rows
    expect(Object.fromEntries(rows.map((row) => [row.id, row.tags]))).toEqual({
      task_00000001: ['garden', 'home'],
      task_00000002: ['home'],
      task_00000003: [],
    })
  })

  it('suggests the tags in use on tasks, notes and cards by prefix, most used first', () => {
    const db = taggedIndex()
    expect(queryTagSuggestions(db, { prefix: 'gar', limit: 8 })).toEqual([{ tag: 'garden', count: 2 }, { tag: 'gardening', count: 1 }])
    expect(queryTagSuggestions(db, { prefix: '#HO', limit: 8 })).toEqual([{ tag: 'home', count: 2 }])
    expect(queryTagSuggestions(db, { prefix: '', limit: 2 })).toEqual([{ tag: 'garden', count: 2 }, { tag: 'home', count: 2 }])
  })
})
