import { describe, expect, it, vi } from 'vitest'
import { paperPanelReferenceModel, paperRelatedSectionModels } from './paperPanelModel'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture, paperRecord } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { at } from '../test/at';

describe('paperRelatedSectionModels', () => {
  it('selects the linked task by id from SQL rows, without a capped project list', async () => {
    const page = paperRecord({ id: 'paper_1', name: 'Paper', date: '2026-06-05', participants: [], rows: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', projectId: 'project_launch', taskId: 'task_launch' })
    // A newer other task would be the first row of an unfiltered task list.
    const index = await testVaultReadModelOf([
      projectRecordFixture({ id: 'project_launch', name: 'Launch project' }),
      projectRecordFixture({ id: 'project_other', name: 'Other project' }),
      taskRecordFixture({ id: 'task_other', name: 'Other task', updatedAt: '2026-08-01T00:00:00.000Z' }),
      taskRecordFixture({ id: 'task_launch', name: 'Launch task' }),
    ])

    const model = paperPanelReferenceModel(page, {
      readModel: testReadModelView(index),
      today: '2026-06-27',
    })

    expect(model.linkedTask?.id).toBe('task_launch')
    expect(model.linkedTaskTitle).toBe('Launch task')
    expect(model.linkedTaskExists).toBe(true)
  })

  it('builds linked task and note sections from source paper SQL rows', async () => {
    const page = paperRecord({ id: 'paper_1', name: 'Paper', date: '2026-06-05', participants: [], rows: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z' })
    const index = await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_linked', name: 'Task search match', sourcePaperId: page.id }),
      taskRecordFixture({ id: 'task_other', name: 'Unrelated chore', sourcePaperId: page.id }),
      taskRecordFixture({ id: 'task_away', name: 'Task search elsewhere', sourcePaperId: 'paper_other' }),
      noteRecordFixture({ id: 'note_linked', body: 'Note search text', sourcePaperId: page.id }),
      noteRecordFixture({ id: 'note_other', body: 'Shopping list', sourcePaperId: page.id }),
      noteRecordFixture({ id: 'note_away', body: 'Note search elsewhere', sourcePaperId: 'paper_other' }),
    ])
    const taskAction = 'New task'
    const noteAction = 'New note'
    const onTaskFilterChange = vi.fn()
    const onNoteFilterChange = vi.fn()

    const models = paperRelatedSectionModels(page, {
      readModel: testReadModelView(index),
      taskFilters: { [page.id]: 'task search' },
      noteFilters: { [page.id]: 'note search' },
      configs: [
        { relatedKind: 'task', heading: 'Tasks', filterLabel: 'Filter tasks' },
        { relatedKind: 'note', heading: 'Notes', filterLabel: 'Filter notes' },
      ],
      taskAction,
      noteAction,
      onTaskFilterChange,
      onNoteFilterChange,
      today: '2026-06-27',
    })

    expect(models.map((model) => [model.relatedKind, model.records.map((item) => item.id), model.total])).toEqual([
      ['task', ['task_linked'], 2],
      ['note', ['note_linked'], 2],
    ])
    expect(at(models, 0).hiddenPreviewContext).toEqual({ kind: 'paper', id: page.id })
    expect(at(models, 0).action).toBe(taskAction)
    expect(at(models, 1).action).toBe(noteAction)
    expect(at(models, 0).filter).toMatchObject({ value: 'task search' })
    expect(at(models, 1).filter).toMatchObject({ value: 'note search' })
    at(models, 0).filter?.onChange('next task')
    at(models, 1).filter?.onChange('next note')
    expect(onTaskFilterChange).toHaveBeenCalledWith('next task')
    expect(onNoteFilterChange).toHaveBeenCalledWith('next note')
  })
})


