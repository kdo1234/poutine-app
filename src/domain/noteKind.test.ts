import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('note kind (generated)', () => {
  it('creates blank records with schema defaults and a note_ id', () => {
    const record = createBlankObjectRecord('note')
    expect(record.id.startsWith('note_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('note', record)).toBe('New note')
  })

  it('round-trips through md serialization in note/', () => {
    const record = createBlankObjectRecord('note', { id: 'note_round1', body: 'Round trip note' })
    expect(vaultPathForObject('note', record.id)).toBe('note/note_round1.md')
    const raw = serializeWorkspaceObject('note', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.note.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'note')
    expect(parsed).toMatchObject({ id: 'note_round1', body: 'Round trip note' })
  })
})
