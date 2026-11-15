import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('card kind (generated)', () => {
  it('creates blank records with schema defaults and a card_ id', () => {
    const record = createBlankObjectRecord('card')
    expect(record.id.startsWith('card_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('card', record)).toBe('New card')
  })

  it('round-trips through toml serialization in card/', () => {
    const record = createBlankObjectRecord('card', { id: 'card_round1', front: 'Round trip card' })
    expect(vaultPathForObject('card', record.id)).toBe('card/card_round1.toml')
    const raw = serializeWorkspaceObject('card', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.card.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'card')
    expect(parsed).toMatchObject({ id: 'card_round1', front: 'Round trip card' })
  })
})
