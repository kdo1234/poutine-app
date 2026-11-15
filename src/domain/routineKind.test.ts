import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('routine kind (generated)', () => {
  it('creates blank records with schema defaults and a routine_ id', () => {
    const record = createBlankObjectRecord('routine')
    expect(record.id.startsWith('routine_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('routine', record)).toBe('New routine')
  })

  it('round-trips through toml serialization in routine/', () => {
    const record = createBlankObjectRecord('routine', { id: 'routine_round1', name: 'Round trip routine' })
    expect(vaultPathForObject('routine', record.id)).toBe('routine/routine_round1.toml')
    const raw = serializeWorkspaceObject('routine', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.routine.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'routine')
    expect(parsed).toMatchObject({ id: 'routine_round1', name: 'Round trip routine' })
  })
})
