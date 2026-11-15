import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('paper kind (generated)', () => {
  it('creates blank records with schema defaults and a paper_ id', () => {
    const record = createBlankObjectRecord('paper')
    expect(record.id.startsWith('paper_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('paper', record)).toBe('New paper')
  })

  it('round-trips through toml serialization in paper/', () => {
    const record = createBlankObjectRecord('paper', { id: 'paper_round1', name: 'Round trip paper' })
    expect(vaultPathForObject('paper', record.id)).toBe('paper/paper_round1.toml')
    const raw = serializeWorkspaceObject('paper', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.paper.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'paper')
    expect(parsed).toMatchObject({ id: 'paper_round1', name: 'Round trip paper' })
  })
})
