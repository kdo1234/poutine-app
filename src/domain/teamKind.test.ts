import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('team kind (generated)', () => {
  it('creates blank records with schema defaults and a team_ id', () => {
    const record = createBlankObjectRecord('team')
    expect(record.id.startsWith('team_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('team', record)).toBe('New team')
  })

  it('round-trips through md serialization in team/', () => {
    const record = createBlankObjectRecord('team', { id: 'team_round1', name: 'Round trip team' })
    expect(vaultPathForObject('team', record.id)).toBe('team/team_round1.md')
    const raw = serializeWorkspaceObject('team', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.team.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'team')
    expect(parsed).toMatchObject({ id: 'team_round1', name: 'Round trip team' })
  })
})
