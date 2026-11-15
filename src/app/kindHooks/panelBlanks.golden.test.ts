import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNote, createTask } from '../../domain/markdown'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { recordWithDefaults } from '../../domain/newRecord'
import { createBlankSourceRecord } from '../../domain/sourceCreation'
import { createBlankCardRecord } from '../../domain/cards'
import { createBlankReportRecord, createBlankRoutineRecord } from '../../domain/routineCreation'
import { localDateKey } from '../uiText'

// E8: the blanks a panel falls back to equal the old hand-built ones, field by field, at a frozen time.
describe('panel blanks', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-03T10:00:00.000Z')) })
  afterEach(() => { vi.useRealTimers() })

  it('a blank task equals createTask', () => {
    expect(createBlankObjectRecord('task', { id: 'x' })).toEqual(createTask('', { id: 'x' }))
  })
  it('a blank note equals createNote', () => {
    expect(createBlankObjectRecord('note', { id: 'x' })).toEqual({ ...createNote('', ''), id: 'x' })
  })
  it('a blank paper equals the old recordWithDefaults', () => {
    const now = new Date().toISOString()
    const old = recordWithDefaults('paper', { id: 'x', date: localDateKey(), name: '', participants: [], rows: [], createdAt: now, updatedAt: now })
    expect(createBlankObjectRecord('paper', { id: 'x' })).toEqual(old)
  })
  it.each([
    ['source', createBlankSourceRecord],
    ['routine', createBlankRoutineRecord],
    ['report', createBlankReportRecord],
    ['card', createBlankCardRecord],
  ] as const)('a blank %s equals its old creator', (kind, old) => {
    expect(createBlankObjectRecord(kind, { id: 'x' })).toEqual(old({ id: 'x' }))
  })
})
