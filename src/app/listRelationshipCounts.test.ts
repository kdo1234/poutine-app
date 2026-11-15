import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { PaperRecord } from '../domain/types'
import { listPaperRecordPreviewRelationshipCounts } from './listRelationshipCounts'

describe('listRelationshipCounts', () => {
  it('projects paper record preview relationship counts from linked rows', () => {
    const record = recordWithDefaults('paper', {
      id: 'paper_1',
      name: 'Paper',
      participants: ['person_1', 'person_2'],
      rows: [
        { rowId: 'task_row', type: 'task', objectId: 'task_1', height: 80 },
        { rowId: 'task_without_object', type: 'task', height: 80 },
        { rowId: 'task_with_note_object', type: 'task', objectId: 'note_wrong', height: 80 },
        { rowId: 'note_row', type: 'note', objectId: 'note_1', height: 80 },
        { rowId: 'note_without_object', type: 'note', height: 80 },
        { rowId: 'note_with_task_object', type: 'note', objectId: 'task_wrong', height: 80 },
      ],
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      pinned: false,
      archived: false,
    }) satisfies PaperRecord

    expect(listPaperRecordPreviewRelationshipCounts(record)).toEqual({
      tasks: 1,
      notes: 1,
      participants: 2,
    })
  })
})
