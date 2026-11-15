import { describe, expect, it } from 'vitest'

import { createBlankRoutineRecord, createRoutineRunReportRecord, routineRunReportId } from './routineCreation'
import { serializeWorkspaceObject } from './objectYaml'

describe('createBlankRoutineRecord', () => {
  // "Create routine from sidebar" saves the blank record at once; the
  // routine schema requires a name, so a blank name failed to serialize.
  it('creates a blank routine that serializes', () => {
    expect(() => serializeWorkspaceObject('routine', createBlankRoutineRecord(), { preserveUnknownFrom: null })).not.toThrow()
  })
})

describe('routineRunReportId', () => {
  it('derives a UTC slot id from the routine and the occurrence', () => {
    expect(routineRunReportId('routine_abc12345', new Date('2026-07-06T09:00:00.000Z'))).toBe('report_abc12345_20260706T0900Z')
  })

  it('produces the same id for the same routine + occurrence regardless of when it is generated', () => {
    const occurrence = new Date('2026-07-06T09:00:00.000Z')
    expect(routineRunReportId('routine_abc12345', occurrence)).toBe(routineRunReportId('routine_abc12345', new Date(occurrence.getTime())))
  })

  it('differs across occurrences of the same routine', () => {
    const a = routineRunReportId('routine_abc12345', new Date(2026, 6, 6, 5, 0))
    const b = routineRunReportId('routine_abc12345', new Date(2026, 6, 7, 5, 0))
    expect(a).not.toBe(b)
  })
})

describe('createRoutineRunReportRecord', () => {
  it('titles the report with the occurrence local date, not the UTC date of `now`', () => {
    // 9 PM PDT on 2026-07-06 is already 2026-07-07 in UTC. The report should
    // still be titled with the local occurrence date.
    const occurrence = new Date(2026, 6, 6, 21, 0)
    const nowUtcNextDay = new Date(Date.UTC(2026, 6, 7, 4, 0)).toISOString()
    const report = createRoutineRunReportRecord({
      routineId: 'routine_abc12345',
      routineName: 'Evening check-in',
      body: 'ok',
      status: 'ok',
      trigger: 'scheduled',
      occurrence,
      startedAt: occurrence,
      now: nowUtcNextDay,
    })
    expect(report.title).toBe('Evening check-in · 2026-07-06')
    const pad = (value: number) => String(value).padStart(2, '0')
    const slot = `${occurrence.getUTCFullYear()}${pad(occurrence.getUTCMonth() + 1)}${pad(occurrence.getUTCDate())}T${pad(occurrence.getUTCHours())}${pad(occurrence.getUTCMinutes())}Z`
    expect(report.id).toBe(`report_abc12345_${slot}`)
  })
})

describe('routine creation and run-record titles (B8/SJ9, F7)', () => {
  it('a new routine is created Off, so nothing runs before it has a prompt and is turned on', () => {
    expect(createBlankRoutineRecord().enabled).toBe(false)
  })

  it('a catch-up names its slot and when it ran; a skipped slot says why; a test run has no slot', () => {
    const occurrence = new Date(2026, 6, 6, 5, 0)
    const base = { routineId: 'routine_abc12345', routineName: 'Morning', body: '', occurrence, startedAt: new Date(2026, 6, 6, 19, 24) }
    expect(createRoutineRunReportRecord({ ...base, status: 'ok', trigger: 'catch-up' }).title).toMatch(/^Morning · 2026-07-06 · Missed .+ run \(ran .+\)$/u)
    expect(createRoutineRunReportRecord({ ...base, status: 'skipped', trigger: 'catch-up' }).title).toMatch(/Skipped missed .+ run \(next run soon\)$/u)
    const test = createRoutineRunReportRecord({ ...base, occurrence: undefined, status: 'ok', trigger: 'test' })
    const started = new Date(2026, 6, 6, 19, 24)
    const pad = (value: number) => String(value).padStart(2, '0')
    const manual = `${started.getUTCFullYear()}${pad(started.getUTCMonth() + 1)}${pad(started.getUTCDate())}T${pad(started.getUTCHours())}${pad(started.getUTCMinutes())}${pad(started.getUTCSeconds())}Z`
    expect(test).toMatchObject({ trigger: 'test', id: `report_abc12345_${manual}_manual` })
    expect(test.occurrence).toBeUndefined()
  })
})
