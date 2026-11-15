import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('study kind (generated)', () => {
  it('creates blank records with schema defaults and a study_ id', () => {
    const record = createBlankObjectRecord('study')
    expect(record.id.startsWith('study_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('study', record)).toBe('New study')
  })

  it('round-trips through md serialization in study/', () => {
    const record = createBlankObjectRecord('study', { id: 'study_round1', slug: 'Round trip study' })
    expect(vaultPathForObject('study', record.id)).toBe('study/study_round1.md')
    const raw = serializeWorkspaceObject('study', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.study.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'study')
    expect(parsed).toMatchObject({ id: 'study_round1', slug: 'Round trip study' })
  })
})
