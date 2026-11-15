// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from './objectCreation'
import { schemaKindEditorState } from './objectEditorState'
import { assembleSavedFields, numberDraftValue, baseDraftFieldsFromSaveFields, cleanupDraftKeysFromSaveFields, readSaveFieldDrafts, saveFieldDraftsChanged, type SaveFieldSpec } from './kindDraftFields'

const fields: SaveFieldSpec[] = [
  { key: 'title', type: 'text', trim: true },
  { key: 'note', type: 'text', whenEmpty: 'absent' },
  { key: 'stamp', type: 'text', whenEmpty: 'keep' },
  { key: 'on', type: 'boolean' },
  { key: 'count', type: 'number' },
  { key: 'labels', type: 'list', items: 'tags', whenEmpty: 'absent' },
  { key: 'extra', type: 'value' },
  { key: 'kept', type: 'text', keepDraftAfterSave: true },
]
const record = { id: 'x', title: 'T', note: 'N', stamp: 'S', on: false, count: 1, labels: ['a'], extra: { a: 1 }, kept: 'K', machine: 'M', updatedAt: 'old' }
const read = (drafts: Record<string, unknown>) => (_key: string, field: string, fallback: unknown) => (field in drafts ? drafts[field] : fallback)
const save = (drafts: Record<string, unknown>) => assembleSavedFields(fields, record, readSaveFieldDrafts(fields, record, read(drafts), 'x'), 'now')

describe('a field list drives the save', () => {
  it('no drafts: the record, stamped', () => expect(save({})).toEqual({ ...record, updatedAt: 'now' }))
  it('a machine field is never read from a draft', () => expect(save({ machine: 'planted' })).toMatchObject({ machine: 'M' }))
  it('trim', () => expect(save({ title: ' x ' })).toMatchObject({ title: 'x' }))
  it('whenEmpty absent', () => expect('note' in save({ note: '' })).toBe(false))
  it('whenEmpty keep', () => expect(save({ stamp: '' })).toMatchObject({ stamp: 'S' }))
  it('a boolean is true only for true', () => expect(save({ on: 'yes' })).toMatchObject({ on: false }))
  it('a value field keeps its object (coerceDraftValue blanked it)', () => expect(save({ extra: { b: 2 } })).toMatchObject({ extra: { b: 2 } }))
  it('tags normalize, and empty leaves the file', () => {
    expect(save({ labels: ['B'] })).toMatchObject({ labels: ['b'] })
    expect('labels' in save({ labels: [] })).toBe(false)
  })
})

describe('a field list drives the change check, the base draft and the clean-up', () => {
  it('no drafts: no change', () => expect(saveFieldDraftsChanged(fields, record, read({}), 'x')).toBe(false))
  it('a machine draft is no change', () => expect(saveFieldDraftsChanged(fields, record, read({ machine: 'planted' }), 'x')).toBe(false))
  it('a user draft is a change', () => expect(saveFieldDraftsChanged(fields, record, read({ title: 'New' }), 'x')).toBe(true))
  it('the base draft', () => expect(baseDraftFieldsFromSaveFields(fields, record)).toMatchObject({ title: 'T', on: false, labels: ['a'] }))
  it('clean-up skips a kept draft', () => expect([...cleanupDraftKeysFromSaveFields(fields)]).toEqual(['title', 'note', 'stamp', 'on', 'count', 'labels', 'extra']))
})

describe('a draft the save would not change reads clean after the save', () => {
  const dirtyFields: SaveFieldSpec[] = [
    { key: 'people', type: 'list', items: 'ids', references: 'person' },
    { key: 'stamp', type: 'text', whenEmpty: 'keep' },
  ]
  const saved = { id: 'x', people: ['person_a'], stamp: 'S', updatedAt: 'old' }
  const dirty = (drafts: Record<string, unknown>) => saveFieldDraftsChanged(dirtyFields, saved, read(drafts), 'x')
  it('a duplicate-id list draft is what the save writes: no change', () => expect(dirty({ people: ['person_a', 'person_a'] })).toBe(false))
  it('a really different id list is a change', () => expect(dirty({ people: ['person_a', 'person_b'] })).toBe(true))
  it('an emptied whenEmpty keep field is kept by the save: no change', () => expect(dirty({ stamp: '' })).toBe(false))
  it('a keep field with a new value is a change', () => expect(dirty({ stamp: 'T' })).toBe(true))
})

describe('numbers in a plain kind (lens-data 11)', () => {
  it.each<[unknown, number | 'empty' | 'invalid']>([
    [7, 7], ['7', 7], [' 7 ', 7], ['-5', -5], ['1.5', 1.5], ['', 'empty'], ['   ', 'empty'], [undefined, 'empty'], [null, 'empty'],
    ['0x10', 'invalid'], ['1e3', 'invalid'], ['abc', 'invalid'], ['1,000', 'invalid'], ['\u0663', 'invalid'], [Number.NaN, 'invalid'], [true, 'invalid'],
  ])('%j reads as %j', (draft, expected) => expect(numberDraftValue(draft)).toBe(expected))
  it('an emptied number leaves the file, and the old value is not kept', () => expect('count' in save({ count: '' })).toBe(false))
  it('a number typed as text saves as a number', () => expect(save({ count: '12' })).toMatchObject({ count: 12 }))
})

describe('a plain kind refuses a draft its save could not write (lens-data 11, 12)', () => {
  const study = createBlankObjectRecord('study', { slug: 'a' } as never)
  const state = (drafts: Record<string, unknown>) => schemaKindEditorState('study', study, [study], read(drafts) as never)
  it('no drafts: valid', () => expect(state({}).valid).toBe(true))
  it('a garbage number', () => expect(state({ listenedSentence: 'abc' }).valid).toBe(false))
  it('an emptied number', () => expect(state({ listenedSentence: '' }).valid).toBe(true))
  it.each(['2026-01-01', '2026-02-30T10:00:00Z', '2026-01-01T10:00:00'])('a date-time the save refuses: %s', (text) => expect(state({ startedAt: text }).valid).toBe(false))
  it('a real date-time', () => expect(state({ startedAt: '2026-01-01T10:00:00Z' }).valid).toBe(true))
  it('an emptied date-time', () => expect(state({ startedAt: '' }).valid).toBe(true))
})
