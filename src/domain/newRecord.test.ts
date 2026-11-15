import { describe, expect, it } from 'vitest'
import { recordWithDefaults } from './newRecord'
import { objectSchemas, normalizeWorkspaceObject } from './objectSchemas'
import type { ObjectKind } from './types'

const stamp = '2026-01-01T00:00:00.000Z'

describe('recordWithDefaults', () => {
  it('fills a defaulted field', () => {
    const task = recordWithDefaults('task', { id: 'task_a', name: 'A', createdAt: stamp, updatedAt: stamp })
    expect(task.sequence).toBe(0)
    expect(task.assignees).toEqual([])
  })

  it('keeps a given value', () => {
    const task = recordWithDefaults('task', { id: 'task_a', name: 'A', sequence: 7, createdAt: stamp, updatedAt: stamp })
    expect(task.sequence).toBe(7)
  })

  it('leaves an optional field absent', () => {
    const task = recordWithDefaults('task', { id: 'task_a', name: 'A', createdAt: stamp, updatedAt: stamp })
    expect('dueDate' in task).toBe(false)
  })

  it.each([
    ['task', { id: 'task_a', name: 'A', createdAt: stamp, updatedAt: stamp }],
    ['note', { id: 'note_a', createdAt: stamp, updatedAt: stamp }],
    ['source', { id: 'source_a', createdAt: stamp, updatedAt: stamp }],
  ] as const)('a built %s survives normalize unchanged', (kind: ObjectKind, input) => {
    const built = recordWithDefaults(kind as 'task', input as never) as unknown as Record<string, unknown>
    const normalized = normalizeWorkspaceObject(kind, built, stamp) as unknown as Record<string, unknown>
    for (const field of objectSchemas[kind].fields) expect(normalized[field.key], field.key).toEqual(built[field.key])
  })
})
