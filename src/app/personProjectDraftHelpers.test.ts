import { describe, expect, it } from 'vitest'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { makePersonProjectDraftHelpers } from './personProjectDraftHelpers'

function helpers(personLabel: string, projectLabel: string) {
  return makePersonProjectDraftHelpers({
    personById: new Map(),
    projectById: new Map(),
    projectReferenceLabel: () => projectLabel,
    personReferenceLabel: () => personLabel,
    draftField: ((_key: string, field: string, fallback: unknown) => ({ firstName: 'Alex', lastName: 'Smith' } as Record<string, unknown>)[field] ?? fallback) as never,
  })
}

describe('panel names for a new draft, whose id the index does not know', () => {
  it('a project panel shows no name for an unindexed id, an empty answer or Missing, and the label otherwise', () => {
    for (const label of ['', 'project_new', missingObjectLabel]) expect(helpers('', label).panelProjectName({ projectId: 'project_new' })).toBe('')
    expect(helpers('', 'Garden').panelProjectName({ projectId: 'project_new' })).toBe('Garden')
  })

  it('a person panel falls back to the drafted first and last name, never Missing', () => {
    for (const label of ['', 'person_new', missingObjectLabel]) expect(helpers(label, '').panelPersonName({ personId: 'person_new' })).toBe('Alex Smith')
    expect(helpers('Alex Jones', '').panelPersonName({ personId: 'person_new' })).toBe('Alex Jones')
  })
})
