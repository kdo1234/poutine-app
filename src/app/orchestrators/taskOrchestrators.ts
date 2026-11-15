import type { EditorStates } from '../objectStateHelperDeps'
import { trackPendingSave } from '../pendingSaves'
import type { CreateOptions } from '../kindHooks/kindCreators'
import type { LoadObjectReferrers } from '../objectReferrerObjects'
import { mergeNeedsIndexMessage } from '../../services/readModel/readFailures'
import type { RunDeleteSet } from '../deleteOperationRunner'
import type { PendingTargetStore } from '../pendingReferenceTargets'
import type { NoteRecord, ObjectKind, PersonRecord, TaskRecord, TranscriptRecord, TranscriptTaskSuggestion, WorkspaceObject, SelectedObjectIds } from '../../domain/types'
import type { TaskEditorDraft, WorkspaceOpenMode } from '../types'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { createNote, createTask } from '../../domain/markdown'
import { resolveTypedMentions } from '../personDirectory'
import { createPromotedChecklistTask, promotedChecklistMentions, type ChecklistTaskCreateRequest, type PromotedChecklistTask } from '../promotedChecklistTask'
import { isPoutineId } from '../../domain/ids'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import type { ReadModelReader } from '../../services/readModel/client/types'
import { clonedFields } from '../../domain/kindRecordPolicies'
import { draftFieldSnapshot, type EditorStatesFor } from '../objectStateHelperDeps'
import { parseTaskSuggestionDraft } from '../../eval/taskSuggestionParsing'
import { resolveTaskSuggestionAt } from '../../eval/taskSuggestionParsing'
import { vaultPathForObject } from '../../domain/objectSchemas'
import type { ChatMessageClip } from '../chatMessageClip'
import { taskToEditorDraft } from '../appHelpers'
import { getCreationContextDefaults, type ChatCreationContext } from '../../domain/ruleAdapters'
import type { TaskOrderContext } from '../useObjectDragAndDrop'
import { saveManySaveMutation, saveObjectMutationRequest, saveObjectRequest, type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest, mutationFailure, throwIfMutationFailed } from '../objectMutationCoordinator'
import { deleteMergedAway, saveUpdatedReferencingObjectMutations } from './mergeMutationHelpers'
import { rememberCloneSource } from '../cloneSources'
import { runKindSave, type KindSaveContext } from './kindSave'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { taskSaveHooks } from '../kindHooks/task.save'
import { vaultWriteFailureEntry, type ShowAppError, appErrorCodeEntry, appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { logRuntimeError } from '../../services/logger'
import { nowDate } from '../../domain/dateKeys'

export interface TaskOrchestratorContext {
  workspaceReady: boolean
  /** The window's mounted vault — panels opened here are scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  taskRecords: TaskRecord[]
  /** The primary vault's reader: a save, clone or create resolves reference ids and labels over the
   *  whole vault through it (a saved task keeps a project that is not loaded), never a render answer. */
  readModel: ReadModelReader
  personRecords: PersonRecord[]
  /** Every object referencing the given ids, from the read model (null: no index). */
  loadObjectReferrers: LoadObjectReferrers
  /** The merged-away tasks go as one delete operation. */
  runDeleteSet: RunDeleteSet
  /** One object hydrated from its file (an object being merged that is not loaded). */
  loadObject: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  selectedObjectIds: SelectedObjectIds
  /** Loaded tasks by id (a task not loaded is read with `loadObject`). */
  taskById: Map<string, TaskRecord>
  vaultSettings: { currentUserId?: string }
  chatContextProjectId: string
  chatContextTaskId: string
  chatContextTranscriptId: string
  chatContextTask: TaskRecord | null | undefined
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  patchDraft: (key: string, field: string, value: unknown) => void
  draftField: (key: string, field: string, fallback: unknown) => unknown
  clearDraft: (key: string) => void
  markObjectFieldTouched: (key: string, field: string) => void
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  clearSelectedObjectId: (kind: ObjectKind) => void
  openObjectPanel: (panel: { id: string; vaultId: string; type: 'task'; taskId: string }, mode?: WorkspaceOpenMode) => void
  openTaskPanel: (id: string) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  confirmMergeTask: (records: readonly { id: string }[], countsFor: (survivorId: string) => { refsCount: number; childTaskCount: number }, defaultSurvivorId: string) => Promise<string | null>
  chatCreationContext: () => ChatCreationContext
  /** Editor states over a view (objectStateHelpers): a save checks validity over answers fetched through `readModel`. */
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'task'> }
  taskEditorDraft: (task: TaskRecord) => TaskEditorDraft
  /** Event-time: one past the vault-wide highest sequence of the context (objectStateHelpers). */
  nextTaskSequenceForContext: (context: TaskOrderContext, excludedTaskId?: string) => number | Promise<number>
  openTaskDraft: (task: TaskRecord, options?: { focus?: boolean; mode?: WorkspaceOpenMode }) => void
  createWorkspaceTask: (task: TaskRecord, options?: { focus?: boolean }) => Promise<void>
  noteFromChatMessageClip: (clip: ChatMessageClip, taskId?: string) => unknown
  taskSuggestionDraftText: (record: TranscriptRecord) => string
  transcriptDraftSave: (record: TranscriptRecord, overrides?: Partial<Pick<TranscriptRecord, 'transcript' | 'taskSuggestions' | 'speechSegments'>>) => boolean | Promise<boolean>
  /** Targets waiting on a created object's draft panel, keyed by panel id (APP-2). */
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
}

export function makeTaskOrchestrators(ctx: TaskOrchestratorContext) {
  const saveContext = (): KindSaveContext<'task'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.taskRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
  const saveSpec = assembleKindSaveSpec('task', taskSaveHooks, ctx, { records: ctx.taskRecords, draftField: ctx.draftField })
  function taskCreateFromButton(options: CreateOptions<'task'> = {}) {
    if (!ctx.workspaceReady) return undefined
    const defaults = getCreationContextDefaults('task', ctx.chatCreationContext())
    const projectId = options.projectId ?? (defaults.projectId as string | undefined) ?? undefined
    const assignees = options.assignees ?? (Array.isArray(defaults.assignees) ? (defaults.assignees as string[]) : [])
    const task = createTask(options.display ?? '', {
      projectId,
      parentTaskId: options.parentTaskId,
      transcriptId: options.transcriptId,
      dueDate: options.dueDate,
      assignees,
    })
    ctx.openTaskDraft(task, { mode: options.mode })
    return task.id
  }

  async function taskCreateFromSuggestion(record: TranscriptRecord, suggestion: TranscriptTaskSuggestion) {
    if (!ctx.workspaceReady) return false
    // The transcript's task, loaded or read from its file (any task of the vault, READ-1).
    const transcriptTask = !record.projectId && record.taskId
      ? ctx.taskById.get(record.taskId) ?? await ctx.loadObject('task', record.taskId).catch((error: unknown) => { logRuntimeError('vault.task_read_failed', error); return null }) as TaskRecord | null
      : null
    const task = createTask(suggestion.title, {
      assignees: suggestion.assignees.filter((assignee) => isPoutineId(assignee, 'person')),
      dueDate: suggestion.dueDate,
      urgent: suggestion.urgent,
      projectId: record.projectId ?? transcriptTask?.projectId,
      transcriptId: record.id,
    })
    await ctx.createWorkspaceTask(task, { focus: true })
    return true
  }

  async function tasksCreateFromChatSuggestions(suggestions: TranscriptTaskSuggestion[]) {
    if (!ctx.workspaceReady || suggestions.length === 0) return
    const projectId = ctx.chatContextProjectId || ctx.chatContextTask?.projectId || undefined
    for (const suggestion of suggestions) {
      const task = createTask(suggestion.title, {
        assignees: suggestion.assignees.filter((assignee) => isPoutineId(assignee, 'person')),
        dueDate: suggestion.dueDate,
        urgent: suggestion.urgent,
        projectId,
        transcriptId: ctx.chatContextTranscriptId || undefined,
      })
      await ctx.createWorkspaceTask(task, { focus: false })
    }
  }

  /** Is the task's draft dirty, over answers fetched through the read model (a merge saves it first). */
  function taskDraftDirty(task: TaskRecord) {
    const drafts = draftFieldSnapshot(ctx.draftField)
    return resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.task(task).dirty)
  }

  /** Resolves once the save is dispatched (true) or refused (false); the write itself runs on. */
  function saveRecord(task: TaskRecord) { return runKindSave(saveSpec, task, saveContext()) }

  function taskDraftClone(task: TaskRecord) {
    if (!ctx.workspaceReady) return
    // FR82: the clone is named apart from its source, and its first save keeps the source file's unknown keys and comments.
    // The kind's field list says what copies: a recurring task's clone doesn't recur (decision 12).
    const fields = clonedFields('task', task, ctx.draftField)
    const clonedTask = createTask(`${typeof fields.name === 'string' ? fields.name : ''} (copy)`, { ...fields, name: undefined })
    rememberCloneSource(ctx.sessionVaultId, clonedTask.id, vaultPathForObject('task', task.id))
    ctx.patchDrafts(clonedTask.id, taskToEditorDraft(clonedTask))
    ctx.setSelectedObjectId('task', clonedTask.id)
    ctx.openObjectPanel({ id: `task:${clonedTask.id}`, vaultId: ctx.sessionVaultId, type: 'task', taskId: clonedTask.id })
  }

  async function taskWithNoteCreateFromChatMessage(clip: ChatMessageClip) {
    if (!ctx.workspaceReady) return
    const now = nowDate().toISOString()
    const task = createTask(titleFromChatMessageClip(clip.text, 'Chat task'), {
      status: 'new',
      urgent: false,
      sourceChatId: clip.chatId,
      sourceChatMessageId: clip.messageId,
    })
    const taskRecord = { ...task, updatedAt: now }
    const note = ctx.noteFromChatMessageClip(clip, taskRecord.id) as WorkspaceObject
    const taskPath = vaultPathForObject('task', taskRecord.id)
    const report = await ctx.saveManyObjectMutations({
      source: 'orchestrator',
      mutations: [
        saveObjectMutationRequest({ kind: 'task', object: taskRecord, errorPath: taskPath }),
        saveObjectMutationRequest({ kind: 'note', object: note, errorPath: vaultPathForObject('note', note.id) }),
      ],
    })
    const failed = mutationFailure(report)
    if (failed) {
      ctx.showAppError(vaultWriteFailureEntry(taskPath, failed))
      return
    }
    ctx.setSelectedObjectId('task', taskRecord.id)
    ctx.openTaskPanel(taskRecord.id)
  }

  async function taskCreateFromChatMessage(clip: ChatMessageClip) {
    if (!ctx.workspaceReady) return
    const now = nowDate().toISOString()
    const task = createTask(titleFromChatMessageClip(clip.text, 'Chat task'), {
      status: 'new',
      urgent: false,
      sourceChatId: clip.chatId,
      sourceChatMessageId: clip.messageId,
    })
    const taskRecord = { ...task, updatedAt: now }
    const path = vaultPathForObject('task', taskRecord.id)
    const report = await ctx.saveObjectMutation(saveObjectRequest('task', taskRecord, undefined, 'orchestrator', path))
    const failed = mutationFailure(report)
    if (failed) {
      ctx.showAppError(vaultWriteFailureEntry(path, failed))
      return
    }
    ctx.setSelectedObjectId('task', taskRecord.id)
    ctx.openTaskPanel(taskRecord.id)
  }

  async function taskCreateAndRemoveSuggestion(record: TranscriptRecord, index: number, suggestion: TranscriptTaskSuggestion) {
    const created = await taskCreateFromSuggestion(record, suggestion)
    if (created) {
      // Identical to the App-side flow: persist the resulting draft after removal.
      // Kept as created, so a later extraction never offers the same task again.
      const nextText = resolveTaskSuggestionAt(ctx.taskSuggestionDraftText(record), index, 'created')
      const nextSuggestions = parseTaskSuggestionDraft(nextText)
      ctx.markObjectFieldTouched(`transcript:${record.id}`, 'taskSuggestions')
      ctx.patchDraft(record.id, 'taskSuggestions', nextText)
      void ctx.transcriptDraftSave(record, { taskSuggestions: nextSuggestions })
    }
  }

  async function taskMergeTasks(taskIds: string[]) {
    if (!ctx.workspaceReady || taskIds.length < 2) return
    const records = (await Promise.all(taskIds.map(async (id) => (
      ctx.taskRecords.find((r) => r.id === id) ?? await ctx.loadObject('task', id) as TaskRecord | null
    )))).filter((r): r is TaskRecord => Boolean(r))
    if (records.length < 2 || !records[0]) return
    // Every referrer in the vault, not just the loaded ones; without the index a merge would
    // leave references to the merged-away tasks dangling, so it does not run.
    const referrers = await ctx.loadObjectReferrers(records.map((record) => record.id))
    if (!referrers) {
      ctx.showAppError(appErrorDetailEntry(vaultPathForObject('task', records[0].id), mergeNeedsIndexMessage))
      return
    }

    for (const record of records) {
      const thing = ctx.taskRecords.find((t) => t.id === record.id)
      if (thing && await taskDraftDirty(thing)) await saveRecord(thing)
    }

    const now = nowDate().toISOString()
    // Merging is not needed at first paint: its code loads on first use.
    const { buildProvenanceNoteBody, mergeTasks } = await import('../../domain/mergeTasks')
    const preview = mergeTasks({ tasks: records, allObjects: referrers, now })
    // The confirm's counts are each survivor's own preview, so a different pick is not told the default's counts.
    const previews = new Map(records.map((record) => [record.id, record.id === preview.survivor.id ? preview : mergeTasks({ tasks: records, allObjects: referrers, now, chosenId: record.id })]))
    const chosenId = await ctx.confirmMergeTask(
      records,
      (id) => ({ refsCount: previews.get(id)?.updatedReferencingObjects.length ?? 0, childTaskCount: previews.get(id)?.childTasksReparented ?? 0 }),
      preview.survivor.id,
    )
    if (typeof chosenId !== 'string') return
    // The merge writes after the user answered: quit, a vault switch and a sync wait until the saves, the reference updates and the delete of the merged-away objects all settled.
    await trackPendingSave((async () => {
      const result = previews.get(chosenId) ?? mergeTasks({ tasks: records, allObjects: referrers, now, chosenId })

      const provenanceBody = buildProvenanceNoteBody(result.provenance)
      const provenanceNoteRecord: NoteRecord = { ...createNote('Task merge provenance', provenanceBody), taskId: result.survivor.id }

      const objectById = new Map<string, WorkspaceObject>([...referrers, ...records].map((object) => [object.id, object]))
      const survivorPrevious = objectById.get(result.survivor.id)
      if (!survivorPrevious) {
        ctx.showAppError(appErrorCodeEntry('task-merge-survivor-missing', vaultPathForObject('task', result.survivor.id)))
        return
      }
      const mutations: SaveManyRequest['mutations'] = saveUpdatedReferencingObjectMutations(result.updatedReferencingObjects, objectById)
      mutations.push(saveManySaveMutation('task', result.survivor, survivorPrevious, vaultPathForObject('task', result.survivor.id)))
      mutations.push(saveObjectMutationRequest({
        kind: 'note',
        object: provenanceNoteRecord,
        errorPath: vaultPathForObject('note', provenanceNoteRecord.id),
      }))

      const report = await ctx.saveManyObjectMutations({ source: 'orchestrator', mutations })
      const failed = mutationFailure(report)
      if (failed) {
        ctx.showAppError(vaultWriteFailureEntry(failed.path ?? vaultPathForObject('task', result.survivor.id), failed))
        return
      }

      if (!(await deleteMergedAway(ctx.runDeleteSet, 'Merged tasks', 'task', result.deletedTaskIds, objectById))) return

      ctx.setSelectedObjectId('task', result.survivor.id)
      ctx.openTaskPanel(result.survivor.id)
    })())
  }

  async function taskCreateFromChecklist(request: ChecklistTaskCreateRequest): Promise<PromotedChecklistTask> {
    if (!ctx.workspaceReady) throw new Error('The workspace is not ready.')
    const today = request.today ?? nowDate()
    const mentions = promotedChecklistMentions({ ...request, today })
    const people = await resolveTypedMentions(ctx.readModel, mentions, {
      personRecords: ctx.personRecords,
      currentUserId: ctx.vaultSettings.currentUserId,
    })
    const created = createPromotedChecklistTask({
      ...request,
      today,
      people,
      currentUserId: ctx.vaultSettings.currentUserId ?? '',
    })
    const report = await ctx.saveObjectMutation({
      ...saveObjectRequest('task', created.task, undefined, 'orchestrator'),
      createOnly: true,
    })
    throwIfMutationFailed(report, 'the task could not be saved')
    return created
  }

  return {
    taskCreateFromButton,
    taskCreateFromSuggestion,
    taskCreateFromChecklist,
    tasksCreateFromChatSuggestions,
    taskDraftClone,
    taskCreateFromChatMessage,
    taskWithNoteCreateFromChatMessage,
    taskCreateAndRemoveSuggestion,
    taskMergeTasks,
  }
}

function titleFromChatMessageClip(text: string, fallback: string) {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find(Boolean)
    ?.slice(0, 80)
    || fallback
}
