import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import {
  noteRecordWithPaperRowSource,
  paperRecordClearingObjectLink,
  savedObjectFieldsForPaperRow,
  taskRecordWithPaperRowSource,
} from './paperSourceLinks'
import type { NoteRecord, PaperRecord, PaperRow, TaskRecord } from './types'
import { at } from '../test/at';

const now = '2026-06-06T10:00:00.000Z'

function page(overrides: Partial<PaperRecord> = {}): PaperRecord {
  return recordWithDefaults('paper', {
    id: 'paper_1',
    name: 'Planning',
    projectId: 'project_1',
    participants: ['person_alex'],
    rows: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_1',
    name: 'Old task',
    status: 'new',
    assignees: [],
    urgent: false,
    createdAt: now,
    updatedAt: now,
    pinned: false,
    ...overrides,
  })
}

function note(overrides: Partial<NoteRecord> = {}): NoteRecord {
  return recordWithDefaults('note', {
    id: 'note_1',
    body: 'Old note',
    people: [],
    createdAt: now,
    updatedAt: now,
    pinned: false,
    ...overrides,
  })
}

describe('page source links', () => {
  it('derives durable saved object fields from a task row', () => {
    expect(savedObjectFieldsForPaperRow({
      type: 'task',
      title: 'Call vendor',
      body: 'Ask about security',
      assigneeId: 'person_alex',
      dueDate: '2026-06-08',
      urgent: true,
    })).toEqual({
      title: 'Call vendor',
      body: 'Ask about security',
      assignee: 'person_alex',
      dueDate: '2026-06-08',
      urgent: 'true',
    })
  })

  it('updates a linked task from a page row and stamps the source backlink', () => {
    const row: PaperRow = {
      rowId: 'row_3',
      type: 'task',
      objectId: 'task_1',
      height: 88,
      title: 'Updated task',
      assigneeId: 'person_alex',
      dueDate: '2026-06-09',
      urgent: true,
    }

    expect(taskRecordWithPaperRowSource(task(), page(), row, '2026-06-06T11:00:00.000Z')).toMatchObject({
      id: 'task_1',
      name: 'Updated task',
      assignees: ['person_alex'],
      dueDate: '2026-06-09',
      urgent: true,
      projectId: 'project_1',
      sourcePaperId: 'paper_1',
      sourcePaperRowId: 'row_3',
      updatedAt: '2026-06-06T11:00:00.000Z',
    })
  })

  it('updates a linked note from a page row and stamps the source backlink', () => {
    const row: PaperRow = {
      rowId: 'row_4',
      type: 'note',
      objectId: 'note_1',
      height: 88,
      body: 'Updated note',
    }

    expect(noteRecordWithPaperRowSource(note(), page(), row, '2026-06-06T11:00:00.000Z')).toMatchObject({
      id: 'note_1',
      body: 'Updated note',
      people: ['person_alex'],
      projectId: 'project_1',
      sourcePaperId: 'paper_1',
      sourcePaperRowId: 'row_4',
      updatedAt: '2026-06-06T11:00:00.000Z',
    })
  })

  it('clears deleted object links while preserving row content for relinking', () => {
    const original = page({
      rows: [
        { rowId: 'row_1', type: 'task', objectId: 'task_1', height: 88, title: 'Keep source text' },
        { rowId: 'row_2', type: 'note', objectId: 'note_1', height: 88, body: 'Other row' },
      ],
    })

    const updated = paperRecordClearingObjectLink(original, 'task', 'task_1', '2026-06-06T12:00:00.000Z')

    expect(updated.rows[0]).toEqual({
      rowId: 'row_1',
      type: 'task',
      height: 88,
      title: 'Keep source text',
    })
    expect(at(updated.rows, 1).objectId).toBe('note_1')
    expect(updated.updatedAt).toBe('2026-06-06T12:00:00.000Z')
  })

  it('materializes freeform-projected rows identically to grid rows (zero-diff)', () => {
    // A freeform region group projects to a PaperRow whose rowId is the
    // region groupId; everything else matches the grid row shape, so the
    // task/note patch owners must produce identical results for identical
    // field values regardless of which layout produced the row.
    const fields = {
      type: 'task' as const,
      height: 88,
      title: 'Ship freeform paper',
      assigneeId: 'person_alex',
      dueDate: '2026-07-08',
      urgent: true,
    }
    const gridRow: PaperRow = { rowId: 'row_3', ...fields }
    const freeformRow: PaperRow = { rowId: 'rgroup_ab12cd34ef56', ...fields }
    const source = page({ layout: 'freeform' })

    const fromGrid = taskRecordWithPaperRowSource(task(), page(), gridRow, now)
    const fromFreeform = taskRecordWithPaperRowSource(task(), source, freeformRow, now)

    const { sourcePaperRowId: gridRowId, ...gridRest } = fromGrid
    const { sourcePaperRowId: freeformRowId, ...freeformRest } = fromFreeform
    expect(freeformRest).toEqual(gridRest)
    expect(gridRowId).toBe('row_3')
    expect(freeformRowId).toBe('rgroup_ab12cd34ef56')
    expect(fromFreeform.name).toBe('Ship freeform paper')
    expect(fromFreeform.assignees).toEqual(['person_alex'])
    expect(fromFreeform.dueDate).toBe('2026-07-08')
    expect(fromFreeform.urgent).toBe(true)
    expect(fromFreeform.sourcePaperId).toBe('paper_1')

    const noteRow: PaperRow = { rowId: 'rgroup_note1', type: 'note', height: 120, body: 'Discussed sync.' }
    const fromNote = noteRecordWithPaperRowSource(note(), source, noteRow, now)
    expect(fromNote.body).toBe('Discussed sync.')
    expect(fromNote.sourcePaperRowId).toBe('rgroup_note1')
    expect(fromNote.people).toEqual(['person_alex'])
  })
})
