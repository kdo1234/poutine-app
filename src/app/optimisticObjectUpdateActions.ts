import type { MutableRefObject } from 'react'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, mutationFailure } from './objectMutationCoordinator'

export interface OptimisticObjectUpdateDeps {
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  objectFieldDraftsRef?: MutableRefObject<Record<string, Record<string, unknown>>>
  patchDraft?: (objectKey: string, field: string, value: unknown) => void
  clearDraftField?: (objectKey: string, field: string) => void
}

export interface OptimisticObjectUpdateRequest {
  kind: ObjectKind
  previous?: WorkspaceObject
  updated: WorkspaceObject
  errorPath?: string
  draftPatch?: Record<string, unknown>
}

type DraftSnapshotEntry =
  | { hadValue: true; value: unknown; optimisticValue: unknown }
  | { hadValue: false; optimisticValue: unknown }

export async function persistOptimisticObjectUpdate(
  deps: OptimisticObjectUpdateDeps,
  request: OptimisticObjectUpdateRequest,
) {
  const { previous, updated, draftPatch = {} } = request
  const previousDraft = snapshotDraftFields(deps.objectFieldDraftsRef?.current[updated.id], draftPatch)

  for (const [field, value] of Object.entries(draftPatch)) {
    deps.patchDraft?.(updated.id, field, value)
  }

  const report = await deps.saveObjectMutation(saveObjectRequest(request.kind, updated, previous, 'orchestrator', request.errorPath))
  const failed = mutationFailure(report)
  if (failed) {
    restoreDraftFieldsIfStillOptimistic(deps, updated.id, previousDraft)
    throw new Error(failed.message ?? `Unable to save ${request.kind}.`)
  }
}

function snapshotDraftFields(
  currentDraft: Record<string, unknown> | undefined,
  draftPatch: Record<string, unknown>,
): Record<string, DraftSnapshotEntry> {
  const snapshot: Record<string, DraftSnapshotEntry> = {}
  for (const [field, optimisticValue] of Object.entries(draftPatch)) {
    if (currentDraft && Object.prototype.hasOwnProperty.call(currentDraft, field)) {
      snapshot[field] = { hadValue: true, value: currentDraft[field], optimisticValue }
    } else {
      snapshot[field] = { hadValue: false, optimisticValue }
    }
  }
  return snapshot
}

function restoreDraftFieldsIfStillOptimistic(
  deps: Pick<OptimisticObjectUpdateDeps, 'objectFieldDraftsRef' | 'patchDraft' | 'clearDraftField'>,
  objectId: string,
  snapshot: Record<string, DraftSnapshotEntry>,
) {
  if (!deps.objectFieldDraftsRef) return
  for (const [field, entry] of Object.entries(snapshot)) {
    const currentValue = deps.objectFieldDraftsRef.current[objectId]?.[field]
    if (!Object.is(currentValue, entry.optimisticValue)) continue
    if (entry.hadValue) deps.patchDraft?.(objectId, field, entry.value)
    else deps.clearDraftField?.(objectId, field)
  }
}
