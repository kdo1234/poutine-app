import { kindMapFixture } from '../test/kindMapFixture'
import type { KindRecords } from '../domain/workspaceObjects'
import { describe, expect, it } from 'vitest'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture } from '../test/recordFixtures'
import { makeObjectReferenceExists, makeObjectReferenceLabel } from './objectReferenceLabel'
import { listPersonSummariesFromReadModel, mergedAwayPersonSurvivorId, personNameForIdFromReadModel, personSummaryForIdFromReadModel } from './personReferenceReadModel'

describe('personReferenceReadModel', () => {
  it('returns null or empty lists when the person read model is unavailable', () => {
    expect(personSummaryForIdFromReadModel(null, 'person_alex', '2026-06-29')).toBeNull()
    expect(listPersonSummariesFromReadModel(null, 'Alex', '2026-06-29')).toEqual([])
  })

  it('looks up a person summary by id through the person read model', async () => {
    // Al sorts first, so a limit-1 list that ignored the id would not be Alex. Alex is archived.
    const view = testReadModelView(await testVaultReadModelOf([
      personRecordFixture({ id: 'person_al', firstName: 'Al', lastName: 'Other' }),
      personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example', archived: true }),
    ]))

    expect(personSummaryForIdFromReadModel(view, 'person_alex', '2026-06-29')).toMatchObject({
      id: 'person_alex',
      firstName: 'Alex',
      lastName: 'Example',
    })
    expect(personSummaryForIdFromReadModel(view, 'person_missing', '2026-06-29')).toBeNull()
  })

  it('lists person summaries for reference resolution through the person read model', async () => {
    const view = testReadModelView(await testVaultReadModelOf([
      personRecordFixture({ id: 'person_al', firstName: 'Al', lastName: 'Other' }),
      personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example' }),
      personRecordFixture({ id: 'person_old', firstName: 'Alex', lastName: 'Old', archived: true }),
    ]))

    expect(listPersonSummariesFromReadModel(view, 'Alex', '2026-06-29').map((person) => person.id)).toEqual([
      'person_alex',
      'person_old',
    ])
  })

  it('resolves person display names by id over a real read model (the reference resolution)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example' }), { ...personRecordFixture({ id: 'person_old', firstName: 'Old', lastName: 'Friend' }), archived: true }] })

    expect(personNameForIdFromReadModel(testReadModelView(index), 'person_alex')).toBe('Alex Example')
    expect(personNameForIdFromReadModel(testReadModelView(index), 'person_old')).toBe('Old Friend')
    expect(personNameForIdFromReadModel(testReadModelView(index), 'person_missing')).toBe('Missing')
    expect(personNameForIdFromReadModel(null, 'person_alex')).toBe('person_alex')
  })

  it('a merged-away id shows its survivor', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example', mergedIds: ['person_gone'] })] })
    expect(personNameForIdFromReadModel(testReadModelView(index), 'person_gone')).toBe('Alex Example')
  })

  it('a gone person with no survivor is Missing', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example' })] })
    expect(personNameForIdFromReadModel(testReadModelView(index), 'person_nobody')).toBe('Missing')
  })

  it('resolves a merged-away person id to the survivor, and not a live person (FR74)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [
      personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example', mergedIds: ['person_gone', 'person_kept'] }),
      personRecordFixture({ id: 'person_kept', firstName: 'Old', lastName: 'Friend' }),
    ] })
    const view = testReadModelView(index)
    expect(mergedAwayPersonSurvivorId(view, 'person_gone')).toBe('person_alex')
    expect(mergedAwayPersonSurvivorId(view, 'person_kept')).toBeNull()
    expect(mergedAwayPersonSurvivorId(view, 'person_alex')).toBeNull()
    expect(mergedAwayPersonSurvivorId(view, 'task_old')).toBeNull()
    expect(mergedAwayPersonSurvivorId(null, 'person_gone')).toBeNull()
    expect(personNameForIdFromReadModel(view, 'person_gone')).toBe('Alex Example')
    expect(personNameForIdFromReadModel(view, 'person_kept')).toBe('Old Friend')

    const records = {
      readModel: view, records: kindMapFixture<KindRecords>(() => []), tasks: [], notes: [],
    }
    expect(makeObjectReferenceExists(records)('person_gone')).toBe(true)
    expect(makeObjectReferenceExists(records)('person_missing')).toBe(false)
    expect(makeObjectReferenceLabel(records)('person_gone')).toBe('Alex Example')
  })
})
