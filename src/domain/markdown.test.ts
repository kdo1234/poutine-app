import { describe, expect, it } from 'vitest'
import { createTask } from './markdown'

describe('workspace object constructors', () => {
  it('creates structured tasks with metadata', () => {
    const task = createTask('Finish task', {
      id: 't1',
      assignees: ['owner'],
      dueDate: '2026-05-20',
      urgent: true,
      projectId: 'Project',
    })

    expect(task).toMatchObject({
      id: 't1',
      name: 'Finish task',
      assignees: ['owner'],
      dueDate: '2026-05-20',
      urgent: true,
      projectId: 'Project',
    })
  })
})
