import type { NoteRecord, ReportRecord, TaskRecord } from '../domain/types'
import type { ObjectRepository } from '../services/objectRepository'
import { isReadModelUnavailableError, type ReadModelReader } from '../services/readModel/client/types'
import { registerNoteCheckboxProjectionDeps, type NoteCheckboxProjectionDeps } from './noteCheckboxProjection'
import { publishDeadTaskLinkNotice } from './appNoticeStore'
import { objectDeletedLocally } from '../services/localObjectMergeHints'
import { createObjectMutationCoordinator, saveObjectRequest, type ObjectMutationCoordinator, throwIfMutationFailed } from './objectMutationCoordinator'
import { makeWorkspaceObjectMutations } from './workspaceObjectMutations'
import { readModelAncestorIdsOf, readModelSubtreeHeightOf } from './objectHierarchyReadModel'
import { appErrorDetailEntry } from '../services/vaultFileErrorMessage'

type Input = Parameters<typeof makeWorkspaceObjectMutations>[0] & {
  objectRepository?: Pick<ObjectRepository, 'cacheObject' | 'invalidate'> & Partial<Pick<ObjectRepository, 'getObject' | 'peekObject'>>
  /** The vault's read model (the notes that link a saved task). Absent: no projection. */
  readModel: ReadModelReader | null
  /** The vault's current user (a checkbox that reopens a task may make it theirs). */
  currentUserId?: string
}
type Result = ReturnType<typeof makeWorkspaceObjectMutations>

interface RefBag {
  objectMutationCoordinatorRef: { current: ObjectMutationCoordinator | null }
}

export function setupWorkspaceObjectMutationCoordinator(input: Input, refs: RefBag): Result {
  const result = makeWorkspaceObjectMutations(input)
  /** Saves through the coordinator; a failed save throws its reason. */
  const saveOrThrow = async (kind: 'note' | 'report' | 'task', next: NoteRecord | ReportRecord | TaskRecord, previous: NoteRecord | ReportRecord | TaskRecord, fallback: string) => {
    const report = await coordinator.save(saveObjectRequest(kind, next, previous, 'orchestrator'))
    throwIfMutationFailed(report, fallback)
  }
  // Saved tasks re-project their status into closed notes that link them; ticked linked
  // checkboxes patch their tasks (TIN1).
  const noteProjectionDeps = (): NoteCheckboxProjectionDeps | null => {
    const readModel = input.readModel
    const getObject = input.objectRepository?.getObject
    if (!readModel || !getObject) return null
    return {
      vaultPath: input.vaultPath,
      // No index loaded yet: no linking notes to project into (as before); a failing read is reported.
      linksTo: async (taskId) => {
        try {
          return await readModel.query('objectLinksTo', { toId: taskId })
        } catch (error) {
          if (isReadModelUnavailableError(error)) return []
          throw error
        }
      },
      loadBody: async (kind, id) => (await getObject(kind, id)) as NoteRecord | ReportRecord | null,
      deletedLocally: (noteId) => objectDeletedLocally(input.localObjectMergeHintsRef.current, noteId, input.vaultId ?? ''),
      saveBody: (kind, previous, next) => saveOrThrow(kind, next, previous, `the ${kind} could not be saved`),
      onError: (message) => input.showAppError(appErrorDetailEntry('note', message)),
      loadTask: async (taskId) => (await getObject('task', taskId)) as TaskRecord | null,
      saveTask: (previous, next) => saveOrThrow('task', next, previous, `Unable to save task "${next.name}".`),
      currentUserId: input.currentUserId,
      onDeadTaskLink: publishDeadTaskLinkNotice,
    }
  }
  const coordinator = createObjectMutationCoordinator({
    currentObjectById: (objectId) => input.workspaceObjectsRef.current.find((object) => object.id === objectId),
    upsertWorkspaceObject: result.upsertWorkspaceObject,
    removeWorkspaceObjectFromState: result.removeWorkspaceObjectFromState,
    markWorkspaceObjectPersisted: result.markWorkspaceObjectPersisted,
    persistWorkspaceObject: result.persistWorkspaceObject,
    deletedHere: (objectId) => objectDeletedLocally(input.localObjectMergeHintsRef.current, objectId, input.vaultId ?? ''),
    invalidateWorkspaceObject: (kind, objectId) => input.objectRepository?.invalidate(kind, objectId),
    flushWrites: input.vaultWriteCoordinator.flush,
    ancestorIdsOf: readModelAncestorIdsOf(input.readModel),
    subtreeHeightOf: readModelSubtreeHeightOf(input.readModel),
  })
  registerNoteCheckboxProjectionDeps(noteProjectionDeps)
  refs.objectMutationCoordinatorRef.current = coordinator
  return result
}
