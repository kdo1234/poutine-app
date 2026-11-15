import { describe, expect, it } from 'vitest'
import { liveObjectLabel, liveObjectLabels, missingObjectLabel, referencePreviewLabel, routineNameLabel, routineRunRowTitle } from './liveObjectLabel'
import { linkedTaskLineView } from './noteTaskRow'
import { formatLocalDate } from './dateDisplay'

describe('liveObjectLabels', () => {
  it('marks a deleted object Missing and keeps a unique title', () => {
    expect(liveObjectLabel({ id: 'task_1', title: 'Pay rent', exists: false })).toEqual({
      id: 'task_1',
      text: missingObjectLabel,
      missing: true,
    })
    expect(liveObjectLabel({ id: 'task_1', title: 'Pay rent', exists: true }).text).toBe('Pay rent')
  })

  it('disambiguates same-named objects with their detail (note-body object links)', () => {
    const labels = liveObjectLabels([
      { id: 'person_a', title: 'Alex', exists: true, detail: 'a' },
      { id: 'person_b', title: 'Alex', exists: true, detail: 'b' },
      { id: 'person_c', title: 'Morgan', exists: true, detail: 'c' },
    ])
    expect(labels.map((label) => label.text)).toEqual(['Alex · a', 'Alex · b', 'Morgan'])
  })
})

describe('routine names', () => {
  it('uses the live routine name and never the raw schedule id', () => {
    expect(routineNameLabel({ name: 'Morning' }, 'routine_kseed0003')).toBe('Morning')
    expect(routineNameLabel({ name: '  ' }, 'routine_kseed0003')).toBe('Schedule')
    expect(routineNameLabel(undefined, 'routine_kseed0003')).toBe(missingObjectLabel)
    expect(routineRunRowTitle('Schedule: routine_kseed0003', 'routine_kseed0003', 'Morning')).toBe('Morning')
    expect(routineRunRowTitle('routine_kseed0003 · 2026-07-06', 'routine_kseed0003', 'Morning')).toBe('Morning · 2026-07-06')
    expect(routineRunRowTitle('Daily briefing · 2026-07-06', 'routine_kseed0003', 'Morning')).toBe('Daily briefing · 2026-07-06')
    expect(referencePreviewLabel({ id: 'routine_kseed0003', name: 'routine_kseed0003', exists: false }, 'Schedule')).toBe(missingObjectLabel)
    expect(referencePreviewLabel({ id: 'routine_1', name: 'Morning', exists: true }, 'Schedule')).toBe('Morning')
  })
})

describe('linkedTaskLineView', () => {
  const now = new Date('2026-05-09T15:00:00')

  it('shows the live name, due date and assignee, or Missing when the task is gone', () => {
    const live = linkedTaskLineView({
      taskId: 'task_1',
      exists: true,
      name: 'Pay rent',
      status: 'open',
      dueDate: '2026-05-10',
      assigneeIds: ['person_alex'],
      assigneeNames: ['Alex'],
      now,
    })
    expect(live.missing).toBe(false)
    expect(live.name).toBe('Pay rent')
    expect(live.dueLabel).toBe(formatLocalDate('2026-05-10', 'date', now))
    expect(live.assigneeLabel).toBe('Alex')
    expect(linkedTaskLineView({ taskId: 'task_gone', exists: false }).name).toBe(missingObjectLabel)
  })
})
