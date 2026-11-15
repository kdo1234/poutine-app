import { describe, expect, it } from 'vitest'
import type { RecordActionsApi } from './RecordActionsContextTypes'
import type { TaskRecord } from '../../domain/types'

declare const crud: RecordActionsApi['crud']
declare const task: TaskRecord

describe('crud.save refuses another kind\'s record at compile time (E9)', () => {
  it('a record must belong to the kind named', () => {
    const calls = () => {
      crud.save('task', task)
      // @ts-expect-error a task record is no person record
      crud.save('person', task)
    }
    expect(typeof calls).toBe('function')
  })
})
