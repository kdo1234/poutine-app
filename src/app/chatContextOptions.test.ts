// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { testReadModelView } from '../test/readModelTestClient'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'
import { chatContextOptionsFromReadModel } from './chatContextOptions'
import { referenceSearchesFor } from './referenceOptionSearch'
import { objectPickerSizes } from '../domain/objectPickerSizes'

describe('chat context options from the read model', () => {
  it('offers the current object first, then a bounded page of recent objects, beyond any loaded list', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        ...Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}`, updatedAt: `2026-01-01T00:00:${String(position % 60).padStart(2, '0')}.000Z` })),
        personRecordFixture({ id: 'person_ana', firstName: 'Ana', lastName: 'Example' }),
        noteRecordFixture({ id: 'note_plan', body: 'Plan\nsecond line' }),
        transcriptRecordFixture({ id: 'transcript_standup', name: 'Standup', date: '2026-05-10' }),
      ],
    })
    const options = chatContextOptionsFromReadModel(referenceSearchesFor(testReadModelView(index)))

    const projects = options('project', 'project_p7')
    expect(projects[0]).toEqual({ id: 'project_p7', label: 'Project 7' })
    expect(projects.length).toBeLessThanOrEqual(objectPickerSizes.chatContext + 1)
    expect(options('person', 'person_ana')).toEqual([{ id: 'person_ana', label: 'Ana Example' }])
    expect(options('note', 'note_plan')).toEqual([{ id: 'note_plan', label: 'Plan' }])
    expect(options('transcript', 'transcript_standup')[0]?.label).toMatch(/· Standup$/)
  })

  it('a context id that\'s gone is labelled Missing', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [projectRecordFixture({ id: 'project_here', name: 'Here' })] })
    const options = chatContextOptionsFromReadModel(referenceSearchesFor(testReadModelView(index)))
    expect(options('project', 'project_gone')[0]).toEqual({ id: 'project_gone', label: 'Missing' })
  })

  it('offers only the current object without a read model (fails closed)', () => {
    expect(chatContextOptionsFromReadModel(referenceSearchesFor(null))('person', 'person_ana')).toEqual([{ id: 'person_ana', label: '' }])
  })
})
