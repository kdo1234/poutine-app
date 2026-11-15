// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { projectRecordFixture } from '../test/recordFixtures'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import { projectNameAvailabilityFromReadModel } from './projectNameReadModel'

describe('project name availability from the read model', () => {
  it('checks names against every indexed project, not a capped list', async () => {
    const index = await createSqliteIndex()
    const crowd = Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` }))
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        ...crowd,
        projectRecordFixture({ id: 'project_zulu', name: 'Zulu' }),
        projectRecordFixture({ id: 'project_retired', name: 'Retired', archived: true }),
      ],
    })
    const availability = projectNameAvailabilityFromReadModel(testReadModelView(index))

    expect(availability('zulu', {})).toBe('taken')
    expect(availability('Project 299', { selfId: 'project_p1' })).toBe('taken')
    expect(availability('ZULU', { selfId: 'project_zulu' })).toBe('available')
    expect(availability('Yankee', {})).toBe('available')
    // An archived project's name is free: ids are minted, so no name collides with a file id (L10N-1).
    expect(availability('Retired', { selfId: 'project_p2' })).toBe('available')
    expect(availability('Retired', {})).toBe('available')
    // A project whose record is not at hand keeps its own current name.
    expect(availability('Zulu', { selfName: 'zulu' })).toBe('available')
    expect(availability('Zulu', { selfName: 'Yankee' })).toBe('taken')
  })

  it('treats names that differ only by Unicode case or composition as duplicates', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [projectRecordFixture({ id: 'project_ubung', name: 'Übung' }), projectRecordFixture({ id: 'project_strasse', name: 'Straße' })] })
    const availability = projectNameAvailabilityFromReadModel(testReadModelView(index))

    expect(availability('ÜBUNG', {})).toBe('taken')
    expect(availability('U\u0308bung', {})).toBe('taken')
    expect(availability('strasse', {})).toBe('taken')
    expect(availability('Straße', { selfName: 'STRASSE' })).toBe('available')
  })

  it('is unknown when the read model cannot answer (fails closed)', () => {
    expect(projectNameAvailabilityFromReadModel(null)('Zulu', {})).toBe('unknown')
    const broken = fakeReadModelView({ objectIdsWithTitle: () => { throw new Error('closed') }, existingObjectIds: () => [] })
    expect(projectNameAvailabilityFromReadModel(broken)('Zulu', {})).toBe('unknown')
    // Not answered yet: unknown, never 'available'.
    expect(projectNameAvailabilityFromReadModel(fakeReadModelView({}))('Zulu', {})).toBe('unknown')
    // One folded-name query answers it: no derived-id lookup is waited on (L10N-1).
    const nameAnswered = fakeReadModelView({ objectIdsWithTitle: () => [] })
    expect(projectNameAvailabilityFromReadModel(nameAnswered)('Zulu', {})).toBe('available')
  })

  it('accepts a name in any script and keeps distinct non-Latin names apart (L10N-1)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [projectRecordFixture({ id: 'project_a1b2c3d4', name: 'Q1 東京' })] })
    const availability = projectNameAvailabilityFromReadModel(testReadModelView(index))

    for (const name of ['日本語', 'Проект', 'مشروع', 'Ελλάδα', 'Q1 大阪']) expect(availability(name, {})).toBe('available')
    expect(availability('Q1 東京', {})).toBe('taken')
  })
})
