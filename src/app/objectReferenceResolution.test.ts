// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fakeReadModelView } from '../test/readModelTestClient'
import { projectRecordFixture } from '../test/recordFixtures'
import { readModelReferenceResolution } from '../test/referenceResolutionFixtures'
import { indexedReferenceLabel, objectReferenceResolutionFor } from './objectReferenceResolution'

describe('reference labels', () => {
  it('a confirmed miss is Missing, never the id', async () => {
    const resolution = await readModelReferenceResolution([projectRecordFixture({ id: 'project_here', name: 'Here' })])
    const projects = resolution.forKind('project')
    expect(projects.labelFor('project_here')).toBe('Here')
    expect(projects.labelFor('project_gone')).toBe('Missing')
    expect(indexedReferenceLabel(projects, 'project_gone')).toBe('')
  })

  it('an answer not back yet is empty', () => {
    const pending = fakeReadModelView({ globalSearchRowsByIds: () => { throw new Error('not yet') } })
    expect(objectReferenceResolutionFor(pending).forKind('project').labelFor('project_x')).toBe('')
  })

  it('typed text comes back unchanged', async () => {
    const resolution = await readModelReferenceResolution([])
    expect(resolution.forKind('project').labelFor('Launch plan')).toBe('Launch plan')
  })
})
