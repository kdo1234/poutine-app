import { describe, expect, it } from 'vitest'
import { assertCanonicalWorkspaceObject } from './canonicalWorkspaceObject'
import { createBlankCardRecord } from './cards'
import { createBlankReportRecord, createRoutineRunReportRecord } from './routineCreation'
import type { WorkspaceObject } from './types'

describe('assertCanonicalWorkspaceObject', () => {
  // `title` is a schema field of report, so it cannot mark a
  // read-model row for that kind (it did, and every report save
  // — new report, scheduled-run report, panel edits — was rejected).
  it('accepts full report objects whose schema has a title field', () => {
    expect(() => assertCanonicalWorkspaceObject('report', createBlankReportRecord())).not.toThrow()
    expect(() => assertCanonicalWorkspaceObject('report', createRoutineRunReportRecord({
      routineId: 'routine_daily', routineName: 'Daily', body: 'Done', status: 'ok', trigger: 'scheduled', occurrence: new Date(2026, 8, 27, 9), startedAt: new Date(2026, 8, 27, 9),
    }))).not.toThrow()
  })

  it('names the card file when tags is a string, the accepted clean break for old card files', () => {
    const old = { ...createBlankCardRecord({ id: 'card_oldtags' }), tags: 'biology cells' } as unknown as WorkspaceObject
    expect(() => assertCanonicalWorkspaceObject('card', old)).toThrow('Cannot save card (card/card_oldtags): field "tags" must contain strings.')
  })

  it('still rejects read-model rows of those kinds', () => {
    const row = { ...createBlankReportRecord(), kind: 'report', path: 'report/report_x.md', fields: {} } as unknown as WorkspaceObject
    expect(() => assertCanonicalWorkspaceObject('report', row)).toThrow('read-model/list rows are not persisted objects')
  })

  it('still rejects a title-bearing row for kinds without a title field', () => {
    const row = { id: 'project_one', name: 'One', title: 'One', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', pinned: false, archived: false } as unknown as WorkspaceObject
    expect(() => assertCanonicalWorkspaceObject('project', row)).toThrow('read-model/list rows are not persisted objects')
  })
})
