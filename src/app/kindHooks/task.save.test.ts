// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { kindSaveFields } from '../orchestrators/kindSave'

const expected: SaveFieldSpec[] = [
  { key: 'name', type: 'text' },
  { key: 'status', type: 'text' },
  { key: 'assignees', type: 'list', whenEmpty: 'absent' },
  { key: 'assigneeTeams', type: 'list', whenEmpty: 'absent' },
  { key: 'dueDate', type: 'text', whenEmpty: 'absent' },
  { key: 'urgent', type: 'boolean' },
  { key: 'projectId', type: 'reference', references: 'project', whenEmpty: 'absent' },
  { key: 'parentTaskId', type: 'reference', references: 'task', whenEmpty: 'absent' },
  { key: 'transcriptId', type: 'reference', references: 'transcript', whenEmpty: 'absent' },
  { key: 'completedAt', type: 'text', draftCodec: 'dateOnly', whenEmpty: 'absent' },
  { key: 'recurrence', type: 'text', whenEmpty: 'absent' },
  { key: 'tags', type: 'list', items: 'tags', whenEmpty: 'absent' },
]

// The old and new bytes are compared in ../orchestrators/kindSave.test.ts.
describe('task save fields', () => {
  it('the generated fields are the hand list', () => expect(kindSaveFields('task')).toEqual(expected))
})
