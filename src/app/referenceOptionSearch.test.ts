// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createBlankCardRecord } from '../domain/cards'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { projectRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'
import { transcriptReferenceLabel } from '../domain/references'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { createReferenceSearches, resolvedReferenceFromReadModel } from './referenceOptionSearch'
import { objectReferenceResolutionFor } from './objectReferenceResolution'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'

async function seedIndexedVault() {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({
    root: '',
    objects: [
      ...Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` })),
      projectRecordFixture({ id: 'project_zephyr', name: 'Zephyr Launch' }),
      projectRecordFixture({ id: 'project_old', name: 'Zephyr Old', archived: true }),
      createBlankObjectRecord('team', { id: 'team_platform', name: 'Platform' }),
      createBlankCardRecord({ id: 'card_softmax', front: 'What is softmax?', back: 'A normalizer.' }),
      createBlankObjectRecord('study', { id: 'study_softmax', slug: 'softmax' }),
    ],
  })
  return index
}

// The tests only read this vault, so it is indexed once; each call gets its own read-model view over it.
let indexedVaultIndex: Awaited<ReturnType<typeof seedIndexedVault>>
beforeAll(async () => {
  indexedVaultIndex = await seedIndexedVault()
})

async function indexedVault() {
  return testReadModelView(indexedVaultIndex)
}

describe('read-model reference searches', () => {
  it('gives every referenced kind bounded options from the read model, keyed only by kind', async () => {
    const searches = createReferenceSearches(await indexedVault())

    expect(searches.forKind('project')('zephyr', 25).map((reference) => reference.id)).toEqual(['project_zephyr'])
    expect(searches.forKind('team')('plat', 25).map((reference) => reference.title)).toEqual(['Platform'])
    expect(searches.forKind('card')('softmax', 25).map((reference) => reference.id)).toEqual(['card_softmax'])
    expect(searches.forKind('study')('softmax', 25).map((reference) => reference.id)).toEqual(['study_softmax'])
    expect(searches.forKind('project')('', 25)).toHaveLength(25)
  })

  it('answers a choosing moment\'s text and labels with single-object lookups, beyond any list cap', async () => {
    const view = await indexedVault()
    const searches = createReferenceSearches(view)

    expect(searches.idsForText('project', 'project 299')).toEqual(['project_p299'])
    expect(searches.idsForText('project', 'project_p299')).toEqual(['project_p299'])
    expect(searches.idsForText('project', 'project_missing')).toEqual([])
    expect(searches.idsForText('team', 'platform')).toEqual(['team_platform'])

    expect(searches.labelForId('project', 'project_p299')).toBe('Project 299')
    expect(searches.labelForId('team', 'team_missing')).toBe(missingObjectLabel)
    expect(resolvedReferenceFromReadModel(view, 'team', 'team_missing')).toMatchObject({ title: missingObjectLabel, exists: false })
    expect(resolvedReferenceFromReadModel(view, 'project', 'project_p299')).toMatchObject({ title: 'Project 299', exists: true })
  })

  it('labels kinds whose schema names a reference-label date field by date and name, and resolves those labels beyond any list cap', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => transcriptRecordFixture({ id: `transcript_t${position}`, name: `Sync ${position}`, date: '2026-05-01' }))
    const standup = transcriptRecordFixture({ id: 'transcript_standup', name: 'Standup', date: '2026-05-10' })
    const standupTwo = transcriptRecordFixture({ id: 'transcript_standup_2', name: 'Standup', date: '2026-05-11' })
    const unnamed = transcriptRecordFixture({ id: 'transcript_unnamed', name: '', date: '2026-05-12' })
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [...crowd, standup, standupTwo, unnamed] })
    const searches = createReferenceSearches(testReadModelView(index))
    const standupLabel = transcriptReferenceLabel(standup.id, [standup])

    expect(standupLabel).toMatch(/·/)
    expect(searches.labelForId('transcript', 'transcript_standup')).toBe(standupLabel)
    expect(searches.labelForId('transcript', 'transcript_unnamed')).toBe(transcriptReferenceLabel(unnamed.id, [unnamed]))
    expect(searches.forKind('transcript')('standup', 25).map((reference) => reference.title)).toEqual(expect.arrayContaining([standupLabel]))
    // The field shows the dated label; searching with it finds the object by its name part.
    expect(searches.forKind('transcript')(standupLabel, 25).map((reference) => reference.title)).toEqual(expect.arrayContaining([standupLabel]))
    expect(searches.idsForText('transcript', standupLabel)).toEqual(['transcript_standup'])
    expect(searches.idsForText('transcript', transcriptReferenceLabel(standupTwo.id, [standupTwo]))).toEqual(['transcript_standup_2'])
    expect(searches.idsForText('transcript', transcriptReferenceLabel(unnamed.id, [unnamed]))).toEqual(['transcript_unnamed'])
    expect(searches.idsForText('transcript', 'transcript_t299')).toEqual(['transcript_t299'])
    // A kind without a reference-label date field (task due dates, projects) keeps plain titles.
    expect(createReferenceSearches(await indexedVault()).labelForId('project', 'project_zephyr')).toBe('Zephyr Launch')
  })

  it('resolves an unnamed dated object\'s date label before any picker or label has shown it (READ-1)', async () => {
    const unnamed = transcriptRecordFixture({ id: 'transcript_unnamed', name: '', date: '2026-05-12' })
    const named = transcriptRecordFixture({ id: 'transcript_named', name: 'Retro', date: '2026-05-12' })
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [named, unnamed] })
    const label = transcriptReferenceLabel(unnamed.id, [unnamed])

    expect(label).not.toMatch(/·/)
    expect(createReferenceSearches(testReadModelView(index)).idsForText('transcript', label)).toEqual(['transcript_unnamed'])
  })

  it('matches dictated names against the kind\'s name candidates', async () => {
    const searches = createReferenceSearches(await indexedVault())
    expect(searches.dictationMatch('team', 'platfrom')).toBe('Platform')
    expect(searches.dictationMatch('project', 'zephyr lunch')).toBe('Zephyr Launch')
    expect(searches.dictationMatch('team', 'nothing like it at all')).toBe('')
  })

  it('matches a dictated name to an object older than any recents page (recall does not depend on recency)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        projectRecordFixture({ id: 'project_quasar', name: 'Quasar Migration', updatedAt: '2020-01-01T00:00:00.000Z' }),
        ...Array.from({ length: 1500 }, (_, position) => projectRecordFixture({ id: `project_s${position}`, name: `Sprint ${position}`, updatedAt: '2026-09-01T00:00:00.000Z' })),
      ],
    })
    const searches = createReferenceSearches(testReadModelView(index))
    expect(searches.dictationMatch('project', 'quasar migrashun')).toBe('Quasar Migration')
    expect(searches.dictationMatch('project', 'quasar')).toBe('')
  })

  it('answers nothing without a read model (fails closed)', () => {
    const searches = createReferenceSearches(null)
    expect(searches.forKind('project')('zephyr', 25)).toEqual([])
    expect(searches.idsForText('project', 'Zephyr Launch')).toEqual([])
    expect(searches.dictationMatch('project', 'zephyr')).toBe('')
  })

  it('answers every holder of a shared title, so a chooser can say ambiguous (KIND-3)', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [
      projectRecordFixture({ id: 'project_garden_a', name: 'Garden' }),
      projectRecordFixture({ id: 'project_garden_b', name: 'Garden' }),
    ] })
    const ids = createReferenceSearches(testReadModelView(index)).idsForText('project', 'garden')
    expect([...ids].sort()).toEqual(['project_garden_a', 'project_garden_b'])
  })
})

describe('an unavailable read model is reported, never passed off as no results (READ-5)', () => {
  it('a failing query makes the searches unavailable with the shared message', () => {
    const failing = fakeReadModelView({
      globalSearchRows: () => { throw new Error('database closed') },
      globalSearchRowsByIds: () => { throw new Error('database closed') },
    })
    const searches = createReferenceSearches(failing)
    const search = searches.forKind('project')
    expect(search('plan', 10)).toEqual([])
    expect(search.unavailable?.()).toBe(true)
    expect(searches.labelForId('project', 'project_x')).toBe('')
    expect(createReferenceSearches(fakeReadModelView({})).labelForId('project', 'project_x')).toBe('')
    expect(createReferenceSearches(fakeReadModelView({ globalSearchRowsByIds: () => [] })).labelForId('project', 'project_gone')).toBe(missingObjectLabel)
    expect(searches.available).toBe(false)
    const resolution = objectReferenceResolutionFor(failing)
    resolution.forKind('project').labelFor('project_x')
    expect(resolution.error).toBe(readModelUnavailableMessage)
  })
})
