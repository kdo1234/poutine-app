import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('learnday kind (generated)', () => {
  it('creates blank records with schema defaults and a learnday_ id', () => {
    const record = createBlankObjectRecord('learnday')
    expect(record.id.startsWith('learnday_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('learnday', record)).toBe('New learn day')
  })

  it('round-trips through toml serialization in learnday/', () => {
    const record = createBlankObjectRecord('learnday', { id: 'learnday_round1', date: 'Round trip learn day' })
    expect(vaultPathForObject('learnday', record.id)).toBe('learnday/learnday_round1.toml')
    const raw = serializeWorkspaceObject('learnday', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.learnday.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'learnday')
    expect(parsed).toMatchObject({ id: 'learnday_round1', date: 'Round trip learn day' })
  })
})
