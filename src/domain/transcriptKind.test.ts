import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('transcript kind (generated)', () => {
  it('creates blank records with schema defaults and a transcript_ id', () => {
    const record = createBlankObjectRecord('transcript')
    expect(record.id.startsWith('transcript_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('transcript', record)).toBe('New transcript')
  })

  it('round-trips through toml serialization in transcript/', () => {
    const record = createBlankObjectRecord('transcript', { id: 'transcript_round1', name: 'Round trip transcript' })
    expect(vaultPathForObject('transcript', record.id)).toBe('transcript/transcript_round1.toml')
    const raw = serializeWorkspaceObject('transcript', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.transcript.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'transcript')
    expect(parsed).toMatchObject({ id: 'transcript_round1', name: 'Round trip transcript' })
  })
})
