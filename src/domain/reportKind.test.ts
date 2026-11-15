import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('report kind (generated)', () => {
  it('creates blank records with schema defaults and a report_ id', () => {
    const record = createBlankObjectRecord('report')
    expect(record.id.startsWith('report_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('report', record)).toBe('New report')
  })

  it('round-trips through md serialization in report/', () => {
    const record = createBlankObjectRecord('report', { id: 'report_round1', title: 'Round trip report' })
    expect(vaultPathForObject('report', record.id)).toBe('report/report_round1.md')
    const raw = serializeWorkspaceObject('report', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.report.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'report')
    expect(parsed).toMatchObject({ id: 'report_round1', title: 'Round trip report' })
  })
})
