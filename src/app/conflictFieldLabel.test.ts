import { describe, expect, it } from 'vitest'
import { objectSchemas } from '../domain/objectSchemas'
import { conflictFieldLabel } from './syncPanelModels'

const labelOf = (key: string) => objectSchemas.task.fields.find((field) => field.key === key)?.label

describe('conflictFieldLabel (A3b)', () => {
  it('uses the kind\'s label for a field of the object, tracker mirror entries included (they name task/<id>.toml)', () => {
    expect(conflictFieldLabel('task/task_a1b2c3d4.toml', 'projectId')).toBe(labelOf('projectId'))
    expect(labelOf('projectId')).not.toBe('Project Id')
    expect(conflictFieldLabel('task/task_a1b2c3d4.toml', 'status')).toBe(labelOf('status'))
  })
  it('keeps the body and a key the kind does not know readable', () => {
    expect(conflictFieldLabel('note/note_a1b2c3d4.md', '$body')).toBe('Body')
    expect(conflictFieldLabel('task/task_a1b2c3d4.toml', 'mystery_field')).toBe('Mystery Field')
    expect(conflictFieldLabel('somewhere/else.toml', 'dueDate')).toBe('Due Date')
  })
})
