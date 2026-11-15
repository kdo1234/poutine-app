import { expect, vi } from 'vitest'
import { pendingSavesSettled } from '../app/pendingSaves'
import { createNote } from '../domain/markdown'
import { kindFromObjectReferenceId, objectReferenceMarkdown } from '../domain/objectReferenceLinks'
import type { NoteRecord, WorkspaceObject } from '../domain/types'
import { fakeObjectRepository } from './fakeObjectRepository'
import { loadObjectReferrerObjects, type LoadObjectReferrers } from '../app/objectReferrerObjects'
import { createSqliteIndex } from './nodeSqliteIndex'
import type { SaveManyRequest } from '../app/objectMutationCoordinator'
import { testReadModelReader } from './readModelTestClient'

export function noteReferencingMergedObject(
  targetId: string,
  label: string,
  fields: Partial<NoteRecord> = {},
): NoteRecord {
  return {
    ...createNote('Ref', objectReferenceMarkdown({ id: targetId, kind: kindFromObjectReferenceId(targetId) ?? 'note', title: label })),
    id: 'note_ref',
    ...fields,
  }
}

export function expectMergeRequestIncludesNoteReferenceUpdate(
  request: SaveManyRequest,
  previous: NoteRecord,
  expectedObject: Record<string, unknown>,
) {
  expect(request.source).toBe('orchestrator')
  expect(request.mutations).toEqual(expect.arrayContaining([
    expect.objectContaining({
      type: 'save',
      kind: 'note',
      previous,
      object: expect.objectContaining({
        id: previous.id,
        ...expectedObject,
      }),
      errorPath: `note/${previous.id}.md`,
    }),
  ]))
}

/**
 * A referrer loader over a real read model holding `objects` (the merge finds
 * referrers through the object_refs index, then hydrates each from its "file").
 */
export async function indexedReferrerLoader(objects: WorkspaceObject[]): Promise<LoadObjectReferrers> {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  const repository = fakeObjectRepository(objects)
  const readModel = testReadModelReader(index)
  return (ids) => loadObjectReferrerObjects(readModel, repository.getObjectResult, ids)
}

/** A merge whose answer and delete are held by the test: quit (`pendingSavesSettled`) holds nothing while the dialog is open,
 *  and holds from the answer on until the delete of the merged-away object finishes. */
export function heldMergeSteps() {
  let answerDialog: (id: string) => void = () => undefined
  let finishDelete: (ok: boolean) => void = () => undefined
  const confirm = vi.fn(() => new Promise<string | null>((resolve) => { answerDialog = resolve as (id: string) => void }))
  const runDeleteSet = vi.fn(() => new Promise<boolean>((resolve) => { finishDelete = resolve }))
  async function proveQuitHeld(merge: Promise<unknown>, keptId: string) {
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled())
    await pendingSavesSettled()
    answerDialog(keptId)
    await vi.waitFor(() => expect(runDeleteSet).toHaveBeenCalled())
    let settled = false
    void pendingSavesSettled().then(() => { settled = true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    finishDelete(true)
    await merge
    await pendingSavesSettled()
  }
  return { confirm, runDeleteSet, proveQuitHeld }
}
