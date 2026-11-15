import { describe, expect, it, vi } from 'vitest'
import { makeCrud } from './makeRecordActions'
import type { KindActions } from './kindHooks/kindHooks'
import type { ObjectKind } from '../domain/types'
import type { ObjectDeleteOps } from './objectDeleteOps'

// Plan 59 (E12): crud.save reads the kind's bound `save` (tracked in bindAppHooks), never a factory function.
describe('crud.save', () => {
  it('reaches the bound save for a record kind and an id kind', () => {
    const task = vi.fn(() => 'task answer')
    const project = vi.fn(() => 'project answer')
    const actions = { task: { save: task }, project: { save: project } } as unknown as KindActions
    const crud = makeCrud(actions, {} as Record<ObjectKind, ObjectDeleteOps>)
    const record = { id: 'task_a' }
    expect((crud.save as (kind: string, arg: unknown) => unknown)('task', record)).toBe('task answer')
    expect((crud.save as (kind: string, arg: unknown) => unknown)('project', 'project_a')).toBe('project answer')
    expect(task).toHaveBeenCalledWith(record)
    expect(project).toHaveBeenCalledWith('project_a')
  })
})
