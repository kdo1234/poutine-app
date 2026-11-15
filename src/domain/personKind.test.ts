import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('person kind (generated)', () => {
  it('creates blank records with schema defaults and a person_ id', () => {
    const record = createBlankObjectRecord('person')
    expect(record.id.startsWith('person_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('person', record)).toBe('New person')
  })

  it('round-trips through toml serialization in person/', () => {
    const record = createBlankObjectRecord('person', { id: 'person_round1', firstName: 'Round trip person' })
    expect(vaultPathForObject('person', record.id)).toBe('person/person_round1.toml')
    const raw = serializeWorkspaceObject('person', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.person.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'person')
    expect(parsed).toMatchObject({ id: 'person_round1', firstName: 'Round trip person' })
  })
})
