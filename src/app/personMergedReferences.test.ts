// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createWorkspaceIndex } from '../test/nodeSqliteIndex'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'
import { testReadModelReader, testReadModelView } from '../test/readModelTestClient'
import { fakeObjectRepository } from '../test/fakeObjectRepository'
import type { WorkspaceObject } from '../domain/types'
import { personRelatedSectionModels } from './personPanelModel'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import { personNameForIdFromReadModel } from './personReferenceReadModel'
import { runPersonMergeConvergence } from './personMergeConvergence'
import type { ObjectMutationReport, SaveManyRequest } from './objectMutationCoordinator'

// References that arrive after a merge (another device saved them offline, naming the
// merged-away id) are read as the survivor everywhere, block deleting the survivor, and
// are rewritten to the survivor by a convergent pass after the next reindex.

const survivor = personRecordFixture({ id: 'person_s0000000', firstName: 'Sam', lastName: 'Survivor', emails: ['sam@example.com'], mergedIds: ['person_l0000000'] })
const loserId = 'person_l0000000'
const lateNote = noteRecordFixture({ id: 'note_late', body: 'Offline note', people: [loserId], updatedAt: '2026-03-01T00:00:00.000Z' })
const ownedProject = projectRecordFixture({ id: 'project_owned', name: 'Owned', ownerId: loserId })
const memberProject = projectRecordFixture({ id: 'project_member', name: 'Member', members: [loserId] })
const transcript = transcriptRecordFixture({ id: 'transcript_late', name: 'Call', participants: [loserId] })

async function vault(objects: WorkspaceObject[]) {
  const { index } = await createWorkspaceIndex('/vault', [], [], objects)
  return index
}

describe('references to a merged-away person', () => {
  it('show on the survivor\'s person panel (related notes, projects, transcripts)', async () => {
    const view = testReadModelView(await vault([survivor, lateNote, ownedProject, memberProject, transcript]))
    const sections = personRelatedSectionModels({
      personId: survivor.id,
      filterKey: `person:${survivor.id}`,
      readModel: view,
      filtersByKind: { task: {}, note: {}, project: {}, transcript: {}, source: {} },
      configs: objectKindRelatedSections('person'),
    })
    const idsOf = (kind: string) => sections.find((section) => section.relatedKind === kind)?.records.map((record) => record.id).sort()
    expect(idsOf('note')).toEqual(['note_late'])
    expect(idsOf('project')).toEqual(['project_member', 'project_owned'])
    expect(idsOf('transcript')).toEqual(['transcript_late'])
  })

  it('are labelled with the survivor\'s name', async () => {
    const view = testReadModelView(await vault([survivor]))
    // The answer arrives through the view's cache: ask, then read again.
    personNameForIdFromReadModel(view, loserId)
    await vi.waitFor(() => expect(personNameForIdFromReadModel(view, loserId)).toBe('Sam Survivor'))
  })

  it('are rewritten to the survivor by the convergent pass, the same on every device', async () => {
    const lateTask = taskRecordFixture({ id: 'task_late', assignees: [loserId], updatedAt: '2026-03-02T00:00:00.000Z' })
    const objects = [survivor, lateNote, lateTask]
    const readModel = testReadModelReader(await vault(objects))
    const run = async () => {
      const save = vi.fn(async (_request: SaveManyRequest): Promise<ObjectMutationReport> => ({ ok: true, entries: [], pending: [], succeeded: [], failed: [], rolledBack: [], unreconciledObjectIds: [] }))
      await runPersonMergeConvergence({
        readModel,
        loadObject: fakeObjectRepository(objects).getObjectResult,
        saveManyObjectMutations: save,
        personFileAbsent: async (id) => id === loserId,
      })
      return save.mock.calls.flatMap(([request]) => request.mutations)
    }
    const first = await run()
    const saved = Object.fromEntries(first.flatMap((mutation) => (mutation.type === 'save' ? [[mutation.object.id, mutation.object]] : [])))
    expect(Object.keys(saved).sort()).toEqual(['note_late', 'task_late'])
    expect(saved.note_late).toMatchObject({ people: [survivor.id], updatedAt: lateNote.updatedAt })
    expect(saved.task_late).toMatchObject({ assignees: [survivor.id], updatedAt: lateTask.updatedAt })
    // Deterministic: another device computes byte-identical writes.
    expect(await run()).toEqual(first)
  })

  it('wait when a referrer can\'t be read (fail closed)', async () => {
    const objects = [survivor, lateNote]
    const save = vi.fn(async (_request: SaveManyRequest): Promise<ObjectMutationReport> => ({ ok: true, entries: [], pending: [], succeeded: [], failed: [], rolledBack: [], unreconciledObjectIds: [] }))
    const result = await runPersonMergeConvergence({
      readModel: testReadModelReader(await vault(objects)),
      loadObject: fakeObjectRepository(objects, { unparseable: ['note_late'] }).getObjectResult,
      saveManyObjectMutations: save,
      personFileAbsent: async () => true,
    })
    expect(save).not.toHaveBeenCalled()
    expect(result.deferred).toBe('referrers-unknown')
  })
})
