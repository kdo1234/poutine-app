import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('learnpack kind (generated)', () => {
  it('creates blank records with schema defaults and a learnpack_ id', () => {
    const record = createBlankObjectRecord('learnpack')
    expect(record.id.startsWith('learnpack_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('learnpack', record)).toBe('New learnpack')
  })

  it('round-trips through toml serialization in learnpack/', () => {
    const record = createBlankObjectRecord('learnpack', { id: 'learnpack_round1', packId: 'Round trip learnpack' })
    expect(vaultPathForObject('learnpack', record.id)).toBe('learnpack/learnpack_round1.toml')
    const raw = serializeWorkspaceObject('learnpack', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.learnpack.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'learnpack')
    expect(parsed).toMatchObject({ id: 'learnpack_round1', packId: 'Round trip learnpack' })
  })
})
