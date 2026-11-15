import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('task kind (generated)', () => {
  it('creates blank records with schema defaults and a task_ id', () => {
    const record = createBlankObjectRecord('task')
    expect(record.id.startsWith('task_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('task', record)).toBe('New task')
  })

  it('round-trips through toml serialization in task/', () => {
    const record = createBlankObjectRecord('task', { id: 'task_round1', name: 'Round trip task' })
    expect(vaultPathForObject('task', record.id)).toBe('task/task_round1.toml')
    const raw = serializeWorkspaceObject('task', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.task.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'task')
    expect(parsed).toMatchObject({ id: 'task_round1', name: 'Round trip task' })
  })
})
