import { describe, expect, it } from 'vitest'
import { taskRecordFixture as taskRecord } from '../test/recordFixtures'
import { groupTasksForBoard, taskBoardColumnOrder } from './taskBoardView'
import { at } from '../test/at';
import { enumOptionLabel } from './enumLabels'

describe('groupTasksForBoard', () => {
  it('buckets tasks into new/open/done columns preserving order', () => {
    const tasks = [
      taskRecord({ id: 'task_a', status: 'open', name: 'A' }),
      taskRecord({ id: 'task_b', status: 'new', name: 'B' }),
      taskRecord({ id: 'task_c', status: 'done', name: 'C' }),
      taskRecord({ id: 'task_d', status: 'open', name: 'D' }),
    ]
    const columns = groupTasksForBoard(tasks)
    expect(columns.map((column) => column.status)).toEqual(['new', 'open', 'done'])
    expect(columns.map((column) => column.label)).toEqual(['New', 'Open', 'Done'])
    expect(at(columns, 0).tasks.map((task) => task.id)).toEqual(['task_b'])
    expect(at(columns, 1).tasks.map((task) => task.id)).toEqual(['task_a', 'task_d'])
    expect(at(columns, 2).tasks.map((task) => task.id)).toEqual(['task_c'])
  })

  it('always yields the new, open and done columns even when empty', () => {
    const columns = groupTasksForBoard([])
    expect(columns.map((column) => column.status)).toEqual(['new', 'open', 'done'])
    expect(columns.every((column) => column.tasks.length === 0)).toBe(true)
  })

  it('S27: shows a Skipped column while the list holds a skipped task, so an un-archived one never vanishes', () => {
    const columns = groupTasksForBoard([taskRecord({ id: 'task_s', status: 'skipped', name: 'S' })])
    expect(columns.map((column) => column.status)).toEqual(taskBoardColumnOrder)
    expect(columns[3]).toMatchObject({ label: 'Skipped', tasks: [expect.objectContaining({ id: 'task_s' })] })
  })
})

describe('taskBoardColumnOrder labels', () => {
  it("labels equal the status field's option labels", () => {
    const columns = groupTasksForBoard([taskRecord({ id: 'task_s', status: 'skipped', name: 'S' })])
    expect(columns.map((column) => column.label)).toEqual(taskBoardColumnOrder.map(enumOptionLabel))
  })
})
