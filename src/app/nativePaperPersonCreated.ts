import { vaultWriteFailureEntry, type ShowAppError } from '../services/vaultFileErrorMessage'
import { errorCode } from '../domain/errorText/errorCore'
import { errorMessageOr } from '../domain/errors'
import { vaultPathForObject } from '../domain/objectSchemas'
import { logRuntimeError } from '../services/logger'
import type { PersonRecord } from '../domain/types'
import { markNativePaperPersonCreated, markNativePaperPersonCreateFailed, type NativePaperPersonCreatedEvent } from '../platform/poutinePaperEditor'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, mutationFailure } from './objectMutationCoordinator'
import { personRecordWithDefaults } from './personPanelModel'
import { nowDate } from '../domain/dateKeys'

export type NativePaperPersonCreatedDeps = {
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  personById: ReadonlyMap<string, PersonRecord>
}

/**
 * The iPad paper editor minted a person for a handwritten assignee. It only
 * knows the id it derived, so an id that already exists means the person
 * already exists: keep the existing record (never overwrite its names), and
 * create new people with a create-only save so a file that is on disk but not
 * loaded yet is never clobbered either.
 */
export async function persistNativePaperPersonCreated(
  deps: NativePaperPersonCreatedDeps,
  event: NativePaperPersonCreatedEvent,
): Promise<NativePaperPersonSaveResult> {
  if (deps.personById.has(event.personId)) return { status: 'kept-existing' }
  const now = nowDate().toISOString()
  const person = personRecordWithDefaults(event.personId, event.firstName, event.lastName, {
    favorite: false,
    createdAt: now,
    updatedAt: now,
  })
  const report = await deps.saveObjectMutation({
    ...saveObjectRequest('person', person, undefined, 'orchestrator', vaultPathForObject('person', person.id)),
    createOnly: true,
  })
  const failed = mutationFailure(report)
  if (!failed) return { status: 'created' }
  return { status: 'failed', message: failed.message || 'Unable to add this person.', ...(failed.code ? { code: failed.code } : {}) }
}

export type NativePaperPersonSaveResult = { status: 'kept-existing' | 'created' } | { status: 'failed'; message: string; code?: string }

export type NativePaperPersonCreateRequestDeps = NativePaperPersonCreatedDeps & {
  /** Tells the editor the person is saved: only then does its row hold the id. */
  markPersonCreated: (options: { paperId: string; rowId: string; personId: string }) => Promise<unknown>
  /** Tells the editor the save failed: the row keeps its text, with the error shown. */
  markPersonCreateFailed: (options: { paperId: string; rowId: string; personId: string; errorMessage: string }) => Promise<unknown>
  showAppError: ShowAppError
}

/**
 * The paper editor's "Add person" for a handwritten assignee: the editor asks, the person is
 * saved here, and the editor writes the id into its row only on the acknowledgement. A save
 * that fails (or throws) is reported back, so the row is never left naming a person that was
 * never written (KIND-3, STORE-4), and the error is shown.
 */
export async function handleNativePaperPersonCreateRequest(deps: NativePaperPersonCreateRequestDeps, event: NativePaperPersonCreatedEvent): Promise<void> {
  const path = vaultPathForObject('person', event.personId)
  let failure: { message: string; code?: string }
  try {
    const result = await persistNativePaperPersonCreated(deps, event)
    if (result.status !== 'failed') {
      await deps.markPersonCreated({ paperId: event.paperId, rowId: event.rowId, personId: event.personId })
      return
    }
    failure = result
  } catch (error) {
    const code = errorCode(error)
    failure = { message: errorMessageOr(error, 'Unable to add this person.'), ...(code ? { code } : {}) }
  }
  const errorMessage = failure.message
  deps.showAppError(vaultWriteFailureEntry(path, failure))
  await deps.markPersonCreateFailed({ paperId: event.paperId, rowId: event.rowId, personId: event.personId, errorMessage }).catch((markError) => logRuntimeError('native_paper.mark_failed', markError))
}

/** The app's handler for the editor's `paperPersonCreated` request: saves, then acknowledges or reports. */
export function nativePaperPersonCreateHandler(deps: Omit<NativePaperPersonCreateRequestDeps, 'markPersonCreated' | 'markPersonCreateFailed'>) {
  return (event: NativePaperPersonCreatedEvent) => {
    void handleNativePaperPersonCreateRequest({ ...deps, markPersonCreated: markNativePaperPersonCreated, markPersonCreateFailed: markNativePaperPersonCreateFailed }, event)
  }
}
