import { describe, expect, it } from 'vitest'
import { missingObjectLabel } from './liveObjectLabel'
import {
  isReferenceIdOf,
  nonIdReferenceListEntries,
  referenceDraftDisplay,
  referenceDraftValueId,
  referenceListDraftIds,
  unresolvedReferenceMessage,
  unresolvedReferenceText,
} from './referenceDraft'

describe('a reference draft holds an id, or text never picked (KIND-3)', () => {
  it('tells a picked id of the referenced kind from typed text', () => {
    expect(isReferenceIdOf('project_garden', 'project')).toBe(true)
    expect(isReferenceIdOf('task_k4r8zp2w', 'project')).toBe(false)
    expect(referenceDraftValueId(' project_garden ', 'project')).toBe('project_garden')
    expect(referenceDraftValueId('Garden', 'project')).toBe('')
    expect(referenceDraftValueId(undefined, 'project')).toBe('')
    expect(unresolvedReferenceText('Garden', 'project')).toBe('Garden')
    expect(unresolvedReferenceText('project_garden', 'project')).toBe('')
    expect(unresolvedReferenceText('  ', 'project')).toBe('')
  })

  it('shows the current label of the id it holds, and typed text as typed', () => {
    const labels: Record<string, string> = { project_garden: 'Backyard' }
    const labelFor = (id: string) => labels[id] ?? ''
    expect(referenceDraftDisplay('project_garden', 'project', labelFor)).toBe('Backyard')
    // An id the read model has not labelled yet shows nothing, never the id.
    expect(referenceDraftDisplay('project_unindexed', 'project', labelFor)).toBe('')
    expect(referenceDraftDisplay('project_gone', 'project', () => missingObjectLabel)).toBe(missingObjectLabel)
    expect(referenceDraftDisplay('Gar', 'project', labelFor)).toBe('Gar')
    expect(unresolvedReferenceMessage('project', ' Gar ')).toBe('Pick a project from the list for "Gar".')
  })

  it('keeps only ids in a reference-list draft, and names the entries that are not', () => {
    expect(referenceListDraftIds(['person_alex', 'person_alex', 'Alex Example', 7], 'person')).toEqual(['person_alex'])
    expect(referenceListDraftIds('person_alex', 'person')).toEqual([])
    expect(nonIdReferenceListEntries(['person_alex', 'Alex Example (person_alex)'], 'person')).toEqual(['Alex Example (person_alex)'])
  })
})
