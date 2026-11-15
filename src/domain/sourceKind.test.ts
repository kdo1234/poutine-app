import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('source kind (generated)', () => {
  it('creates blank records with schema defaults and a source_ id', () => {
    const record = createBlankObjectRecord('source')
    expect(record.id.startsWith('source_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('source', record)).toBe('New source')
  })

  it('round-trips through toml serialization in source/', () => {
    const record = createBlankObjectRecord('source', { id: 'source_round1', name: 'Round trip source' })
    expect(vaultPathForObject('source', record.id)).toBe('source/source_round1.toml')
    const raw = serializeWorkspaceObject('source', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.source.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'source')
    expect(parsed).toMatchObject({ id: 'source_round1', name: 'Round trip source' })
  })
})
