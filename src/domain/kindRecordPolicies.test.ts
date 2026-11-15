import { describe, expect, it } from 'vitest'
import { blankFieldValue, clonedFields, combinedRecord, combinedScalar } from './kindRecordPolicies'
import type { NoteRecord, PersonRecord, TaskRecord } from './types'

const base = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', pinned: false, archived: false }
const task = (id: string, patch: Partial<TaskRecord> = {}) => ({ id, name: id, status: 'new', assignees: [], urgent: false, ...base, ...patch }) as TaskRecord
const note = (id: string, patch: Partial<NoteRecord> = {}) => ({ id, body: id, people: [], ...base, ...patch }) as NoteRecord
const person = (id: string, patch: Partial<PersonRecord> = {}) => ({ id, firstName: '', lastName: '', ...base, ...patch }) as PersonRecord

describe('combinedRecord', () => {
  it('first: the first non-empty value, survivor first', () => {
    const merged = combinedRecord('task', task('task_a'), [task('task_a'), task('task_b', { dueDate: '2026-07-01' }), task('task_c', { dueDate: '2026-08-01' })])
    expect(merged.dueDate).toBe('2026-07-01')
    expect(combinedRecord('person', person('person_a'), [person('person_a'), person('person_b', { firstName: 'Bea' })]).firstName).toBe('Bea')
  })
  it('union, any and append', () => {
    const ordered = [task('task_a', { assignees: ['person_b'], urgent: false, sourceQuoteText: 'one' }), task('task_b', { assignees: ['person_a', 'person_b'], urgent: true, sourceQuoteText: 'two' })]
    const merged = combinedRecord('task', ordered[0] as TaskRecord, ordered)
    expect(merged.assignees).toEqual(['person_b', 'person_a'])
    expect(merged.urgent).toBe(true)
    expect(merged.sourceQuoteText).toContain('one')
    expect(merged.sourceQuoteText).toContain('two')
  })
  it('survivor: the field is left to the survivor', () => {
    const ordered = [task('task_a', { name: 'Keep' }), task('task_b', { name: 'Other' })]
    expect(combinedRecord('task', ordered[0] as TaskRecord, ordered).name).toBe('Keep')
  })
  it('whenEmpty = "absent": an empty union leaves the field out', () => {
    const ordered = [task('task_a', { tags: ['x'] }), task('task_b')]
    const merged = combinedRecord('task', ordered[0] as TaskRecord, [task('task_a'), task('task_b')])
    expect(merged).not.toHaveProperty('tags')
    expect(merged).not.toHaveProperty('assigneeTeams')
    expect(combinedRecord('task', ordered[0] as TaskRecord, ordered).tags).toEqual(['x'])
  })
  it('a group stays one set from the first record holding either half of it', () => {
    const ordered = [note('note_a', { sourceChatMessageId: 'msg_x' }), note('note_b', { sourceChatId: 'chat_b', sourceChatMessageId: 'msg_b' })]
    const merged = combinedRecord('note', ordered[0] as NoteRecord, ordered)
    expect([merged.sourceChatId, merged.sourceChatMessageId]).toEqual([undefined, 'msg_x'])
    const second = combinedRecord('task', task('task_a'), [task('task_a'), task('task_b', { sourcePaperRowId: 'row_b' })])
    expect([second.sourcePaperId, second.sourcePaperRowId]).toEqual([undefined, 'row_b'])
  })
})

describe('combinedScalar (no kind field uses every or latest yet)', () => {
  it.each([
    ['every', [true, true], true],
    ['every', [true, false, true], false],
    ['every', [true, undefined], false],
    ['any', [false, undefined, true], true],
    ['any', [false, undefined], false],
    ['latest', ['2026-01-02', '', undefined, '2026-03-01', '2026-02-01'], '2026-03-01'],
    ['latest', ['', undefined], undefined],
    ['first', ['', 'b', 'c'], 'b'],
  ] as const)('%s of %j is %j', (how, values, expected) => {
    expect(combinedScalar(how, values)).toBe(expected)
  })
})

describe('clonedFields', () => {
  it('skips a field with clone = false', () => {
    const source = task('task_a', { recurrence: 'weekly', dueDate: '2026-07-01' })
    const fields = clonedFields('task', source, (_id, _field, fallback) => fallback)
    expect(fields).toMatchObject({ dueDate: '2026-07-01' })
    expect(fields).not.toHaveProperty('recurrence')
  })
})

describe('blankFieldValue', () => {
  const now = new Date('2026-06-06T12:00:00.000Z')
  it('answers defaultFrom, then blank, then the schema default, then by type', () => {
    expect(blankFieldValue('card', 'dueDate', now)).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
    expect(blankFieldValue('paper', 'date', now)).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
    expect(blankFieldValue('routine', 'name', now)).toBe('New routine')
    expect(blankFieldValue('source', 'byteSize', now)).toBe(0)
    expect(blankFieldValue('task', 'status', now)).toBe('new')
    expect(blankFieldValue('task', 'urgent', now)).toBe(false)
    expect(blankFieldValue('task', 'assignees', now)).toEqual([])
    expect(blankFieldValue('task', 'assigneeTeams', now)).toBeUndefined()
    expect(blankFieldValue('task', 'dueDate', now)).toBeUndefined()
  })
})
