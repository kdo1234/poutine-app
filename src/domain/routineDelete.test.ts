import { describe, expect, it } from 'vitest'
import { missingObjectLabel } from './liveObjectLabel'
import {
  reportRoutineMetaLabel,
  routineRunRoutineLabel,
} from './routineDelete'

describe('routine delete labels', () => {
  it('labels a run whose routine is gone, and waits while the read has not answered', () => {
    expect(routineRunRoutineLabel({ routineId: 'routine_weekly', pending: false, resolvedName: null })).toBe(missingObjectLabel)
    expect(routineRunRoutineLabel({ routineId: 'routine_weekly', pending: false, resolvedName: 'Weekly review' })).toBe('Weekly review')
    expect(routineRunRoutineLabel({ routineId: 'routine_weekly', pending: true, resolvedName: null, knownName: 'Weekly review' })).toBe('Weekly review')
    expect(routineRunRoutineLabel({ routineId: '', pending: false, resolvedName: null })).toBe('')
    expect(reportRoutineMetaLabel('routine_weekly', { name: 'routine_weekly', exists: false })).toBe(missingObjectLabel)
    expect(reportRoutineMetaLabel('routine_weekly', { name: 'Weekly review', exists: true })).toBe('Weekly review')
    expect(reportRoutineMetaLabel(undefined, undefined)).toBeUndefined()
  })

  it('a gone routine is Missing', () => {
    expect(routineRunRoutineLabel({ routineId: 'routine_weekly', pending: false, resolvedName: '  ' })).toBe(missingObjectLabel)
    expect(reportRoutineMetaLabel('routine_weekly', undefined)).toBe(missingObjectLabel)
  })
})
