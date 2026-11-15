import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from './objectCreation'
import { objectKinds } from './objectKindConfig'
import { createTask } from './markdown'
import { assertReferenceFieldsHoldIds, referenceIntegrityViolations } from './referenceIntegrity'
import type { NoteRecord, PaperRecord, TranscriptRecord } from './types'

describe('KIND-3: every reference field holds an id of its referenced kind', () => {
  it('names the reference fields that hold a name or a label', () => {
    const task = { ...createTask('Tomatoes', { projectId: 'Garden' }), assignees: ['person_alex', 'Riley Example (person_riley)'], parentTaskId: 'task_k4r8zp2w' }
    expect(referenceIntegrityViolations('task', task)).toEqual([
      { field: 'assignees[1]', value: 'Riley Example (person_riley)', kind: 'person' },
      { field: 'projectId', value: 'Garden', kind: 'project' },
    ])
    expect(() => assertReferenceFieldsHoldIds('task', task)).toThrow('reference must be an id (KIND-3)')
    expect(() => assertReferenceFieldsHoldIds('task', task)).toThrow(/projectId holds "Garden", not a project id/)
  })

  it('checks the person ids nested in task suggestions and paper rows', () => {
    const transcript = { id: 'transcript_260501_120000', taskSuggestions: [{ title: 'Water', assignees: ['Alex'], urgent: false }] } as unknown as TranscriptRecord
    const paper = { id: 'paper_260501_120000', rows: [{ rowId: 'r1', type: 'task', height: 72, assigneeId: 'Riley' }] } as unknown as PaperRecord
    expect(referenceIntegrityViolations('transcript', transcript)).toEqual([{ field: 'taskSuggestions[0].assignees[0]', value: 'Alex', kind: 'person' }])
    expect(referenceIntegrityViolations('paper', paper)).toEqual([{ field: 'rows[0].assigneeId', value: 'Riley', kind: 'person' }])
  })

  it('passes ids, empty references and every kind\'s blank record (schema-driven, KIND-2)', () => {
    const note = { id: 'note_y8m2xq1p', taskId: 'task_k4r8zp2w', people: ['person_alex', 'person_e_abcdefghijklmnop'], projectId: '', body: '' } as unknown as NoteRecord
    expect(referenceIntegrityViolations('note', note)).toEqual([])
    for (const kind of objectKinds) {
      expect(referenceIntegrityViolations(kind, createBlankObjectRecord(kind, {}))).toEqual([])
    }
  })
})
