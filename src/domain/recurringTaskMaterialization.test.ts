import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'

import { materializeRecurringTaskGenerations, materializeRecurringTaskSuccessors, recurringSuccessorId, recurringTaskGeneration, taskDeleteChoice } from './recurringTaskMaterialization'
import type { TaskRecord } from './types'
import { at } from '../test/at';

const nowIso = '2026-07-06T12:00:00.000Z'
const today = '2026-07-06'

function task(overrides: Partial<TaskRecord>): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_root0001',
    name: 'Water plants',
    status: 'open',
    assignees: [],
    urgent: false,
    recurrence: 'daily',
    createdAt: '2026-07-01T08:00:00.000Z',
    updatedAt: '2026-07-01T08:00:00.000Z',
    ...overrides,
  })
}

describe('materializeRecurringTaskSuccessors', () => {
  it('creates a successor when the recurring task is done', () => {
    const done = task({ status: 'done', dueDate: today, assignees: ['person_alex'], projectId: 'project_a1b2c3d4', urgent: true })
    const successors = materializeRecurringTaskSuccessors([done], today, nowIso)

    expect(successors).toHaveLength(1)
    expect(successors[0]).toMatchObject({
      name: 'Water plants',
      status: 'new',
      dueDate: '2026-07-07',
      assignees: ['person_alex'],
      projectId: 'project_a1b2c3d4',
      urgent: true,
      recurrence: 'daily',
      recurrenceSourceId: 'task_root0001',
      createdAt: nowIso,
    })
  })

  it('creates a successor when the due date has passed without completion', () => {
    const lapsed = task({ status: 'open', dueDate: '2026-07-04' })
    const successors = materializeRecurringTaskSuccessors([lapsed], today, nowIso)
    expect(successors).toHaveLength(1)
    // Missed daily occurrences collapse to the next occurrence >= today.
    expect(at(successors, 0).dueDate).toBe('2026-07-06')
  })

  it('marks a lapsed unfinished head to be archived as skipped, never a done one (J10-1, decision D2)', () => {
    expect(recurringTaskGeneration(task({ status: 'open', dueDate: '2026-07-04' }), 'task_root0001', today, nowIso)?.skipsPredecessor).toBe(true)
    expect(recurringTaskGeneration(task({ status: 'new', dueDate: '2026-07-04' }), 'task_root0001', today, nowIso)?.skipsPredecessor).toBe(true)
    expect(recurringTaskGeneration(task({ status: 'done', dueDate: '2026-07-04' }), 'task_root0001', today, nowIso)?.skipsPredecessor).toBe(false)
  })

  it.each([
    // FR23: a status from another tool is not open: it never recurs.
    ['an unknown status', { status: 'cancelled' as TaskRecord['status'], dueDate: '2026-07-04' }],
    ['a skipped occurrence', { status: 'skipped' as const, dueDate: '2026-07-04' }],
    // FR24: never a guess from an invalid rule or due date.
    ['a due date that is not a real day', { status: 'done' as const, dueDate: '2026-02-30' }],
    ['a weekday rule it cannot read', { status: 'done' as const, dueDate: '2026-07-04', recurrence: 'weekly:monkey' }],
  ])('never recurs %s', (_name, overrides) => {
    expect(recurringTaskGeneration(task(overrides), 'task_root0001', today, nowIso)).toBeNull()
  })

  it('is idempotent: an existing open successor blocks another creation', () => {
    const done = task({ status: 'done', dueDate: '2026-07-05' })
    const successor = task({
      id: 'task_successor1',
      status: 'new',
      dueDate: '2026-07-07',
      recurrenceSourceId: 'task_root0001',
      createdAt: nowIso,
    })
    const firstTick = materializeRecurringTaskSuccessors([done, successor], today, nowIso)
    const secondTick = materializeRecurringTaskSuccessors([done, successor], today, nowIso)
    expect(firstTick).toHaveLength(0)
    expect(secondTick).toHaveLength(0)
  })

  it('continues the chain from the newest occurrence when it completes', () => {
    const original = task({ status: 'done', dueDate: '2026-07-04' })
    const successor = task({
      id: 'task_successor1',
      status: 'done',
      dueDate: '2026-07-05',
      recurrenceSourceId: 'task_root0001',
    })
    const successors = materializeRecurringTaskSuccessors([original, successor], today, nowIso)
    expect(successors).toHaveLength(1)
    expect(at(successors, 0).dueDate).toBe('2026-07-06')
    expect(at(successors, 0).recurrenceSourceId).toBe('task_root0001')
  })

  it('does nothing for open tasks with future or current due dates', () => {
    expect(materializeRecurringTaskSuccessors([task({ dueDate: today })], today, nowIso)).toHaveLength(0)
    expect(materializeRecurringTaskSuccessors([task({ dueDate: '2026-07-10' })], today, nowIso)).toHaveLength(0)
    expect(materializeRecurringTaskSuccessors([task({ dueDate: undefined })], today, nowIso)).toHaveLength(0)
  })

  it('skips archived tasks and invalid recurrence rules', () => {
    expect(materializeRecurringTaskSuccessors([task({ status: 'done', archived: true })], today, nowIso)).toHaveLength(0)
    expect(materializeRecurringTaskSuccessors([task({ status: 'done', recurrence: 'fortnightly' })], today, nowIso)).toHaveLength(0)
    expect(materializeRecurringTaskSuccessors([task({ status: 'done', recurrence: '' })], today, nowIso)).toHaveLength(0)
  })

  it('does not resurrect an archived latest instance', () => {
    const done = task({ id: 'task_root0001', status: 'done', dueDate: '2026-07-05' })
    const archivedLatest = task({ id: 'task_skipped1', status: 'open', dueDate: today, recurrenceSourceId: 'task_root0001', archived: true })

    expect(materializeRecurringTaskSuccessors([done, archivedLatest], today, nowIso)).toEqual([])
  })

  it('continues past an archived instance with the next occurrence once its date has passed', () => {
    const done = task({ id: 'task_root0001', status: 'done', dueDate: '2026-07-04' })
    const archived = task({ id: 'task_skipped1', status: 'open', dueDate: '2026-07-05', recurrenceSourceId: 'task_root0001', archived: true })

    const successors = materializeRecurringTaskSuccessors([done, archived], today, nowIso)
    expect(successors.map((item) => item.dueDate)).toEqual([today])
  })

  it('reports which chain member generated each successor (for its generated-occurrence marker)', () => {
    const done = task({ id: 'task_root0001', status: 'done', dueDate: today })
    const generation = at(materializeRecurringTaskGenerations([done], today, nowIso), 0)
    expect(generation.predecessorId).toBe('task_root0001')
    expect(generation.successor.dueDate).toBe('2026-07-07')
  })

  it('does not resurrect a DELETED latest instance: the predecessor remembers it already generated that occurrence', () => {
    // task_root0001 generated the 2026-07-06 occurrence, which the user then deleted (its file is gone).
    const done = task({ id: 'task_root0001', status: 'done', dueDate: '2026-07-05', recurrenceSuccessorDate: today })

    expect(materializeRecurringTaskSuccessors([done], today, nowIso)).toEqual([])
  })

  it('continues past a deleted instance with the next occurrence once its date has passed', () => {
    const done = task({ id: 'task_root0001', status: 'done', dueDate: '2026-07-04', recurrenceSuccessorDate: '2026-07-05' })

    const successors = materializeRecurringTaskSuccessors([done], today, nowIso)
    expect(successors.map((item) => item.dueDate)).toEqual([today])
  })

  it('a deleted instance deep in the chain stays deleted too', () => {
    const root = task({ id: 'task_root0001', status: 'done', dueDate: '2026-07-06', recurrenceSuccessorDate: '2026-07-07' })
    // 07-07 (generated by root) was deleted; nothing else in the chain.
    expect(materializeRecurringTaskSuccessors([root], '2026-07-07', nowIso)).toEqual([])
    expect(materializeRecurringTaskSuccessors([root], '2026-07-08', nowIso).map((item) => item.dueDate)).toEqual(['2026-07-08'])
  })

  it('uses today as the base date when a done task has no due date', () => {
    const done = task({ status: 'done', dueDate: undefined, recurrence: 'weekly:mon' })
    const successors = materializeRecurringTaskSuccessors([done], today, nowIso)
    expect(successors).toHaveLength(1)
    expect(at(successors, 0).dueDate).toBe('2026-07-13') // today is Monday 2026-07-06
  })

  it('handles independent chains separately', () => {
    const chainA = task({ id: 'task_chainaaa1', status: 'done', dueDate: '2026-07-05' })
    const chainB = task({ id: 'task_chainbbb1', status: 'done', dueDate: '2026-07-05', recurrence: 'monthly:15' })
    const successors = materializeRecurringTaskSuccessors([chainA, chainB], today, nowIso)
    expect(successors).toHaveLength(2)
    expect(successors.map((item) => item.recurrenceSourceId).sort()).toEqual(['task_chainaaa1', 'task_chainbbb1'])
  })

  it('derives the successor id from the chain root and its due date, so two devices create the same file', () => {
    const done = task({ status: 'done', dueDate: today })
    const onThisDevice = materializeRecurringTaskSuccessors([done], today, nowIso)
    const onAnotherDevice = materializeRecurringTaskSuccessors([done], today, '2026-07-06T12:00:07.000Z')
    expect(onThisDevice.map((item) => item.id)).toEqual(['task_root0001_20260707'])
    expect(onAnotherDevice.map((item) => item.id)).toEqual(onThisDevice.map((item) => item.id))
    // A legacy chain whose members have random ids keeps its root.
    const legacy = task({ id: 'task_x7k2m9q4', status: 'done', dueDate: today, recurrenceSourceId: 'task_root0001' })
    expect(materializeRecurringTaskSuccessors([done, legacy], today, nowIso).map((item) => [item.id, item.recurrenceSourceId])).toEqual([['task_root0001_20260707', 'task_root0001']])
    expect(recurringSuccessorId('task_root0001', '2026-12-31')).toBe('task_root0001_20261231')
  })

  it('stops the series when the rule is cleared on the newest occurrence, even after its date passes', () => {
    const previous = task({ id: 'task_root0001', status: 'done', dueDate: '2026-07-04', recurrenceSuccessorDate: '2026-07-05' })
    const newestStopped = task({ id: 'task_root0001_20260705', status: 'done', dueDate: '2026-07-05', recurrence: '', recurrenceSourceId: 'task_root0001' })
    expect(materializeRecurringTaskSuccessors([previous, newestStopped], today, nowIso)).toEqual([])
    expect(materializeRecurringTaskSuccessors([previous, newestStopped], '2026-08-01', nowIso)).toEqual([])
    // Deleting the stopped newest occurrence lets the previous one continue (a deleted instance is skipped, not a stop).
    expect(materializeRecurringTaskSuccessors([previous], '2026-08-01', nowIso).map((item) => item.dueDate)).toEqual(['2026-08-01'])
  })

  it('copies the owning teams to the successor', () => {
    const generation = recurringTaskGeneration(task({ status: 'done', dueDate: today, assigneeTeams: ['team_platform'] }), 'task_root0001', today, nowIso)
    expect(generation?.successor.assigneeTeams).toEqual(['team_platform'])
  })
})

describe('taskDeleteChoice', () => {
  it('a task alone is a plain delete', () => {
    expect(taskDeleteChoice({ id: 'task_a' }, 1)).toBe('plain')
  })
  it('a later occurrence offers this occurrence or the series', () => {
    expect(taskDeleteChoice({ id: 'task_b', recurrenceSourceId: 'task_a' }, 3)).toBe('occurrenceOrSeries')
  })
  it('the first occurrence with later ones goes only with the series', () => {
    expect(taskDeleteChoice({ id: 'task_a' }, 3)).toBe('seriesOnly')
  })
})
