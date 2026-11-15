// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { taskRecordFixture as taskRecord } from '../test/recordFixtures'
import { installReadModelSchema, upsertReadModelRows } from '../services/readModel'
import { selectTaskCalendarPanelModel } from './taskCalendarPanelModel'
import { nodeTestIndex, testReadModelDb } from '../test/readModelTestDb'
import { testReadModelView } from '../test/readModelTestClient'

const today = '2026-07-06'
const anchor = new Date(2026, 6, 1) // July 2026

async function seededTaskIndex() {
  const index = nodeTestIndex()
  installReadModelSchema(testReadModelDb(index))
  const seed = [
    taskRecord({ id: 'task_july_6', name: 'Due today', dueDate: '2026-07-06', status: 'open' }),
    taskRecord({ id: 'task_july_6b', name: 'Also today', dueDate: '2026-07-06', status: 'new' }),
    taskRecord({ id: 'task_july_20', name: 'Later in July', dueDate: '2026-07-20', status: 'open' }),
    taskRecord({ id: 'task_overdue', name: 'Overdue', dueDate: '2026-06-10', status: 'open' }),
    taskRecord({ id: 'task_overdue_done', name: 'Overdue but done', dueDate: '2026-06-10', status: 'done' }),
    taskRecord({ id: 'task_no_date', name: 'No date', dueDate: undefined, status: 'open' }),
    taskRecord({ id: 'task_august', name: 'Next month', dueDate: '2026-08-15', status: 'open' }),
  ]
  for (const task of seed) {
    upsertReadModelRows(testReadModelDb(index), 'task', task, `task/${task.id}.toml`)
  }
  return testReadModelView(index)
}

describe('selectTaskCalendarPanelModel', () => {
  it('buckets month tasks by dueDate through the read-model date-range query', async () => {
    const index = await seededTaskIndex()
    const model = selectTaskCalendarPanelModel({
      readModel: index,
      search: '',
      filters: {},
      anchor,
      today,
    })

    expect(model.error).toBe('')
    expect(model.monthLabel).toContain('July')
    expect(model.days).toHaveLength(42)

    const july6 = model.days.find((day) => day.key === '2026-07-06')
    expect(july6?.inMonth).toBe(true)
    expect(july6?.isToday).toBe(true)
    expect(july6?.tasks.map((task) => task.id).sort()).toEqual(['task_july_6', 'task_july_6b'])

    const july20 = model.days.find((day) => day.key === '2026-07-20')
    expect(july20?.tasks.map((task) => task.id)).toEqual(['task_july_20'])

    // Out-of-range and undated tasks stay out of the grid cells.
    const allBucketedIds = model.days.flatMap((day) => day.tasks.map((task) => task.id))
    expect(allBucketedIds).not.toContain('task_august')
    expect(allBucketedIds).not.toContain('task_no_date')
  })

  it('surfaces overdue active tasks separately from the month grid', async () => {
    const index = await seededTaskIndex()
    const model = selectTaskCalendarPanelModel({
      readModel: index,
      search: '',
      filters: {},
      anchor,
      today,
    })
    expect(model.overdueTasks.map((task) => task.id)).toContain('task_overdue')
    expect(model.overdueTasks.map((task) => task.id)).not.toContain('task_overdue_done')
  })

  it('marks days outside the anchor month and moves with the anchor', async () => {
    const index = await seededTaskIndex()
    const august = selectTaskCalendarPanelModel({
      readModel: index,
      search: '',
      filters: {},
      anchor: new Date(2026, 7, 1),
      today,
    })
    const august15 = august.days.find((day) => day.key === '2026-08-15')
    expect(august15?.tasks.map((task) => task.id)).toEqual(['task_august'])
    expect(august.days.some((day) => !day.inMonth)).toBe(true)
  })

  it('reports the read-model unavailable error when there is no index', () => {
    const model = selectTaskCalendarPanelModel({
      readModel: null,
      search: '',
      filters: {},
      anchor,
      today,
    })
    expect(model.error).not.toBe('')
    expect(model.days.every((day) => day.tasks.length === 0)).toBe(true)
  })
})
