import type { ObjectKind } from '../../domain/types'
import { dropEditedInvalidFields, vaultPathForObject } from '../../domain/objectSchemas'
import { assembleSavedFields, readSaveFieldDrafts as readFieldDrafts, saveFieldsOfKind, type SaveFieldSpec } from '../../domain/kindDraftFields'
import { mechanicalWriteDraftField } from '../../domain/draftFirst'
import { isPromiseLike } from '../../domain/unknownText'
import { draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { saveObjectMutationRequest, saveObjectRequest, throwIfMutationFailed, type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest } from '../objectMutationCoordinator'
import { dispatchedSaveResult, type WorkspacePanelDraftSaveResult } from '../workspacePanelDraft'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'
import type { DraftFieldRead, KindCompanionBatch, KindPanelSaveDeps, KindRecord, KindWriter, SaveContext } from '../kindHooks/kindSaveHooks'

export type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { nowDate } from '../../domain/dateKeys'
import { appErrorCodeEntry } from '../../services/vaultFileErrorMessage'

type MaybePromise<T> = T | Promise<T>

/** Draft edits and both mutation writers. Paper and source orchestrators take this once (UI-2). */
export type OrchestratorDraftMutations = {
  draftField: DraftFieldRead
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
}

/** What every kind's save needs from the app. */
export type KindSaveContext<K extends ObjectKind> = {
  workspaceReady: boolean
  /** The vault whose deleted-here set the guard asks (APP-4). */
  sessionVaultId: string | undefined
  records: ReadonlyArray<KindRecord<K>>
  draftField: DraftFieldRead
  /** Lets a save that consumed a mechanical-write intent clear it, so a later save is a plain one. */
  patchDrafts?: (objectKey: string, fields: Record<string, unknown>) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
}

/** One call's own data (a recorder's save). Never in `ctx`, since it belongs to this save alone. */
export type KindSaveCall<K extends ObjectKind> = {
  /** Values that beat the drafts: applied after assembly, before `prepareSave`. `null` and `undefined` are not values. */
  overrides?: Partial<KindRecord<K>>
  /** The record as the caller just read it, used as `existing` when it is not loaded here. */
  previous?: KindRecord<K>
  /** After the write and `afterPersist`. */
  onPersisted?: () => void
  /** After a failed write's error was shown. */
  onFailed?: () => void
}

/** A kind's save: its field list plus the hooks, assembled by kindSaveSpec.ts. Everything else is the skeleton's. */
export type KindSaveSpec<K extends ObjectKind> = {
  kind: K
  fields: readonly SaveFieldSpec[]
  /** The save's validity, over drafts as they are when the save was asked for. */
  isValid: (record: KindRecord<K>) => MaybePromise<boolean>
  /** The save's last word on the record. `false` refuses it, with nothing written. */
  prepareSave?: (saved: KindRecord<K>, context: SaveContext<K>) => MaybePromise<KindRecord<K> | false>
  /** Default `'default'`: the session vault's mutation, behind the delete guard. */
  writeTarget?: (saved: KindRecord<K>) => KindWriter<K> | 'default'
  /** The batch's other files, read fresh for this save. The record is the batch's first mutation. */
  companionWrites?: (saved: KindRecord<K>, existing: KindRecord<K> | undefined) => Promise<KindCompanionBatch>
  /** A reason not to write that reports as a failed write (the save still counts as dispatched). */
  refuseWrite?: (saved: KindRecord<K>, existing: KindRecord<K> | undefined) => Error | undefined
  /** More of the save request (a clone's `unknownFromPath`). */
  requestExtras?: (saved: KindRecord<K>, existing: KindRecord<K> | undefined) => Partial<SaveObjectRequest>
  /** After the mutation reported success. */
  afterPersist?: (saved: KindRecord<K>) => void
  /** The error a failed write shows. */
  saveErrorEntry: (path: string, error: unknown) => Parameters<ShowAppError>[0]
  /** The record a panel saves when its object is not loaded yet (a draft panel). */
  blankRecord: (objectId: string) => KindRecord<K>
  /** Replaces the panel route: a save that re-keys the panel (a person's minted id). */
  saveRoute?: (panelObjectId: string, panel: unknown, deps: KindPanelSaveDeps<K>) => WorkspacePanelDraftSaveResult
}

/** `written` settles when the file is written (true) or the save failed (false). */
export type KindSaveDispatch = { dispatched: boolean; written: Promise<boolean> }

const refusedSave = (): KindSaveDispatch => ({ dispatched: false, written: Promise.resolve(false) })

/** A panel's save: its route if it has one, else the loaded (or blank) record through the kind's save. */
export function saveKindPanel<K extends ObjectKind>(spec: KindSaveSpec<K>, panelObjectId: string, panel: unknown, deps: KindPanelSaveDeps<K>): WorkspacePanelDraftSaveResult {
  if (spec.saveRoute) return spec.saveRoute(panelObjectId, panel, deps)
  return dispatchedSaveResult(deps.save(deps.loadedRecord(panelObjectId) ?? spec.blankRecord(panelObjectId)))
}

function chain<T, R>(value: MaybePromise<T>, next: (settled: T) => MaybePromise<R>): MaybePromise<R> {
  if (!isPromiseLike(value)) return next(value)
  return (async () => next(await value))()
}

export function kindSaveFields(kind: ObjectKind): readonly SaveFieldSpec[] { return saveFieldsOfKind(kind) }
function readSaveFieldDrafts(fields: readonly SaveFieldSpec[], record: object, draftField: DraftFieldRead, objectId: string): ReadonlyMap<string, unknown> { return readFieldDrafts(fields, record, draftField, objectId) }

export function assembleSavedRecord<K extends ObjectKind>(fields: readonly SaveFieldSpec[], record: KindRecord<K>, drafts: ReadonlyMap<string, unknown>, updatedAt: string): KindRecord<K> {
  return assembleSavedFields<KindRecord<K>>(fields, record, drafts, updatedAt)
}

function applyOverrides<K extends ObjectKind>(assembled: KindRecord<K>, overrides: Partial<KindRecord<K>> | undefined): KindRecord<K> {
  if (!overrides) return assembled
  const given = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined && value !== null))
  return { ...assembled, ...given }
}

/**
 * The one save, with the write's promise. Resolves once the save is dispatched or refused; `written`
 * says how the write ended. Synchronous until a hook returns a promise, so a kind whose hooks are
 * all synchronous still has dispatched its write when this returns.
 */
export function dispatchKindSave<K extends ObjectKind>(spec: KindSaveSpec<K>, record: KindRecord<K>, ctx: KindSaveContext<K>, call: KindSaveCall<K> = {}): MaybePromise<KindSaveDispatch> {
  if (!ctx.workspaceReady) return refusedSave()
  const objectId = (record as { id: string }).id
  const drafts = readSaveFieldDrafts(spec.fields, record, ctx.draftField, objectId)
  return chain(spec.isValid(record), (valid) => {
    if (!valid) return refusedSave()
    const existing = ctx.records.find((item) => (item as { id: string }).id === objectId) ?? call.previous
    // A mechanical rewrite (its draft carries the intent) keeps the record's updatedAt; a user edit sets it.
    const mechanical = ctx.draftField(objectId, mechanicalWriteDraftField, false) === true
    const updatedAt = (mechanical ? existing?.updatedAt ?? (record as { updatedAt?: string }).updatedAt : undefined) ?? nowDate().toISOString()
    const consumed: KindSaveCall<K> = mechanical && ctx.patchDrafts
      ? { ...call, onPersisted: () => { call.onPersisted?.(); ctx.patchDrafts?.(objectId, { [mechanicalWriteDraftField]: false }) } }
      : call
    const absent = Symbol('no draft')
    const edited = spec.fields.filter((field) => ctx.draftField(objectId, field.key, absent) !== absent).map((field) => field.key)
    const assembled = applyOverrides<K>(dropEditedInvalidFields(assembleSavedRecord<K>(spec.fields, record, drafts, updatedAt), edited), call.overrides)
    const prepared = spec.prepareSave ? spec.prepareSave(assembled, { existing, record, updatedAt }) : assembled
    return chain(prepared, (saved) => (saved === false ? refusedSave() : writeKindSave(spec, saved, existing, ctx, consumed)))
  })
}

/** The one save, as every wrapper but a merge's sees it: dispatched (true) or refused (false); the write runs on. */
export function runKindSave<K extends ObjectKind>(spec: KindSaveSpec<K>, record: KindRecord<K>, ctx: KindSaveContext<K>, call: KindSaveCall<K> = {}): MaybePromise<boolean> {
  return chain(dispatchKindSave(spec, record, ctx, call), (dispatch) => dispatch.dispatched)
}

function writeKindSave<K extends ObjectKind>(spec: KindSaveSpec<K>, saved: KindRecord<K>, existing: KindRecord<K> | undefined, ctx: KindSaveContext<K>, call: KindSaveCall<K>): MaybePromise<KindSaveDispatch> {
  const objectId = (saved as { id: string }).id
  const path = vaultPathForObject(spec.kind, objectId)
  const reportSaveError = (error: unknown) => {
    ctx.showAppError(spec.saveErrorEntry(path, error), { supersedes: 'save' })
    call.onFailed?.()
    return false
  }
  const finished = () => {
    spec.afterPersist?.(saved)
    call.onPersisted?.()
    return true
  }
  const target = spec.writeTarget?.(saved) ?? 'default'
  if (target !== 'default') {
    const outcome = target(saved)
    if (outcome === 'missing') {
      ctx.showAppError(appErrorCodeEntry('vault-not-open', path))
      return refusedSave()
    }
    const written = (async () => {
      try {
        await outcome
        return finished()
      } catch (error) {
        return reportSaveError(error)
      }
    })()
    return { dispatched: true, written }
  }
  const { companionWrites } = spec
  if (companionWrites) {
    return (async () => {
      let batch: KindCompanionBatch
      try {
        batch = await companionWrites(saved, existing)
      } catch (error) {
        reportSaveError(error)
        return refusedSave()
      }
      // Asked last, after every wait: a save never recreates what this window just deleted (APP-4).
      if (draftSaveLostToLocalDelete(objectId, ctx.sessionVaultId)) return refusedSave()
      const written = (async () => {
        try {
          const first = saveObjectMutationRequest({ kind: spec.kind, object: saved, ...(existing ? { previous: existing } : {}), errorPath: path })
          throwIfMutationFailed(await batch.saveMany({ source: 'orchestrator', mutations: [first, ...batch.mutations] }))
          return finished()
        } catch (error) {
          return reportSaveError(error)
        }
      })()
      return { dispatched: true, written }
    })()
  }
  // Asked last, after every wait: a save never recreates what this window just deleted (APP-4).
  if (draftSaveLostToLocalDelete(objectId, ctx.sessionVaultId)) return refusedSave()
  const written = (async () => {
    try {
      const refusal = spec.refuseWrite?.(saved, existing)
      if (refusal) throw refusal
      const report = await ctx.saveObjectMutation({ ...saveObjectRequest(spec.kind, saved, existing, 'orchestrator', path), ...spec.requestExtras?.(saved, existing) })
      throwIfMutationFailed(report)
      return finished()
    } catch (error) {
      return reportSaveError(error)
    }
  })()
  return { dispatched: true, written }
}
