import { useEffect, useRef } from 'react'
import { paperRecordAfterNativeSave } from '../domain/paperInk'
import { vaultPathForObject } from '../domain/objectSchemas'
import { objectKindForId } from '../domain/objectKindConfig'
import type { NoteRecord, ObjectKind, PaperRecord, PersonRecord, TaskRecord, WorkspaceObject } from '../domain/types'
import type { RecordsById } from '../domain/workspaceObjects'
import {
  forgetNativePaperEditorSession,
  markNativePaperRowCreated,
  markNativePaperRowCreateFailed,
  nativePaperEditorSession,
  onNativePaperClosed,
  onNativePaperPersonCreated,
  onNativePaperRowCreateRequested,
  onNativePaperSaved,
  type NativePaperPersonCreatedEvent,
  type NativePaperRowCreateEvent,
  type NativePaperSavedEvent,
} from '../platform/poutinePaperEditor'
import type { MountedVaultRuntime, MountedVaultRuntimesApi } from './mountedVaultRuntime'
import { handleNativePaperRowCreateRequested } from './nativePaperRowCreateActions'
import { nativePaperPersonCreateHandler } from './nativePaperPersonCreated'
import { makeEmptyObjectMutationReport, type ObjectMutationReport, type ObjectMutationReportEntry, type SaveManyRequest, type SaveObjectRequest } from './objectMutationCoordinator'
import type { ShowAppError } from '../services/vaultFileErrorMessage'
import { appErrorDetailEntry } from '../services/vaultFileErrorMessage'

export type NativePaperEditorEventsInput = {
  workspaceReady: boolean
  vaultPath: string
  /** The loaded records by kind (the shell's `byId`): the paper editor reads papers, people, tasks and notes. */
  byId: Pick<RecordsById, 'paper' | 'person' | 'task' | 'note'>
  savePaper: (page: PaperRecord) => unknown
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  runtimes: MountedVaultRuntimesApi
}

function recordsOfKind<T extends WorkspaceObject>(objects: readonly WorkspaceObject[], kind: ObjectKind): Map<string, T> {
  const map = new Map<string, T>()
  for (const object of objects) {
    if (objectKindForId(object.id) === kind) map.set(object.id, object as T)
  }
  return map
}

function failedSaveReport(kind: ObjectKind, objectId: string, message: string): ObjectMutationReport {
  const entry: ObjectMutationReportEntry = {
    id: `native_page_${kind}_${objectId}`,
    generation: 0,
    kind,
    objectId,
    operation: 'save',
    source: 'orchestrator',
    state: 'failed',
    error: { kind, objectId, source: 'orchestrator', message },
  }
  return makeEmptyObjectMutationReport([entry])
}

function reportPageError(showAppError: NativePaperEditorEventsInput['showAppError'], paperId: string, message: string) {
  showAppError(appErrorDetailEntry(vaultPathForObject('paper', paperId), message), { supersedes: 'page' })
}

/** The editor's vault when it is a mounted vault other than the primary. Missing means fail closed. */
function editorVault(runtimes: MountedVaultRuntimesApi, paperId: string): MountedVaultRuntime | 'primary' | 'missing' {
  const session = nativePaperEditorSession(paperId)
  if (!session?.vaultId || session.vaultId === runtimes.primaryVaultId) return 'primary'
  return runtimes.runtimes.get(session.vaultId) ?? 'missing'
}

async function saveOnRuntime(runtime: MountedVaultRuntime, request: SaveObjectRequest): Promise<ObjectMutationReport> {
  try {
    const result = await runtime.writeCoordinator.saveObjectMutation(
      runtime.path,
      request.kind,
      request.object,
      0,
      request.createOnly ? { createOnly: true } : undefined,
    )
    const fileError = result.errors.find((error) => error.scope === 'file')
    if (fileError) return failedSaveReport(request.kind, request.object.id, fileError.message)
    return makeEmptyObjectMutationReport([])
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : 'Unable to save.'
    return failedSaveReport(request.kind, request.object.id, message)
  }
}

async function saveManyOnRuntime(runtime: MountedVaultRuntime, request: SaveManyRequest): Promise<ObjectMutationReport> {
  const failed: ObjectMutationReportEntry[] = []
  for (const mutation of request.mutations) {
    failed.push(...(await saveOnRuntime(runtime, { ...mutation, source: request.source })).failed.slice(0, 1))
  }
  return makeEmptyObjectMutationReport(failed)
}

async function saveNativePaper(deps: NativePaperEditorEventsInput, event: NativePaperSavedEvent) {
  const vault = editorVault(deps.runtimes, event.paperId)
  if (vault === 'missing') {
    reportPageError(deps.showAppError, event.paperId, 'This vault is not open on this device.')
    return
  }
  if (vault !== 'primary') {
    const page = recordsOfKind<PaperRecord>(vault.records.workspaceObjects, 'paper').get(event.paperId)
    if (!page) {
      reportPageError(deps.showAppError, event.paperId, `Linked page not found: ${event.paperId}`)
      return
    }
    try {
      await vault.writeCoordinator.saveObject(vault.path, 'paper', paperRecordAfterNativeSave(page, event))
    } catch (error) {
      reportPageError(deps.showAppError, event.paperId, error instanceof Error && error.message ? error.message : 'Unable to save page.')
    }
    return
  }
  const page = deps.byId.paper.get(event.paperId)
  if (!page) return
  void deps.savePaper(paperRecordAfterNativeSave(page, event))
}

function saveNativePaperPerson(deps: NativePaperEditorEventsInput, event: NativePaperPersonCreatedEvent) {
  const vault = editorVault(deps.runtimes, event.paperId)
  if (vault === 'missing') {
    reportPageError(deps.showAppError, event.paperId, 'This vault is not open on this device.')
    return
  }
  if (vault !== 'primary') {
    nativePaperPersonCreateHandler({
      saveObjectMutation: (request) => saveOnRuntime(vault, request),
      personById: recordsOfKind<PersonRecord>(vault.records.workspaceObjects, 'person'),
      showAppError: deps.showAppError,
    })(event)
    return
  }
  if (!deps.vaultPath) return
  nativePaperPersonCreateHandler({
    saveObjectMutation: deps.saveObjectMutation,
    personById: deps.byId.person,
    showAppError: deps.showAppError,
  })(event)
}

function saveNativePaperRow(deps: NativePaperEditorEventsInput, event: NativePaperRowCreateEvent) {
  const vault = editorVault(deps.runtimes, event.paperId)
  if (vault === 'missing') {
    reportPageError(deps.showAppError, event.paperId, 'This vault is not open on this device.')
    return
  }
  if (vault !== 'primary') {
    void handleNativePaperRowCreateRequested({
      paperById: recordsOfKind<PaperRecord>(vault.records.workspaceObjects, 'paper'),
      taskById: recordsOfKind<TaskRecord>(vault.records.workspaceObjects, 'task'),
      noteById: recordsOfKind<NoteRecord>(vault.records.workspaceObjects, 'note'),
      saveManyObjectMutations: (request) => saveManyOnRuntime(vault, request),
      markNativePaperRowCreated,
      markNativePaperRowCreateFailed,
      showAppError: deps.showAppError,
    }, event)
    return
  }
  if (!deps.vaultPath) return
  void handleNativePaperRowCreateRequested({
    paperById: deps.byId.paper,
    taskById: deps.byId.task,
    noteById: deps.byId.note,
    saveManyObjectMutations: deps.saveManyObjectMutations,
    markNativePaperRowCreated,
    markNativePaperRowCreateFailed,
    showAppError: deps.showAppError,
  }, event)
}

/**
 * Native paper-editor events write into the vault the editor was opened against.
 * A side vault that is not mounted fails closed: nothing is written to the primary (STORE-9).
 */
export function useNativePaperEditorEvents(deps: NativePaperEditorEventsInput) {
  const { workspaceReady } = deps
  // The handlers read the latest deps when an event arrives, so a change to any record map does not re-subscribe.
  const latest = useRef(deps)
  useEffect(() => { latest.current = deps })

  useEffect(() => onNativePaperClosed((event) => forgetNativePaperEditorSession(event.paperId)), [])

  useEffect(() => {
    if (!workspaceReady) return undefined
    const stopSaved = onNativePaperSaved((event) => { void saveNativePaper(latest.current, event) })
    const stopPerson = onNativePaperPersonCreated((event) => { saveNativePaperPerson(latest.current, event) })
    const stopRow = onNativePaperRowCreateRequested((event) => { saveNativePaperRow(latest.current, event) })
    return () => {
      stopSaved()
      stopPerson()
      stopRow()
    }
  }, [workspaceReady])
}
