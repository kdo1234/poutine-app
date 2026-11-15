import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { buildTaskPreviewModel } from './objectPreviewModel'
import type { TaskRecord } from './types'

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_one',
    name: 'Renew certificate',
    status: 'open',
    assignees: [],
    urgent: false,
    dueDate: '2026-05-20',
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    ...overrides,
  })
}

describe('ObjectPreviewModelBuilder', () => {
  it('builds task preview labels and overdue state', () => {
    expect(buildTaskPreviewModel({
      task: task(),
      projectLabel: 'Launch',
      assignees: [{ id: 'person_alex', label: 'Alex B' }],
      assigneeCount: 1,
      openSubtaskCount: 2,
      today: '2026-05-21',
    })).toMatchObject({
      statusLabel: 'Open',
      projectLabel: 'Launch',
      assignees: [{ id: 'person_alex', label: 'Alex B' }],
      dueLabel: 'Wednesday',
      dueDateMissing: false,
      updatedLabel: 'Tuesday',
      openSubtaskCount: 2,
      isOverdue: true,
      previewItemIds: ['status', 'dueDate', 'updatedAt', 'assignees'],
    })
  })

  it('summarizes task preview assignees from the first assigned person and remaining count', () => {
    expect(buildTaskPreviewModel({
      task: task({ assignees: ['person_alex', 'person_susie'] }),
      assignees: [
        { id: 'person_alex', label: 'Alex B' },
        { id: 'person_susie', label: 'Susie Q' },
      ],
      today: '2026-05-21',
    })).toMatchObject({
      assignees: [{ id: 'person_alex', label: 'Alex B' }],
      assigneeCount: 2,
      assigneeLabel: 'Alex B + 1',
    })
  })

  it('does not mark done or undated tasks overdue', () => {
    expect(buildTaskPreviewModel({ task: task({ status: 'done' }), today: '2026-05-21' }).isOverdue).toBe(false)
    expect(buildTaskPreviewModel({ task: task({ dueDate: undefined }), today: '2026-05-21' }).isOverdue).toBe(false)
  })

  it('uses an explicit unscheduled due-date label instead of falling back to the updated date', () => {
    expect(buildTaskPreviewModel({
      task: task({ dueDate: undefined, updatedAt: '2026-05-21T10:00:00.000Z' }),
      today: '2026-05-21',
    })).toMatchObject({
      dueLabel: 'Unscheduled',
      dueDateMissing: true,
      updatedLabel: 'Today',
      isOverdue: false,
    })
  })
})
