import { describe, expect, it } from 'vitest'
import { routineRunDurationLabel, routineRunStatusChip, routineRunTriggerChip, routineRunTriggerName } from './routineRunChips'

describe('routine run chips', () => {
  it('maps each status to its chip and a scheduled run to no trigger chip', () => {
    expect(routineRunStatusChip('ok')).toEqual({ id: 'status', label: 'Done', tone: 'success' })
    expect(routineRunStatusChip('error')).toMatchObject({ label: 'Error', tone: 'urgent' })
    expect(routineRunTriggerChip('scheduled')).toBeUndefined()
    expect(routineRunTriggerChip(undefined)).toBeUndefined()
    expect(routineRunTriggerChip('catch-up')).toMatchObject({ label: 'Catch-up' })
    expect(routineRunTriggerName('scheduled')).toBe('Scheduled')
    expect(routineRunTriggerName(undefined)).toBe('')
  })

  it.each([
    [undefined, ''], [-1, ''], [850, '850 ms'], [12_400, '12 s'], [60_000, '1 min'], [125_000, '2 min 5 s'],
  ])('labels a duration of %s as %j', (durationMs, label) => {
    expect(routineRunDurationLabel(durationMs)).toBe(label)
  })
})
