import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { paperRecordWithCreatedRow } from './paperRowCreation'
import type { PaperRecord } from './types'

function page(overrides: Partial<PaperRecord> = {}): PaperRecord {
  return recordWithDefaults('paper', {
    id: 'paper_1',
    date: '2026-05-31',
    name: 'Planning',
    participants: [],
    rows: [],
    createdAt: '2026-05-31T10:00:00.000Z',
    updatedAt: '2026-05-31T10:00:00.000Z',
    ...overrides,
  })
}

describe('page row object creation', () => {
  it('records created task rows on the page while preserving row height', () => {
    const updated = paperRecordWithCreatedRow(
      page({ rows: [{ rowId: 'row_0', type: 'note', height: 90 }, { rowId: 'row_1', type: 'task', height: 144 }] }),
      {
        rowId: 'row_1',
        rowType: 'task',
        fields: { title: 'Ship page editor', body: 'Finish the grid', assignee: 'person_alex', dueDate: '2026-06-01', urgent: 'true' },
      },
      'task_abc',
      '2026-05-31T10:05:00.000Z',
    )

    expect(updated.rows).toEqual([
      { rowId: 'row_0', type: 'note', height: 90 },
      {
      rowId: 'row_1',
      type: 'task',
      objectId: 'task_abc',
      savedObjectFields: { title: 'Ship page editor', body: 'Finish the grid', assignee: 'person_alex', dueDate: '2026-06-01', urgent: 'true' },
      height: 144,
      title: 'Ship page editor',
      body: 'Finish the grid',
      assigneeId: 'person_alex',
      dueDate: '2026-06-01',
      urgent: true,
      },
    ])
    expect(updated.updatedAt).toBe('2026-05-31T10:05:00.000Z')
  })

  it('records created note rows from extracted text', () => {
    const updated = paperRecordWithCreatedRow(
      page(),
      { rowId: 'row_2', rowType: 'note', fields: { extracted: 'Observed in meeting' } },
      'note_abc',
      '2026-05-31T10:06:00.000Z',
    )

    expect(updated.rows).toEqual([{
      rowId: 'row_2',
      type: 'note',
      objectId: 'note_abc',
      savedObjectFields: { extracted: 'Observed in meeting' },
      height: 88,
      title: 'Observed in meeting',
      body: 'Observed in meeting',
    }])
  })

  it('preserves free-text assignees without storing them as assignee ids', () => {
    const updated = paperRecordWithCreatedRow(
      page({ rows: [{ rowId: 'row_3', type: 'task', height: 96 }] }),
      {
        rowId: 'row_3',
        rowType: 'task',
        fields: { title: 'Follow up', assignee: 'Alex', urgent: 'false' },
      },
      'task_free_text_assignee',
      '2026-05-31T10:07:00.000Z',
    )

    expect(updated.rows[0]).toMatchObject({
      rowId: 'row_3',
      type: 'task',
      objectId: 'task_free_text_assignee',
      savedObjectFields: { title: 'Follow up', assignee: 'Alex', urgent: 'false' },
      title: 'Follow up',
      body: 'Follow up',
    })
    expect(updated.rows[0]).toHaveProperty('assigneeId', undefined)
  })

  it('replaces a stale row object id when the linked object is recreated', () => {
    const updated = paperRecordWithCreatedRow(
      page({ rows: [{ rowId: 'row_4', type: 'task', objectId: 'task_missing', savedObjectFields: { title: 'Old' }, height: 104 }] }),
      {
        rowId: 'row_4',
        rowType: 'task',
        fields: { title: 'Recreated task', body: 'Recreated body', urgent: 'false' },
      },
      'task_recreated',
      '2026-05-31T10:08:00.000Z',
    )

    expect(updated.rows[0]).toEqual({
      rowId: 'row_4',
      type: 'task',
      objectId: 'task_recreated',
      savedObjectFields: { title: 'Recreated task', body: 'Recreated body', urgent: 'false' },
      height: 104,
      title: 'Recreated task',
      body: 'Recreated body',
      assigneeId: undefined,
      dueDate: undefined,
      urgent: false,
    })
  })
})
