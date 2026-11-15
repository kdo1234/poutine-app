// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { extractConflictRemoteValue } from './rawPanelHelpers'

describe('extractConflictRemoteValue', () => {
  const conflictPath = '/vault/.poutine/sync/conflicts/deviceB_people_person_alex_b.toml.json'

  it('returns the remote object content (native format) for a conflict-copy record', () => {
    const raw = JSON.stringify({
      id: 'person/person_alex_b.toml',
      path: 'person/person_alex_b.toml',
      objectType: 'person',
      baseValue: 'name = "Alex"\n',
      localValue: 'name = "Alex"\nrole = "Local"\n',
      remoteValue: 'name = "Alex"\nrole = "Remote"\n',
    })
    const result = extractConflictRemoteValue(conflictPath, raw)
    expect(result?.text).toBe('name = "Alex"\nrole = "Remote"\n')
    expect(result?.objectPath).toBe('person/person_alex_b.toml')
  })

  it('returns null for a non-conflict-copy path (normal raw file)', () => {
    expect(extractConflictRemoteValue('/vault/person/person_alex_b.toml', 'name = "Alex"\n')).toBeNull()
  })

  it('returns null when the conflict record has no remoteValue (e.g. a delete conflict)', () => {
    const raw = JSON.stringify({ path: 'person/person_alex_b.toml', remoteValue: null })
    expect(extractConflictRemoteValue(conflictPath, raw)).toBeNull()
  })

  it('returns null (falls back to raw) when the file is not valid JSON', () => {
    expect(extractConflictRemoteValue(conflictPath, 'not json {')).toBeNull()
  })
})
