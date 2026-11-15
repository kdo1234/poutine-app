import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { vaultPathForObject } from '../domain/objectSchemas'
import { assertNotPartialRowRecord } from '../services/readModel/partialRowRecords'
import type { SaveObjectOptions } from '../services/vaultSaveBoundary'
import { parentWriteRefusal, type AncestorIdsOf, type SubtreeHeightOf } from '../domain/selfParentWrite'
import { trackPendingSave } from './pendingSaves'
import { errorMessageOr } from '../domain/errors.ts'
import { errorCode } from '../domain/errorText/errorCore.ts'

export type ObjectMutationSource =
  | 'panel-autosave'
  | 'panel-close'
  | 'manual-save'
  | 'test-flush'
  | 'drag-drop'
  | 'quick-entry'
  | 'orchestrator'
  | 'sync-restore'
  | 'lazy-load'
  | 'external-writer'
  | 'bootstrap'

type ObjectMutationState =
  | 'pending'
  | 'optimistic-applied'
  | 'persisted'
  | 'failed'
  | 'rolled-back'
  | 'externally-applied'

export type ObjectMutationOperation = 'save' | 'delete' | 'discard-unsaved' | 'external-apply'

export interface ObjectMutationError {
  path?: string
  objectId?: string
  kind?: ObjectKind
  source: ObjectMutationSource
  message: string
  /** The thrown error's code (an errno such as ENOSPC, carried across IPC), when it had one. */
  code?: string
}

export interface ObjectMutationReportEntry {
  id: string
  batchId?: string
  generation: number
  kind: ObjectKind
  objectId: string
  operation: ObjectMutationOperation
  source: ObjectMutationSource
  state: ObjectMutationState
  path?: string
  error?: ObjectMutationError
}

export interface ObjectMutationReport {
  ok: boolean
  entries: ObjectMutationReportEntry[]
  pending: ObjectMutationReportEntry[]
  succeeded: ObjectMutationReportEntry[]
  failed: ObjectMutationReportEntry[]
  rolledBack: ObjectMutationReportEntry[]
  unreconciledObjectIds: string[]
}

export interface SaveObjectRequest {
  kind: ObjectKind
  object: WorkspaceObject
  source: ObjectMutationSource
  errorPath?: string
  draftKey?: string
  previous?: WorkspaceObject
  refreshDisplayedReferences?: boolean
  /** Create-if-absent: fail (and roll back) instead of overwriting an existing file with this id. */
  createOnly?: boolean
  /** FR82: a new file starts with this file's unknown keys and comments (`SaveObjectOptions.unknownFromPath`). */
  unknownFromPath?: string
  /**
   * Patch over disk (`SaveObjectOptions.fromDisk`, src/services/vaultSaveBoundary.ts): the file
   * written is derived from the object on disk when the write runs; `object` is the in-app
   * (optimistic) copy until the save's read-back replaces it.
   */
  fromDisk?: SaveObjectOptions['fromDisk']
  /** The sandboxed agent run whose bridge makes this write (its own write, FR87). */
  agentRunId?: string
}

interface DiscardUnsavedObjectRequest {
  kind: ObjectKind
  id: string
  source: ObjectMutationSource
}

export interface SaveManyRequest {
  source: ObjectMutationSource
  /**
   * All or nothing (Z6): when a mutation fails, every one before it that landed is written back
   * (a save to its `previous`), so a batch such as a reorder
   * never stays half-applied. The report keeps the failure and the write-backs.
   */
  allOrNothing?: true
  mutations: Array<{ type: 'save' } & Omit<SaveObjectRequest, 'source'>>
}

export type SaveManyMutation = SaveManyRequest['mutations'][number]
export type SaveManySaveMutation = Extract<SaveManyMutation, { type: 'save' }>

export function saveObjectRequest(
  kind: ObjectKind,
  object: WorkspaceObject,
  previous: WorkspaceObject | undefined,
  source: ObjectMutationSource,
  errorPath?: string,
): SaveObjectRequest {
  return { kind, object, previous, source, errorPath: errorPath ?? vaultPathForObject(kind, object.id) }
}

export function saveObjectMutationRequest(
  input: Omit<SaveManySaveMutation, 'type' | 'errorPath'> & { errorPath?: string },
): SaveManySaveMutation {
  return {
    type: 'save',
    ...input,
    errorPath: input.errorPath ?? vaultPathForObject(input.kind, input.object.id),
  }
}

export function saveManySaveMutation(
  kind: ObjectKind,
  object: WorkspaceObject,
  previous: WorkspaceObject,
  errorPath?: string,
): SaveManySaveMutation {
  return saveObjectMutationRequest({
    kind,
    object,
    previous,
    errorPath,
  })
}

export interface ObjectMutationCoordinator {
  save(request: SaveObjectRequest): Promise<ObjectMutationReport>
  discardUnsaved(request: DiscardUnsavedObjectRequest): ObjectMutationReport
  saveMany(request: SaveManyRequest): Promise<ObjectMutationReport>
  publishLoadedObject(request: { kind: ObjectKind; object: WorkspaceObject; source?: ObjectMutationSource }): ObjectMutationReport
  invalidateObject(request: { kind: ObjectKind; id: string; source?: ObjectMutationSource }): ObjectMutationReport
  reconcileExternalObjectWrite(request: { kind: ObjectKind; object: WorkspaceObject; source: 'external-writer' | 'bootstrap'; path?: string }): ObjectMutationReport
  flush(): Promise<ObjectMutationReport>
}

export interface ObjectMutationCoordinatorDeps {
  currentObjectById: (objectId: string) => WorkspaceObject | undefined
  upsertWorkspaceObject: (object: WorkspaceObject) => void
  removeWorkspaceObjectFromState: (objectId: string) => WorkspaceObject | undefined
  markWorkspaceObjectPersisted?: (objectId: string) => void
  persistWorkspaceObject: (kind: ObjectKind, object: WorkspaceObject, errorPath?: string, options?: SaveObjectOptions) => Promise<void>
  /** This window deleted the object and nothing has written it since. A save must not put it back (APP-4). */
  deletedHere?: (objectId: string) => boolean
  invalidateWorkspaceObject?: (kind: ObjectKind, objectId: string) => void
  flushWrites?: () => Promise<void>
  /** The vault-wide ancestry a new parent is checked against (SJ4: no writer saves a parent cycle).
   *  Every production coordinator passes it (concern check `project-parent-write`). */
  ancestorIdsOf?: AncestorIdsOf
  /** The moved object's sub-tree height, so a move cannot push its descendants past the depth limit. */
  subtreeHeightOf?: SubtreeHeightOf
}

let nextMutationId = 1

export function createObjectMutationCoordinator(deps: ObjectMutationCoordinatorDeps): ObjectMutationCoordinator {
  const latestGenerationByObjectId = new Map<string, number>()
  const entries: ObjectMutationReportEntry[] = []

  function nextGeneration(objectId: string) {
    const generation = (latestGenerationByObjectId.get(objectId) ?? 0) + 1
    latestGenerationByObjectId.set(objectId, generation)
    return generation
  }

  function isLatest(objectId: string, generation: number) {
    return latestGenerationByObjectId.get(objectId) === generation
  }

  function entryBase(
    kind: ObjectKind,
    objectId: string,
    operation: ObjectMutationOperation,
    source: ObjectMutationSource,
    generation: number,
    path?: string,
    batchId?: string,
  ): Omit<ObjectMutationReportEntry, 'state'> {
    return {
      id: `object_mutation_${nextMutationId++}`,
      batchId,
      generation,
      kind,
      objectId,
      operation,
      source,
      path,
    }
  }

  function pushEntry(entry: ObjectMutationReportEntry) {
    entries.push(entry)
    return makeEmptyObjectMutationReport([entry])
  }

  /** Undoes a landed mutation of an all-or-nothing batch (SaveManyRequest.allOrNothing). */
  function writeBack(mutation: SaveManyMutation, source: ObjectMutationSource, batchId: string): Promise<ObjectMutationReport> {
    // A mutation without its `previous` has nothing to write back.
    if (!mutation.previous) return Promise.resolve(makeEmptyObjectMutationReport([]))
    return save({ kind: mutation.kind, object: mutation.previous, previous: mutation.object, source, errorPath: mutation.errorPath }, batchId)
  }

  /** Saves of each object still running: closing the panel of an object whose first save is in flight must not drop it from state. */
  const savesInFlight = new Map<string, number>()

  async function save(request: SaveObjectRequest, batchId?: string): Promise<ObjectMutationReport> {
    const id = request.object.id
    savesInFlight.set(id, (savesInFlight.get(id) ?? 0) + 1)
    try {
      return await saveObject(request, batchId)
    } finally {
      const left = (savesInFlight.get(id) ?? 1) - 1
      if (left > 0) savesInFlight.set(id, left)
      else savesInFlight.delete(id)
    }
  }

  async function saveObject(request: SaveObjectRequest, batchId?: string): Promise<ObjectMutationReport> {
    if (deps.deletedHere?.(request.object.id)) return makeEmptyObjectMutationReport([])
    const localEntries: ObjectMutationReportEntry[] = []
    const previous = request.previous ?? deps.currentObjectById(request.object.id)
    const generation = nextGeneration(request.object.id)
    const base = entryBase(request.kind, request.object.id, 'save', request.source, generation, request.errorPath, batchId)
    // A record built from a read-model row (or saved over one: `previous`) is not a whole
    // object: refused before it reaches the in-app state or the file (STORE-4, READ-3).
    try {
      assertNotPartialRowRecord(request.kind, request.object)
      assertNotPartialRowRecord(request.kind, request.previous)
    } catch (error) {
      return pushEntry({ ...base, state: 'failed', error: mutationError(request.source, request.kind, request.object.id, request.errorPath, error) })
    }
    // A new parent that is the object itself or below it is refused for every writer (SJ4).
    if (deps.ancestorIdsOf && deps.subtreeHeightOf) {
      const pending = parentWriteRefusal(request.kind, request.object, previous, deps.ancestorIdsOf, deps.subtreeHeightOf)
      const refusal = pending instanceof Promise ? await pending : pending
      if (refusal) return pushEntry({ ...base, state: 'failed', error: mutationError(request.source, request.kind, request.object.id, request.errorPath, new Error(refusal)) })
    }
    deps.upsertWorkspaceObject(request.object)
    const optimisticEntry: ObjectMutationReportEntry = { ...base, state: 'optimistic-applied' }
    entries.push(optimisticEntry)
    localEntries.push(optimisticEntry)
    try {
      // Undefined until fromDisk runs. Null means the callback declined the write.
      let writtenBack: WorkspaceObject | null | undefined
      const attribution = request.agentRunId ? { agentRunId: request.agentRunId } : {}
      if (request.fromDisk) {
        const fromDisk = request.fromDisk
        await deps.persistWorkspaceObject(request.kind, request.object, request.errorPath, {
          ...attribution,
          fromDisk: (disk) => {
            const written = fromDisk(disk)
            writtenBack = written
            return written
          },
        })
      } else {
        const seeded = request.unknownFromPath ? { ...attribution, unknownFromPath: request.unknownFromPath } : attribution
        await deps.persistWorkspaceObject(request.kind, request.object, request.errorPath, request.createOnly ? { ...seeded, createOnly: true } : seeded)
      }
      if (isLatest(request.object.id, generation)) {
        if (writtenBack) {
          deps.upsertWorkspaceObject(writtenBack)
          deps.markWorkspaceObjectPersisted?.(request.object.id)
        } else if (writtenBack === null) {
          if (previous) deps.upsertWorkspaceObject(previous)
          else deps.removeWorkspaceObjectFromState(request.object.id)
        } else {
          deps.markWorkspaceObjectPersisted?.(request.object.id)
        }
      }
      const persistedEntry: ObjectMutationReportEntry = { ...base, state: 'persisted' }
      entries.push(persistedEntry)
      localEntries.push(persistedEntry)
      return makeEmptyObjectMutationReport(localEntries)
    } catch (error) {
      if (isLatest(request.object.id, generation)) {
        if (previous) deps.upsertWorkspaceObject(previous)
        else deps.removeWorkspaceObjectFromState(request.object.id)
        const rolledBackEntry: ObjectMutationReportEntry = { ...base, state: 'rolled-back' }
        entries.push(rolledBackEntry)
        localEntries.push(rolledBackEntry)
      }
      const failedEntry: ObjectMutationReportEntry = {
        ...base,
        state: 'failed',
        error: mutationError(request.source, request.kind, request.object.id, request.errorPath, error),
      }
      entries.push(failedEntry)
      localEntries.push(failedEntry)
      return makeEmptyObjectMutationReport(localEntries)
    }
  }

  const coordinator: ObjectMutationCoordinator = {
    save: (request) => save(request),
    discardUnsaved(request) {
      // A save in flight decides the object's fate: it persists it, or rolls its own state back if it fails.
      if (savesInFlight.has(request.id)) return makeEmptyObjectMutationReport([])
      const generation = nextGeneration(request.id)
      const base = entryBase(request.kind, request.id, 'discard-unsaved', request.source, generation)
      deps.removeWorkspaceObjectFromState(request.id)
      return pushEntry({ ...base, state: 'rolled-back' })
    },
    async saveMany(request) {
      const batchId = `object_mutation_batch_${nextMutationId++}`
      const reports: ObjectMutationReportEntry[] = []
      const landed: SaveManyMutation[] = []
      for (const mutation of request.mutations) {
        const report = await save({ ...mutation, source: request.source }, batchId)
        reports.push(...report.entries)
        if (!report.ok) {
          if (request.allOrNothing) {
            for (const done of landed.reverse()) reports.push(...(await writeBack(done, request.source, batchId)).entries)
          }
          break
        }
        landed.push(mutation)
      }
      return makeEmptyObjectMutationReport(reports)
    },
    publishLoadedObject(request) {
      const generation = latestGenerationByObjectId.get(request.object.id) ?? 0
      const current = deps.currentObjectById(request.object.id)
      if (generation > 0 && current && current !== request.object) {
        return pushEntry({
          ...entryBase(request.kind, request.object.id, 'external-apply', request.source ?? 'lazy-load', generation),
          state: 'failed',
          error: {
            kind: request.kind,
            objectId: request.object.id,
            source: request.source ?? 'lazy-load',
            message: 'Skipped stale lazy-loaded object publication.',
          },
        })
      }
      deps.upsertWorkspaceObject(request.object)
      return pushEntry({
        ...entryBase(request.kind, request.object.id, 'external-apply', request.source ?? 'lazy-load', generation),
        state: 'externally-applied',
      })
    },
    invalidateObject(request) {
      deps.invalidateWorkspaceObject?.(request.kind, request.id)
      return pushEntry({
        ...entryBase(request.kind, request.id, 'external-apply', request.source ?? 'manual-save', latestGenerationByObjectId.get(request.id) ?? 0),
        state: 'externally-applied',
      })
    },
    reconcileExternalObjectWrite(request) {
      const generation = nextGeneration(request.object.id)
      deps.upsertWorkspaceObject(request.object)
      deps.markWorkspaceObjectPersisted?.(request.object.id)
      return pushEntry({
        ...entryBase(request.kind, request.object.id, 'external-apply', request.source, generation, request.path),
        state: 'externally-applied',
      })
    },
    async flush() {
      try {
        await deps.flushWrites?.()
        return makeEmptyObjectMutationReport(entries)
      } catch (error) {
        return makeEmptyObjectMutationReport([{
          id: `object_mutation_${nextMutationId++}`,
          generation: 0,
          kind: 'task',
          objectId: 'flush',
          operation: 'external-apply',
          source: 'manual-save',
          state: 'failed',
          error: mutationError('manual-save', 'task', 'flush', undefined, error),
        }])
      }
    },
  }
  // Tracked for quit, a vault switch and a sync (E12): a save reads the ancestry of a parent change before it reaches the
  // write queue, and only the queue holds it after that. Every caller is covered, the `void` ones too.
  return {
    ...coordinator,
    save: (request) => trackPendingSave(coordinator.save(request)),
    saveMany: (request) => trackPendingSave(coordinator.saveMany(request)),
  }
}

export function makeEmptyObjectMutationReport(entries: ObjectMutationReportEntry[] = []): ObjectMutationReport {
  const pending = entries.filter((entry) => entry.state === 'pending')
  const succeeded = entries.filter((entry) => entry.state === 'persisted' || entry.state === 'externally-applied')
  const failed = entries.filter((entry) => entry.state === 'failed')
  const rolledBack = entries.filter((entry) => entry.state === 'rolled-back')
  return {
    ok: failed.length === 0 && pending.length === 0,
    entries,
    pending,
    succeeded,
    failed,
    rolledBack,
    unreconciledObjectIds: failed
      .filter((entry) => entry.state === 'failed')
      .map((entry) => entry.objectId),
  }
}

export { mutationFailure, mutationSucceeded, throwIfMutationFailed } from '../domain/mutationReportOutcome'

export function makeUnreconciledObjectMutationReport(objectIds: readonly string[]): ObjectMutationReport {
  return {
    ...makeEmptyObjectMutationReport(),
    ok: false,
    unreconciledObjectIds: [...objectIds],
  }
}

export function mergeObjectMutationErrors(
  current: readonly { path: string; message: string }[],
  nextErrors: readonly ObjectMutationError[],
): { path: string; message: string }[] {
  const byPath = new Map(current.map((error) => [error.path, error]))
  for (const error of nextErrors) {
    const path = error.path ?? (error.kind && error.objectId ? `${error.kind}:${error.objectId}` : error.objectId ?? error.source)
    byPath.set(path, { path, message: error.message })
  }
  return [...byPath.values()]
}

function mutationError(
  source: ObjectMutationSource,
  kind: ObjectKind,
  objectId: string,
  path: string | undefined,
  error: unknown,
): ObjectMutationError {
  return {
    path,
    kind,
    objectId,
    source,
    message: errorMessageOr(error, 'Object mutation failed.'),
    ...(errorCode(error) ? { code: errorCode(error) } : {}),
  }
}
