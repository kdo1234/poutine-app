import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord, objectDisplayTitleForKind } from './objectCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'

describe('project kind (generated)', () => {
  it('creates blank records with schema defaults and a project_ id', () => {
    const record = createBlankObjectRecord('project')
    expect(record.id.startsWith('project_')).toBe(true)
    expect(record.pinned).toBe(false)
    expect(record.archived).toBe(false)
    expect(objectDisplayTitleForKind('project', record)).toBe('New project')
  })

  it('round-trips through toml serialization in project/', () => {
    const record = createBlankObjectRecord('project', { id: 'project_round1', name: 'Round trip project' })
    expect(vaultPathForObject('project', record.id)).toBe('project/project_round1.toml')
    const raw = serializeWorkspaceObject('project', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.project.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'project')
    expect(parsed).toMatchObject({ id: 'project_round1', name: 'Round trip project' })
  })
})
