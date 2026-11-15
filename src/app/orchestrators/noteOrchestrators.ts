import type { EditorStates } from '../objectStateHelperDeps'
import { trackPendingSave } from '../pendingSaves'
import type { CreateOptions } from '../kindHooks/kindCreators'
import type { LoadObjectReferrers } from '../objectReferrerObjects'
import { mergeNeedsIndexMessage } from '../../services/readModel/readFailures'
import type { RunDeleteSet } from '../deleteOperationRunner'
import type { PendingTargetStore } from '../pendingReferenceTargets'
import { clonedFieldDrafts } from '../../domain/kindRecordPolicies'
import type { NoteRecord, ObjectKind, WorkspaceObject, SelectedObjectIds } from '../../domain/types'
import type { WorkspaceOpenMode } from '../types'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { createNote } from '../../domain/markdown'
import { noteDisplayTitle } from '../../domain/references'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import type { ReadModelReader } from '../../services/readModel/client/types'
import { draftFieldSnapshot, type EditorStatesFor } from '../objectStateHelperDeps'
import { vaultPathForObject } from '../../domain/objectSchemas'
import type { ChatMessageClip } from '../chatMessageClip'
import { getCreationContextDefaults, type ChatCreationContext } from '../../domain/ruleAdapters'
import { saveManySaveMutation, saveObjectRequest, type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest, mutationFailure } from '../objectMutationCoordinator'
import { deleteMergedAway, saveUpdatedReferencingObjectMutations } from './mergeMutationHelpers'
import { dispatchKindSave, type KindSaveContext } from './kindSave'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { noteSaveHooks } from '../kindHooks/note.save'
import { flushPendingEditorCommits } from '../pendingEditorCommits'
import { copyNoteAssets, noteBodyCopiedFrom, restoreNoteAssetCopies } from '../noteAssetCopy'
import { noteBodyWithCloneSuffix } from '../../domain/noteFeatureCopy'
import { errorMessage } from '../../domain/errors.ts'
import { vaultWriteFailureEntry, type ShowAppError, appErrorCodeEntry, appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { nowDate } from '../../domain/dateKeys'

export interface NoteOrchestratorContext {
  workspaceReady: boolean
  /** The window's mounted vault — panels opened here are scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  noteRecords: NoteRecord[]
  /** The primary vault's reader: a save, clone or create resolves reference ids and labels over the
   *  whole vault through it (a saved note keeps references that are not loaded), never a render answer. */
  readModel: ReadModelReader
  /** Every object referencing the given ids, from the read model (null: no index). */
  loadObjectReferrers: LoadObjectReferrers
  /** The merged-away notes go as one delete operation. */
  runDeleteSet: RunDeleteSet
  /** One object hydrated from its file (an object being merged that is not loaded). */
  loadObject: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  selectedObjectIds: SelectedObjectIds
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  draftField: (key: string, field: string, fallback: unknown) => unknown
  clearDraft: (key: string) => void
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  clearSelectedObjectId: (kind: ObjectKind) => void
  openObjectPanel: (panel: { id: string; vaultId: string; type: 'note'; noteId: string }, mode?: WorkspaceOpenMode) => void
  openNotePanel: (id: string) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  confirmMerge: (records: readonly { id: string }[], countsFor: (survivorId: string) => { refsCount: number; assetCount: number }, defaultSurvivorId: string) => Promise<string | null>
  chatCreationContext: () => ChatCreationContext
  /** Editor states over a view (objectStateHelpers): a save checks validity over answers fetched through `readModel`. */
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'note'> }
  /** Event-time: one past the vault-wide highest note sequence of the task (objectStateHelpers). */
  nextNoteSequenceForTask: (taskId: string, excludedNoteId?: string) => number | Promise<number>
  noteFromChatMessageClip: (clip: ChatMessageClip, taskId?: string) => NoteRecord
  /** Targets waiting on a created object's draft panel, keyed by panel id (APP-2). */
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
}

export function makeNoteOrchestrators(ctx: NoteOrchestratorContext) {
  function noteCreateFromButton(options: CreateOptions<'note'> = {}) {
    if (!ctx.workspaceReady) return undefined
    const defaults = getCreationContextDefaults('note', ctx.chatCreationContext())
    const body = options.display ?? ''
    const note = createNote(noteDisplayTitle(body), body)
    const taskId = options.taskId ?? (defaults.taskId as string | undefined) ?? ''
    const peopleIds = options.people ?? (options.personId ? [options.personId] : Array.isArray(defaults.people) ? (defaults.people as string[]) : [])
    const projectId = options.projectId ?? (defaults.projectId as string | undefined) ?? ''
    const transcriptId = options.transcriptId ?? (defaults.transcriptId as string | undefined) ?? ''
    // Reference drafts hold ids (KIND-3); the fields show each id's current label.
    ctx.patchDrafts(note.id, {
      body,
      ...(taskId ? { taskId } : {}),
      ...(peopleIds.length > 0 ? { people: [...peopleIds] } : {}),
      ...(projectId ? { projectId } : {}),
      ...(transcriptId ? { transcriptId } : {}),
    })
    ctx.setSelectedObjectId('note', note.id)
    ctx.openObjectPanel({ id: `note:${note.id}`, vaultId: ctx.sessionVaultId, type: 'note', noteId: note.id }, options.mode)
    return note.id
  }

  /** Is the note's draft dirty, over answers fetched through the read model (a merge saves it first). */
  function noteDraftDirty(note: NoteRecord) {
    const drafts = draftFieldSnapshot(ctx.draftField)
    return resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.note(note).dirty)
  }

  /** Resolves once the save is dispatched (true) or refused (false); the write itself runs on. */
  async function noteSave(note: NoteRecord) {
    return (await saveNoteDraft(note)).dispatched
  }

  const saveContext = (): KindSaveContext<'note'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.noteRecords, draftField: ctx.draftField, patchDrafts: ctx.patchDrafts, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
  const saveSpec = assembleKindSaveSpec('note', noteSaveHooks, ctx, { records: ctx.noteRecords, draftField: ctx.draftField })

  /** The draft save: `written` resolves once the file is written (true) or the save failed (false). */
  async function saveNoteDraft(note: NoteRecord) {
    return dispatchKindSave(saveSpec, note, saveContext())
  }

  /** The merge's image copies; null (reported) when they can't be made, since the merged-away
   *  notes' images would be lost with them and nothing may be merged. */
  async function copyMergedNoteAssets(survivorId: string, moves: Parameters<typeof copyNoteAssets>[1]) {
    try {
      return await copyNoteAssets(ctx.vaultPath, moves)
    } catch (error) {
      ctx.showAppError(appErrorCodeEntry('note-merge-images-failed', `note/assets/${survivorId}`, { detail: errorMessage(error) }))
      return null
    }
  }

  /** Resolves once the clone's panel is open (after its images are copied into its own folder). */
  async function noteDraftClone(note: NoteRecord) {
    if (!ctx.workspaceReady) return
    const sourceBody = ctx.draftField(note.id, 'body', note.body) as string
    // A plain first line or heading gains " copy" before create. An image, list, quote, fence,
    // or empty first line stays exact (NF12, FR81).
    const titledBody = noteBodyWithCloneSuffix(sourceBody)
    // The clone starts from the same drafts, by the kind's field list: reference ids (and any unpicked text), never labels (KIND-3).
    const blank = createNote(noteDisplayTitle(titledBody), titledBody)
    // Its images resolve in its own folder (note/assets/<id>/): sources naming the source note's
    // folder become bare names, and the body's files are copied there (FR81).
    const { body, moves } = noteBodyCopiedFrom(titledBody, note.id, blank.id)
    const clonedNote = { ...blank, body }
    const { body: _sourceBody, ...drafted } = clonedFieldDrafts('note', note, ctx.draftField)
    const cloneFields: Record<string, unknown> = { body, ...Object.fromEntries(Object.entries(drafted).filter(([, value]) => (Array.isArray(value) ? value.length > 0 : Boolean(value)))) }
    try {
      await copyNoteAssets(ctx.vaultPath, moves)
    } catch (error) {
      ctx.showAppError(appErrorCodeEntry('note-clone-images-failed', `note/assets/${clonedNote.id}`, { detail: errorMessage(error) }))
    }
    ctx.patchDrafts(clonedNote.id, cloneFields)
    ctx.setSelectedObjectId('note', clonedNote.id)
    ctx.openObjectPanel({ id: `note:${clonedNote.id}`, vaultId: ctx.sessionVaultId, type: 'note', noteId: clonedNote.id })
  }

  async function noteCreateFromChatMessage(clip: ChatMessageClip) {
    if (!ctx.workspaceReady) return
    const note = ctx.noteFromChatMessageClip(clip)
    const path = vaultPathForObject('note', note.id)
    const report = await ctx.saveObjectMutation(saveObjectRequest('note', note, undefined, 'orchestrator', path))
    const failed = mutationFailure(report)
    if (failed) {
      ctx.showAppError(vaultWriteFailureEntry(path, failed))
      return
    }
    ctx.setSelectedObjectId('note', note.id)
    ctx.openNotePanel(note.id)
  }

  async function noteMergeNotes(noteIds: string[]) {
    if (!ctx.workspaceReady || noteIds.length < 2) return
    // Every merged note's unsaved edits are saved first — the editors' uncommitted typing
    // included — and written before anything is read: the merge then reads each note from its
    // file, so the bodies it merges (and the notes it deletes) hold those edits (STORE-4).
    flushPendingEditorCommits(noteIds)
    for (const id of noteIds) {
      const loaded = ctx.noteRecords.find((n) => n.id === id)
      if (!loaded || !(await noteDraftDirty(loaded))) continue
      const save = await saveNoteDraft(loaded)
      if (!save.dispatched || !(await save.written)) {
        if (!save.dispatched) ctx.showAppError(appErrorCodeEntry('note-merge-edit-blocked', vaultPathForObject('note', id)))
        return
      }
    }
    const records = (await Promise.all(noteIds.map(async (id) => await ctx.loadObject('note', id) as NoteRecord | null)))
      .filter((r): r is NoteRecord => Boolean(r))
    if (records.length < 2 || !records[0]) return
    // Every referrer in the vault, not just the loaded ones; without the index a merge would
    // leave references to the merged-away notes dangling, so it does not run.
    const referrers = await ctx.loadObjectReferrers(records.map((record) => record.id))
    if (!referrers) {
      ctx.showAppError(appErrorDetailEntry(vaultPathForObject('note', records[0].id), mergeNeedsIndexMessage))
      return
    }

    const now = nowDate().toISOString()
    // Merging is not needed at first paint: its code loads on first use.
    const { mergeNotes } = await import('../../domain/mergeNotes')
    const preview = mergeNotes({ notes: records, allObjects: referrers, now })
    // The confirm's counts are each survivor's own preview, so a different pick is not told the default's counts.
    const previews = new Map(records.map((record) => [record.id, record.id === preview.survivor.id ? preview : mergeNotes({ notes: records, allObjects: referrers, now, chosenId: record.id })]))
    const chosenId = await ctx.confirmMerge(
      records,
      (id) => ({ refsCount: previews.get(id)?.updatedReferencingObjects.length ?? 0, assetCount: previews.get(id)?.assetMoves.length ?? 0 }),
      preview.survivor.id,
    )
    if (typeof chosenId !== 'string') return
    // The merge writes after the user answered: quit, a vault switch and a sync wait until the saves, the reference updates and the delete of the merged-away objects all settled.
    await trackPendingSave((async () => {
      const result = previews.get(chosenId) ?? mergeNotes({ notes: records, allObjects: referrers, now, chosenId })

      const assetCopies = await copyMergedNoteAssets(result.survivor.id, result.assetMoves)
      if (!assetCopies) return

      const objectById = new Map<string, WorkspaceObject>([...referrers, ...records].map((object) => [object.id, object]))
      const survivorPrevious = objectById.get(result.survivor.id)
      if (!survivorPrevious) {
        await restoreNoteAssetCopies(ctx.vaultPath, assetCopies)
        ctx.showAppError(appErrorCodeEntry('note-merge-survivor-missing', vaultPathForObject('note', result.survivor.id)))
        return
      }
      const mutations: SaveManyRequest['mutations'] = saveUpdatedReferencingObjectMutations(result.updatedReferencingObjects, objectById)
      mutations.push(saveManySaveMutation('note', result.survivor, survivorPrevious, vaultPathForObject('note', result.survivor.id)))

      const report = await ctx.saveManyObjectMutations({ source: 'orchestrator', mutations })
      const failed = mutationFailure(report)
      if (failed) {
        await restoreNoteAssetCopies(ctx.vaultPath, assetCopies)
        ctx.showAppError(vaultWriteFailureEntry(failed.path ?? vaultPathForObject('note', result.survivor.id), failed))
        return
      }
      if (!(await deleteMergedAway(ctx.runDeleteSet, 'Merged notes', 'note', result.deletedNoteIds, objectById))) return

      // Focus survivor
      ctx.setSelectedObjectId('note', result.survivor.id)
      ctx.openNotePanel(result.survivor.id)
    })())
  }

  return { noteCreateFromButton, noteSave, noteDraftClone, noteCreateFromChatMessage, noteMergeNotes }
}
