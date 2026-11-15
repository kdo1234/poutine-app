import { describe, expect, it } from 'vitest'
import { localDateKey } from '../domain/dateKeys'
import { createPromotedChecklistTask, promotedChecklistMentions } from './promotedChecklistTask'

const today = new Date(2026, 9, 27)

describe('createPromotedChecklistTask', () => {
  const line = {
    text: 'Call **Bob** tomorrow urgent @Ava @Bea #groceries',
    label: 'Call Bob tomorrow urgent @Ava @Bea #groceries',
    checked: false,
    projectId: 'project_note',
    today,
  }

  it('lists the @mentions the owner resolves, and not an email', () => {
    expect(promotedChecklistMentions(line)).toEqual(['Ava', 'Bea'])
    expect(promotedChecklistMentions({ ...line, text: 'email foo@bar.com tomorrow', label: 'email foo@bar.com tomorrow' })).toEqual([])
  })

  it('puts the date, urgency, project, tags and a resolved person on the task, and leaves the rest in the title', () => {
    const created = createPromotedChecklistTask({
      ...line,
      people: [
        { id: 'person_ava', label: 'Ava' },
        { id: '', label: '', ambiguousIds: ['person_bea_1', 'person_bea_2'] },
      ],
    })
    expect(created.task).toMatchObject({
      name: 'Call Bob @Bea',
      tags: ['groceries'],
      dueDate: '2026-10-28',
      urgent: true,
      projectId: 'project_note',
      status: 'new',
      assignees: ['person_ava'],
    })
    expect(created.task.completedAt).toBeUndefined()
    expect(created.linkText).toBe('Call **Bob** @Bea')
  })

  it('leaves an unknown person in the title and stores no id', () => {
    const created = createPromotedChecklistTask({
      ...line,
      text: 'Buy milk @Noone',
      label: 'Buy milk @Noone',
      people: [{ id: '', label: '' }],
    })
    expect(created.task.name).toBe('Buy milk @Noone')
    expect(created.task.assignees).toEqual([])
    expect(created.linkText).toBe('Buy milk @Noone')
  })

  it('sets status from the tick, dated on the local day', () => {
    const created = createPromotedChecklistTask({
      text: 'Buy milk',
      label: 'Buy milk',
      checked: true,
      parentTaskId: 'task_parent',
      today,
      people: [],
    })
    expect(created.task).toMatchObject({
      name: 'Buy milk',
      status: 'done',
      completedAt: localDateKey(today),
      parentTaskId: 'task_parent',
      urgent: false,
    })
    expect(created.linkText).toBe('Buy milk')
  })

  it('uses the cleaned plain label as the link text of a dead task link', () => {
    const created = createPromotedChecklistTask({
      text: '[Call Bob tomorrow](poutine://object/task_gone)',
      label: 'Call Bob tomorrow',
      checked: false,
      deadLink: true,
      today,
      people: [],
    })
    expect(created.task.name).toBe('Call Bob')
    expect(created.task.dueDate).toBe('2026-10-28')
    expect(created.linkText).toBe('Call Bob')
  })
})
