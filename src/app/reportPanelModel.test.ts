import { describe, expect, it } from 'vitest'
import { createBlankReportRecord } from '../domain/routineCreation'
import { reportCompareTargetId, reportMetadataRows, reportReadsSummary } from './reportPanelModel'

describe('report panel header (B16)', () => {
  it('lists the routine, trigger, model, duration, reads and time, leaving what the run did not record blank', () => {
    const run = { ...createBlankReportRecord({ id: 'report_1' }), routineId: 'routine_1', trigger: 'test' as const, model: 'ollama/llama3', durationMs: 2500, generatedAt: '2026-07-08T05:00:00.000Z' }
    const rows = Object.fromEntries(reportMetadataRows(run, 'Morning briefing', 'Overdue tasks, tasks due today'))
    expect(rows).toMatchObject({ Routine: 'Morning briefing', Trigger: 'Test run', Model: 'ollama/llama3', Duration: '3 s', Reads: 'Overdue tasks, tasks due today' })
    const skipped = Object.fromEntries(reportMetadataRows({ ...run, model: undefined, durationMs: undefined }, '', ''))
    expect(skipped).toMatchObject({ Routine: undefined, Model: undefined, Duration: undefined, Reads: undefined })
  })

  it('summarises the reads the run recorded, not the routine\'s current ones, and nothing for a run that recorded none', () => {
    expect(reportReadsSummary({ reads: [] })).toBe('Nothing from the vault')
    expect(reportReadsSummary({ reads: ['overdue'] })).not.toBe(reportReadsSummary({ reads: ['people'] }))
    expect(reportReadsSummary({})).toBe('')
  })

  it('compares with the newest earlier run that has a body', () => {
    const rows = [{ id: 'r4', status: 'ok' }, { id: 'r3', status: 'error' }, { id: 'r2', status: 'skipped' }, { id: 'r1', status: 'ok' }]
    expect(reportCompareTargetId(rows, 'r4')).toBe('r1')
    expect(reportCompareTargetId(rows, 'r1')).toBeUndefined()
    expect(reportCompareTargetId(rows, 'missing')).toBeUndefined()
  })
})
