// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTask } from '../../domain/markdown'
import { createBlankRoutineRecord } from '../../domain/routineCreation'
import type { ObjectKind, PersonRecord, ProjectRecord, RoutineRecord, TaskRecord, WorkspaceObject } from '../../domain/types'
import { objectSchemas } from '../../domain/objectSchemas'
import { createBlankObjectRecord, schemaKindDraftFieldKeys } from '../../domain/objectCreation'
import { schemaKindEditorState } from '../../domain/objectEditorState'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject, serializeWorkspaceObjectForSave } from '../../domain/objectYaml'
import { mergeObjectRevisions } from '../../domain/objectThreeWayMerge'
import { inboxProjectName, isInboxProjectId } from '../../domain/inboxProject'
import { testReadModelReader } from '../../test/readModelTestClient'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import { failedReport, projectRecordFixture } from '../../test/recordFixtures'
import { flush } from '../../test/kindSaveGolden'
import { taskToEditorDraft } from '../appHelpers'
import type { TaskEditorDraft } from '../types'
import { referenceDraftValueId } from '../../domain/referenceDraft'
import { normalizeTaskStatusBeforeCheck } from '../../domain/taskRecord'
import { applyObjectSaveTransforms } from '../../domain/ruleAdapters'
import { localDateKey } from '../uiText'
import { normalizedTags } from '../../domain/taskNoteTags'
import { rememberCloneSource } from '../cloneSources'
import { bindVaultDeletedLocally } from '../../services/localObjectMergeHints'
import type { SaveObjectRequest } from '../objectMutationCoordinator'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { pendingSavesSettled } from '../pendingSaves'
import { TRACKED_WRITE_HOOKS, bindAppHooks, type HookRegistry, type ShellHookContext } from '../kindHooks/kindHooks'
import type { RoutineOrchestratorContext } from './routineOrchestrators'
import { bindRoutinePanelVault, routinePanelVaultBinding } from './routinePanelVaults'
import type { TaskOrchestratorContext } from './taskOrchestrators'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import { draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { cloneSourcePath, forgetCloneSource } from '../cloneSources'
import { saveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { vaultWriteErrorEntry, appErrorCodeEntry, appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { userFacingError } from '../../domain/errorText/errorCore'
import { scalarText } from '../../domain/scalarText'
import type { ObjectKindRecordMap } from '../../domain/types'
import type { SchemaKindOrchestratorContext } from './schemaKindOrchestrators'
import { deviceAssignmentField } from '../../domain/deviceAssignment'
import { assembleSavedRecord, runKindSave, saveKindPanel, kindSaveFields, type KindSaveContext, type KindSaveSpec } from './kindSave'
import { routineSaveHooks } from '../kindHooks/routine.save'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { taskSaveHooks } from '../kindHooks/task.save'

const routineSpec = (ctx: RoutineOrchestratorContext) => assembleKindSaveSpec('routine', routineSaveHooks, { ...ctx, routinePanelVaultBinding }, { records: ctx.routineRecords, draftField: ctx.draftField })
const taskSaveSpec = (ctx: TaskOrchestratorContext) => assembleKindSaveSpec('task', taskSaveHooks, ctx, { records: ctx.taskRecords, draftField: ctx.draftField })
const unusedDraftField = (_key: string, _field: string, fallback: unknown) => fallback
const unusedBlank = () => { throw new Error('unused') }
const now = new Date('2026-11-01T12:00:00.000Z')
const fileWith = (kind: ObjectKind, record: WorkspaceObject) => {
  const text = serializeWorkspaceObject(kind, record, { preserveUnknownFrom: null })
  const added = '# a comment that travels\nfutureKey = 1\n'
  return text.startsWith('+++\n') ? `+++\n${added}${text.slice(4)}` : `${added}${text}`
}

type Capture = { result: unknown; requests: SaveObjectRequest[]; errors: unknown[]; other: unknown[] }

function bytesOf(kind: ObjectKind, request: SaveObjectRequest, file: string | null) {
  const save = serializeWorkspaceObjectForSave(kind, request.object, { preserveUnknownFrom: file })
  return [save.text, save.keptText, save.droppedLines]
}

/** Old and new, same inputs: same result, same request, same errors, the same file bytes, new file and replaced file. */
/** whenEmpty = "absent" (CFG-fix-5 item 2): the old hand saves kept an empty text or list in the object; the file and the new save leave it out. */
const withoutEmpty = (object: object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== '' && value !== undefined && !(Array.isArray(value) && value.length === 0)))
function expectSameWrite(kind: ObjectKind, record: WorkspaceObject, oldRun: Capture, newRun: Capture, bytesOnly = false) {
  expect(newRun.result).toBe(oldRun.result)
  expect(newRun.errors).toEqual(oldRun.errors)
  expect(newRun.other).toEqual(oldRun.other)
  expect(newRun.requests).toHaveLength(oldRun.requests.length)
  const replaced = fileWith(kind, record)
  oldRun.requests.forEach((request, index) => {
    const next = newRun.requests[index] as SaveObjectRequest
    const { object: oldObject, ...oldRest } = request
    const { object: newObject, ...newRest } = next
    expect(newRest).toEqual(oldRest)
    if (!bytesOnly) expect(withoutEmpty(newObject)).toEqual(withoutEmpty(oldObject))
    for (const file of [null, replaced]) expect(bytesOf(kind, next, file)).toEqual(bytesOf(kind, request, file))
  })
}


// ---- frozen old bodies: copied from the orchestrators. Replace each with the current body when the run starts. ----
function oldDraftToTask(task: TaskRecord, draft: TaskEditorDraft, today = localDateKey(), currentUserId = ''): TaskRecord {
  const updatedAt = new Date().toISOString()
  const assembled: TaskRecord = {
    ...task,
    name: draft.name,
    status: draft.status,
    assignees: [...draft.assignees],
    dueDate: draft.dueDate || undefined,
    urgent: draft.urgent,
    projectId: referenceDraftValueId(draft.projectId, 'project') || undefined,
    parentTaskId: referenceDraftValueId(draft.parentTaskId, 'task') || undefined,
    transcriptId: referenceDraftValueId(draft.transcriptId, 'transcript') || undefined,
    completedAt: draft.completedAt || undefined,
    recurrence: draft.recurrence,
    updatedAt,
  }
  // Owning teams: the draft's list when it has one (empty clears the field).
  const assigneeTeams = draft.assigneeTeams ?? task.assigneeTeams
  if (assigneeTeams?.length) assembled.assigneeTeams = [...assigneeTeams]
  else delete assembled.assigneeTeams
  // Tags: the draft's list when it has one (empty clears the field), in lower case.
  const tags = normalizedTags(draft.tags ?? task.tags)
  if (tags.length > 0) assembled.tags = tags
  else delete assembled.tags
  // A task the panel reopens drops its status before a checkbox check (the record it keeps, too).
  return normalizeTaskStatusBeforeCheck(applyObjectSaveTransforms('task', assembled, { today, currentUserId }))
}

function oldTaskEditorDraftFromField(
  task: TaskRecord,
  draftField: (id: string, key: string, fallback: unknown) => unknown,
): TaskEditorDraft {
  const base = taskToEditorDraft(task)
  const assigneeTeams = draftField(task.id, 'assigneeTeams', base.assigneeTeams) as string[] | undefined
  const tags = draftField(task.id, 'tags', base.tags) as string[] | undefined
  return {
    ...(assigneeTeams ? { assigneeTeams } : {}),
    ...(tags ? { tags } : {}),
    name: draftField(task.id, 'name', base.name) as string,
    status: draftField(task.id, 'status', base.status) as TaskEditorDraft['status'],
    assignees: draftField(task.id, 'assignees', base.assignees) as string[],
    dueDate: draftField(task.id, 'dueDate', base.dueDate) as string,
    urgent: draftField(task.id, 'urgent', base.urgent) as boolean,
    projectId: draftField(task.id, 'projectId', base.projectId) as string,
    parentTaskId: draftField(task.id, 'parentTaskId', base.parentTaskId) as string,
    transcriptId: draftField(task.id, 'transcriptId', base.transcriptId) as string,
    completedAt: draftField(task.id, 'completedAt', base.completedAt) as string,
    recurrence: draftField(task.id, 'recurrence', base.recurrence) as string,
  }
}


function oldRoutineDraftSave(ctx: RoutineOrchestratorContext, record: RoutineRecord) {
  if (!ctx.workspaceReady || !ctx.routineEditorState(record).valid) return false
  const existing = ctx.routineRecords.find((item) => item.id === record.id)
  const modelProvider = (ctx.draftField(record.id, 'modelProvider', record.modelProvider ?? '') as string).trim()
  const model = (ctx.draftField(record.id, 'model', record.model ?? '') as string).trim()
  const modelBaseUrl = (ctx.draftField(record.id, 'modelBaseUrl', record.modelBaseUrl ?? '') as string).trim()
  const runsOnDeviceId = (ctx.draftField(record.id, 'runsOnDeviceId', record.runsOnDeviceId ?? '') as string).trim()
  const enabled = ctx.draftField(record.id, 'enabled', record.enabled) === true
  const reads = ctx.draftField(record.id, 'reads', record.reads)
  const writeApproval = ctx.draftField(record.id, 'writeApproval', record.writeApproval) as RoutineRecord['writeApproval']
  const missedRun = ctx.draftField(record.id, 'missedRun', record.missedRun) as RoutineRecord['missedRun']
  const runRequestedAt = (ctx.draftField(record.id, 'runRequestedAt', record.runRequestedAt ?? '') as string).trim()
  const updatedAt = new Date().toISOString()
  // Turning it on stamps enabledAt: a routine never catches up a slot from before (LR2).
  const turnedOn = enabled && !(existing ?? record).enabled
  const saved: RoutineRecord = {
    ...record,
    name: ctx.draftField(record.id, 'name', record.name) as string,
    cron: (ctx.draftField(record.id, 'cron', record.cron) as string).trim(),
    enabled,
    ...(turnedOn ? { enabledAt: updatedAt } : {}),
    actionType: ctx.draftField(record.id, 'actionType', record.actionType) as RoutineRecord['actionType'],
    prompt: ctx.draftField(record.id, 'prompt', record.prompt) as string,
    modelProvider: modelProvider ? modelProvider as RoutineRecord['modelProvider'] : undefined,
    model,
    modelBaseUrl,
    ...deviceAssignmentField(runsOnDeviceId),
    ...(writeApproval ? { writeApproval } : {}),
    ...(missedRun ? { missedRun } : {}),
    ...(Array.isArray(reads) ? { reads: reads.map(String) } : {}),
    ...(runRequestedAt ? { runRequestedAt } : {}),
    updatedAt,
  }
  const path = vaultPathForObject('routine', saved.id)
  const reportSaveError = (error: unknown) => {
    ctx.showAppError(appErrorDetailEntry(path, userFacingError(error, { action: 'save the routine' })), { supersedes: 'save' })
  }
  const bound = routinePanelVaultBinding(saved.id)
  if (bound) {
    const { vaultId, write: writer } = bound
    if (!writer) {
      ctx.showAppError(appErrorCodeEntry('vault-not-open', path))
      return false
    }
    const outcome = writer(vaultId, saved)
    if (outcome === 'missing') {
      ctx.showAppError(appErrorCodeEntry('vault-not-open', path))
      return false
    }
    void Promise.resolve(outcome).catch(reportSaveError)
    return true
  }
  void (async () => {
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('routine', saved, existing, 'orchestrator', path))
      throwIfMutationFailed(report)
    } catch (error) {
      return reportSaveError(error)
    }
  })()
  return true
}


async function oldTaskDraftSave(ctx: TaskOrchestratorContext, task: TaskRecord) {
  if (!ctx.workspaceReady) return false
  const draft = ctx.taskEditorDraft(task)
  const drafts = draftFieldSnapshot(ctx.draftField)
  // Validity (parent cycles, unpicked reference text), answered through the client. The
  // draft already holds the reference ids (KIND-3): nothing is matched by name here.
  const valid = await resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.task(task).valid)
  if (!valid) return false
  const existing = ctx.taskRecords.find((record) => record.id === task.id)
  const savedTaskBase = oldDraftToTask(task, draft, undefined, ctx.vaultSettings.currentUserId ?? '')
  const sequenceContext = savedTaskBase.parentTaskId
    ? { kind: 'parentTask' as const, id: savedTaskBase.parentTaskId }
    : savedTaskBase.projectId
      ? { kind: 'project' as const, id: savedTaskBase.projectId }
      : null
  const savedTask = {
    ...savedTaskBase,
    sequence: existing?.sequence ?? savedTaskBase.sequence ?? (sequenceContext ? await ctx.nextTaskSequenceForContext(sequenceContext, task.id) : 0),
  }
  const savedRecord = savedTask
  if (draftSaveLostToLocalDelete(savedRecord.id, ctx.sessionVaultId)) return false
  const path = vaultPathForObject('task', savedRecord.id)
  const unknownFromPath = existing ? undefined : cloneSourcePath(ctx.sessionVaultId, savedRecord.id)
  void (async () => {
    try {
      const report = await ctx.saveObjectMutation({ ...saveObjectRequest('task', savedRecord, existing, 'orchestrator', path), ...(unknownFromPath ? { unknownFromPath } : {}) })
      throwIfMutationFailed(report)
      forgetCloneSource(ctx.sessionVaultId, savedRecord.id)
      const target = ctx.pendingSingleReferenceTargets.take([`task:${savedRecord.id}`])
      if (target && target.refKind === 'task') ctx.patchDraft(target.recordId, target.draftFieldName, savedRecord.id)
    } catch (error) {
      ctx.showAppError(vaultWriteErrorEntry(path, error, 'object-save-failed', 'task'), { supersedes: 'save' })
    }
  })()
  return true
}


function coerceDraftValue(kind: ObjectKind, key: string, value: unknown, fallback: unknown): unknown {
  const field = objectSchemas[kind].fields.find((item) => item.key === key)
  if (!field) return fallback
  if (field.type === 'boolean') return value === true
  if (field.type === 'number') return Number.isFinite(Number(value)) ? Number(value) : fallback
  if (field.type === 'string[]' || field.type === 'id[]') return Array.isArray(value) ? value : fallback
  if (value === undefined || value === null) return fallback
  return scalarText(value)
}

function oldSchemaDraftSave<K extends ObjectKind>(kind: K, ctx: SchemaKindOrchestratorContext<K>, record: ObjectKindRecordMap[K]) {
  const draftFieldTyped = ctx.draftField as <T>(objectKey: string, field: string, fallback: T) => T
  if (!ctx.workspaceReady || !schemaKindEditorState(kind, record, ctx.records, draftFieldTyped).valid) return false
  const existing = ctx.records.find((item) => item.id === record.id)
  const recordFields = record as unknown as Record<string, unknown>
  const draftPatch: Record<string, unknown> = {}
  for (const key of schemaKindDraftFieldKeys(kind)) {
    draftPatch[key] = coerceDraftValue(kind, key, ctx.draftField(record.id, key, recordFields[key]), recordFields[key])
  }
  const saved = { ...record, ...draftPatch, updatedAt: new Date().toISOString() } as ObjectKindRecordMap[K]
  const path = vaultPathForObject(kind, saved.id)
  void (async () => {
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest(kind, saved, existing, 'orchestrator', path))
      throwIfMutationFailed(report)
    } catch (error) {
      ctx.showAppError(vaultWriteErrorEntry(path, error, 'object-save-failed', kind), { supersedes: 'save' })
    }
  })()
  return true
}


// ---- task -------------------------------------------------------------------------------------

type TaskCase = {
  name: string
  record: Partial<TaskRecord>
  drafts?: Record<string, unknown>
  loaded?: boolean
  ctx?: Partial<TaskOrchestratorContext>
  /** The in-memory record may differ where the file does not (urgent undefined against false). */
  bytesOnly?: boolean
  /** What the old save wrote (so a case can't pass by writing nothing that matters). */
  wrote?: Partial<Record<string, unknown>>
}

function taskContext(record: TaskRecord, testCase: TaskCase) {
  const capture: Capture = { result: undefined, requests: [], errors: [], other: [] }
  const drafts = testCase.drafts ?? {}
  const draftField = ((_key: string, field: string, fallback: unknown) => (field in drafts ? drafts[field] : fallback)) as TaskOrchestratorContext['draftField']
  const records = testCase.loaded === false ? [] : [record]
  const ctx = {
    sessionVaultId: 'vault_golden',
    workspaceReady: true,
    readModel: testReadModelReader(null),
    taskRecords: records,
    vaultSettings: { currentUserId: 'person_me' },
    draftField,
    patchDraft: (...args: unknown[]) => capture.other.push(['patchDraft', ...args]),
    saveObjectMutation: async (request: SaveObjectRequest) => { capture.requests.push(request); return okObjectMutationReport() },
    showAppError: (...args: unknown[]) => capture.errors.push(args),
    editorStatesFor: () => ({ editorStates: { task: () => ({ dirty: true, valid: true }) } }),
    taskEditorDraft: (task: TaskRecord) => oldTaskEditorDraftFromField(task, draftField),
    nextTaskSequenceForContext: (context: unknown, excluded: unknown) => { capture.other.push(['sequence', context, excluded]); return 41 },
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    ...testCase.ctx,
  } as unknown as TaskOrchestratorContext
  return { ctx, capture }
}

function taskSaveContext(ctx: TaskOrchestratorContext): KindSaveContext<'task'> {
  return { workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.taskRecords, draftField: ctx.draftField as KindSaveContext<'task'>['draftField'], saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError }
}

const baseTask = { id: 'task_golden', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
const provenance = { sourceId: 'source_a', sourceQuoteText: 'quoted', sourceChatId: 'chat_260601_120000_0a0a', sourceChatMessageId: 'msg_1', sourcePaperId: 'paper_a', sourcePaperRowId: 'row_1' }

const taskCases: TaskCase[] = [
  { name: 'no drafts', record: {} },
  { name: 'rename', record: {}, drafts: { name: 'New name' }, wrote: { name: 'New name' } },
  { name: 'name is not trimmed', record: {}, drafts: { name: '  spaced  ' }, wrote: { name: '  spaced  ' } },
  { name: 'missing optional fields, minimal record', record: { dueDate: undefined, projectId: undefined, tags: undefined, assigneeTeams: undefined, recurrence: undefined, completedAt: undefined } },
  { name: 'record with no urgent key', record: { urgent: undefined as unknown as boolean }, bytesOnly: true },
  { name: 'status open to done stamps completedAt', record: { status: 'open' }, drafts: { status: 'done' }, wrote: { status: 'done' } },
  { name: 'status done to open clears completedAt and statusBeforeCheck', record: { status: 'done', completedAt: '2026-10-01', statusBeforeCheck: 'open' as never }, drafts: { status: 'open', completedAt: '' }, wrote: { status: 'open' } },
  { name: 'status stays done keeps statusBeforeCheck', record: { status: 'done', completedAt: '2026-10-01', statusBeforeCheck: 'open' as never }, drafts: { name: 'still done' } },
  { name: 'status new to open with no owner assigns me', record: { status: 'new', assignees: [] }, drafts: { status: 'open' }, wrote: { assignees: ['person_me'] } },
  { name: 'status new to open, team owned, assigns nobody', record: { status: 'new', assignees: [], assigneeTeams: ['team_a'] }, drafts: { status: 'open' }, wrote: { assignees: [] } },
  { name: 'stored timestamp completedAt saves date only', record: { status: 'done', completedAt: '2026-10-01T09:30:00.000Z' }, wrote: { completedAt: '2026-10-01' } },
  { name: 'recurrence set', record: {}, drafts: { recurrence: 'weekly' }, wrote: { recurrence: 'weekly' } },
  { name: 'recurrence cleared', record: { recurrence: 'weekly' }, drafts: { recurrence: '' } },
  { name: 'recurrence occurrence keeps its links, drafts on them ignored', record: { recurrence: 'daily', recurrenceSourceId: 'task_src', recurrenceSuccessorDate: '2026-12-01' }, drafts: { recurrenceSourceId: 'task_other', recurrenceSuccessorDate: '2099-01-01' }, wrote: { recurrenceSourceId: 'task_src', recurrenceSuccessorDate: '2026-12-01' } },
  { name: 'recurrence done', record: { recurrence: 'daily', status: 'open' }, drafts: { status: 'done' } },
  { name: 'tags normalized, lower case, deduped', record: {}, drafts: { tags: ['Alpha', 'alpha', 'BETA'] } },
  { name: 'tags cleared', record: { tags: ['a'] }, drafts: { tags: [] } },
  { name: 'tags kept with no draft', record: { tags: ['b', 'a'] } },
  { name: 'empty stored tags and teams', record: { tags: [], assigneeTeams: [] } },
  { name: 'teams set and cleared', record: { assigneeTeams: ['team_a'] }, drafts: { assigneeTeams: ['team_b', 'team_c'] }, wrote: { assigneeTeams: ['team_b', 'team_c'] } },
  { name: 'teams cleared', record: { assigneeTeams: ['team_a'] }, drafts: { assigneeTeams: [] } },
  { name: 'assignees', record: { assignees: ['person_a'] }, drafts: { assignees: ['person_b', 'person_a'] }, wrote: { assignees: ['person_b', 'person_a'] } },
  { name: 'due date set', record: {}, drafts: { dueDate: '2026-12-25' }, wrote: { dueDate: '2026-12-25' } },
  { name: 'due date cleared', record: { dueDate: '2026-12-25' }, drafts: { dueDate: '' } },
  { name: 'urgent on', record: {}, drafts: { urgent: true }, wrote: { urgent: true } },
  { name: 'project picked, draft key differs', record: {}, drafts: { projectId: 'project_garden' }, wrote: { projectId: 'project_garden' } },
  { name: 'project cleared', record: { projectId: 'project_garden' }, drafts: { projectId: '' } },
  { name: 'project typed text never saves', record: { projectId: 'project_garden' }, drafts: { projectId: 'garden' } },
  { name: 'project draft spaces around the id', record: {}, drafts: { projectId: ' project_garden ' } },
  { name: 'a draft under the record key projectId is ignored', record: {}, drafts: { projectId: 'project_wrong' } },
  { name: 'parent and transcript', record: {}, drafts: { parentTaskId: 'task_parent', transcriptId: 'transcript_x' }, wrote: { parentTaskId: 'task_parent', transcriptId: 'transcript_x' } },
  { name: 'new task in a project asks for the next sequence', record: { sequence: undefined }, loaded: false, drafts: { projectId: 'project_garden' }, wrote: { sequence: 41 } },
  { name: 'new task under a parent asks for the next sequence', record: { sequence: undefined }, loaded: false, drafts: { parentTaskId: 'task_parent', projectId: 'project_garden' }, wrote: { sequence: 41 } },
  { name: 'new task with no context', record: { sequence: undefined }, loaded: false },
  { name: 'loaded sequence wins over draft', record: { sequence: 7 }, drafts: { sequence: 99, projectId: 'project_garden' }, wrote: { sequence: 7 } },
  { name: 'provenance kept, drafts on it ignored', record: provenance, drafts: { sourceId: 'source_z', sourceChatId: 'chat_260601_120000_0b0b', sourceQuoteText: 'z', sourcePaperRowId: 'z' }, wrote: provenance },
  { name: 'statusBeforeCheck draft ignored', record: { status: 'done', completedAt: '2026-10-01' }, drafts: { statusBeforeCheck: 'open' } },
  { name: 'pinned and archived kept, drafts ignored', record: { pinned: true, archived: true }, drafts: { pinned: false, archived: false }, wrote: { pinned: true, archived: true } },
  { name: 'tricky text', record: {}, drafts: { name: 'quote " back\\slash \n newline ☕ مرحبا' } },
  { name: 'refused: invalid', record: {}, drafts: { name: 'x' }, ctx: { editorStatesFor: () => ({ editorStates: { task: () => ({ dirty: true, valid: false }) } }) } as never },
  { name: 'refused: vault closed', record: {}, ctx: { workspaceReady: false } },
]

function goldenTask(testCase: TaskCase): TaskRecord {
  const created = createTask('Golden task', baseTask as never)
  return { ...created, ...baseTask, sequence: 3, ...testCase.record }
}

describe('task: old and new write the same bytes', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now) })
  afterEach(() => { vi.useRealTimers() })

  it.each(taskCases.map((testCase) => [testCase.name, testCase] as const))('%s', async (_name, testCase) => {
    const record = goldenTask(testCase)
    const before = taskContext(record, testCase)
    before.capture.result = await oldTaskDraftSave(before.ctx, record)
    await flush()
    const after = taskContext(record, testCase)
    after.capture.result = await runKindSave(taskSaveSpec(after.ctx), record, taskSaveContext(after.ctx))
    await flush()
    expectSameWrite('task', record, before.capture, after.capture, testCase.bytesOnly)
    if (testCase.wrote) expect(before.capture.requests[0]?.object).toMatchObject(testCase.wrote)
  })

  it('a clone keeps its source file unknown keys, once', async () => {
    const testCase: TaskCase = { name: 'clone', record: {}, loaded: false }
    const record = goldenTask(testCase)
    rememberCloneSource('vault_golden', record.id, 'tasks/source.toml')
    const before = taskContext(record, testCase)
    before.capture.result = await oldTaskDraftSave(before.ctx, record)
    await flush()
    expect(before.capture.requests[0]?.unknownFromPath).toBe('tasks/source.toml')
    rememberCloneSource('vault_golden', record.id, 'tasks/source.toml')
    const after = taskContext(record, testCase)
    after.capture.result = await runKindSave(taskSaveSpec(after.ctx), record, taskSaveContext(after.ctx))
    await flush()
    expectSameWrite('task', record, before.capture, after.capture)
    const again = taskContext(record, testCase)
    await runKindSave(taskSaveSpec(again.ctx), record, taskSaveContext(again.ctx))
    await flush()
    expect(again.capture.requests[0]?.unknownFromPath).toBeUndefined()
  })

  it('the field that opened the draft panel gets the saved id', async () => {
    const run = async (save: (ctx: TaskOrchestratorContext, record: TaskRecord) => unknown) => {
      const testCase: TaskCase = { name: 'pending', record: {}, loaded: false }
      const record = goldenTask(testCase)
      const { ctx, capture } = taskContext(record, testCase)
      ctx.pendingSingleReferenceTargets.set(`task:${record.id}`, { refKind: 'task', recordId: 'note_a', draftFieldName: 'task' } as never)
      capture.result = await save(ctx, record)
      await flush()
      return capture
    }
    const before = await run((ctx, record) => oldTaskDraftSave(ctx, record))
    const after = await run((ctx, record) => runKindSave(taskSaveSpec(ctx), record, taskSaveContext(ctx)))
    expect(before.other).toContainEqual(['patchDraft', 'note_a', 'task', 'task_golden'])
    expect(after.other).toEqual(before.other)
  })

  it('a failed save and a rejected write report the same error', async () => {
    for (const saveObjectMutation of [async () => failedReport('disk full', {}, { kind: 'task', objectId: 'task_golden' }), async () => { throw new Error('boom') }]) {
      const testCase: TaskCase = { name: 'failure', record: {}, ctx: { saveObjectMutation } as never }
      const record = goldenTask(testCase)
      const before = taskContext(record, testCase)
      before.capture.result = await oldTaskDraftSave(before.ctx, record)
      await flush()
      const after = taskContext(record, testCase)
      after.capture.result = await runKindSave(taskSaveSpec(after.ctx), record, taskSaveContext(after.ctx))
      await flush()
      expect(before.capture.errors).toHaveLength(1)
      expect(after.capture.errors).toEqual(before.capture.errors)
    }
  })

  it('drafts are read before the read model answers: a panel closing meanwhile loses nothing', async () => {
    const run = async (save: (ctx: TaskOrchestratorContext, record: TaskRecord) => unknown) => {
      const drafts: Record<string, unknown> = { name: 'Typed' }
      const testCase: TaskCase = { name: 'closing', record: {}, drafts }
      const record = goldenTask(testCase)
      const { ctx, capture } = taskContext(record, testCase)
      const pending = save(ctx, record)
      delete drafts.name
      await pending
      await flush()
      return capture.requests[0]?.object as TaskRecord
    }
    expect((await run((ctx, record) => oldTaskDraftSave(ctx, record))).name).toBe('Typed')
    expect((await run((ctx, record) => runKindSave(taskSaveSpec(ctx), record, taskSaveContext(ctx)))).name).toBe('Typed')
  })
})

// ---- routine ----------------------------------------------------------------------------------

type RoutineCase = { name: string; record?: Partial<RoutineRecord>; drafts?: Record<string, unknown>; existing?: Partial<RoutineRecord> | null; valid?: boolean; ready?: boolean; wrote?: Record<string, unknown>; absent?: string[] }

function routineRecord(fields: Partial<RoutineRecord> = {}): RoutineRecord {
  return { ...createBlankRoutineRecord({ id: 'routine_golden', name: 'Golden', now: '2026-01-01T00:00:00.000Z', runsOnDeviceId: 'device_mac' } as never), prompt: 'Write', ...fields }
}

function routineContext(record: RoutineRecord, testCase: RoutineCase, saveObjectMutation?: unknown) {
  const capture: Capture = { result: undefined, requests: [], errors: [], other: [] }
  const drafts = testCase.drafts ?? {}
  const loaded = testCase.existing === null ? [] : [testCase.existing ? { ...record, ...testCase.existing } : record]
  const ctx = {
    workspaceReady: testCase.ready ?? true,
    routineRecords: loaded,
    reportRecords: [],
    draftField: (_key: string, field: string, fallback: unknown) => (field in drafts ? drafts[field] : fallback),
    saveObjectMutation: saveObjectMutation ?? (async (request: SaveObjectRequest) => { capture.requests.push(request); return okObjectMutationReport() }),
    showAppError: (...args: unknown[]) => capture.errors.push(args),
    routineEditorState: () => ({ valid: testCase.valid ?? true }),
  } as unknown as RoutineOrchestratorContext
  return { ctx, capture }
}

function routineSaveContext(ctx: RoutineOrchestratorContext): KindSaveContext<'routine'> {
  return { workspaceReady: ctx.workspaceReady, sessionVaultId: 'vault_golden', records: ctx.routineRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError }
}

const routineCases: RoutineCase[] = [
  { name: 'no drafts', wrote: { name: 'Golden' } },
  { name: 'all text drafts', drafts: { name: ' Spaced ', cron: ' @daily ', prompt: ' p ', actionType: 'sandbox' }, wrote: { name: ' Spaced ', cron: '@daily', prompt: ' p ', actionType: 'sandbox' } },
  { name: 'turning on stamps enabledAt', record: { enabled: false }, drafts: { enabled: true }, wrote: { enabled: true, enabledAt: now.toISOString() } },
  { name: 'staying on does not', record: { enabled: true, enabledAt: '2026-05-05T00:00:00.000Z' }, drafts: { name: 'x' }, wrote: { enabledAt: '2026-05-05T00:00:00.000Z' } },
  { name: 'turning off keeps enabledAt', record: { enabled: true, enabledAt: '2026-05-05T00:00:00.000Z' }, drafts: { enabled: false }, wrote: { enabled: false, enabledAt: '2026-05-05T00:00:00.000Z' } },
  { name: 'turned on, not loaded, panel copy off', record: { enabled: false }, existing: null, drafts: { enabled: true }, wrote: { enabledAt: now.toISOString() } },
  { name: 'draft on, not loaded, panel copy on', record: { enabled: true }, existing: null, drafts: { enabled: true }, absent: ['enabledAt'] },
  { name: 'loaded on beats a stale panel copy off', record: { enabled: false }, existing: { enabled: true }, drafts: { enabled: true }, absent: ['enabledAt'] },
  { name: 'loaded off beats a stale panel copy on', record: { enabled: true }, existing: { enabled: false }, drafts: { enabled: true }, wrote: { enabledAt: now.toISOString() } },
  { name: 'enabled non-boolean draft is off', record: { enabled: true }, drafts: { enabled: 'true' }, wrote: { enabled: false } },
  { name: 'enabledAt draft ignored', drafts: { enabledAt: '2099-01-01T00:00:00.000Z' }, absent: ['enabledAt'] },
  { name: 'model fields set, trimmed', drafts: { modelProvider: ' openai ', model: ' gpt ', modelBaseUrl: ' http://x ' }, wrote: { modelProvider: 'openai', model: 'gpt', modelBaseUrl: 'http://x' } },
  { name: 'model fields cleared', record: { modelProvider: 'openai', model: 'gpt', modelBaseUrl: 'http://x' }, drafts: { modelProvider: ' ', model: '', modelBaseUrl: '  ' }, absent: ['modelProvider', 'model', 'modelBaseUrl'] },
  { name: 'missing optional fields', record: { modelProvider: undefined, model: undefined, modelBaseUrl: undefined, reads: undefined, runRequestedAt: undefined, enabledAt: undefined, runsOnDeviceId: undefined, writeApproval: undefined, missedRun: undefined } },
  { name: 'device picked', drafts: { runsOnDeviceId: ' sync-phone ' }, wrote: { runsOnDeviceId: 'sync-phone' } },
  { name: 'device cleared', drafts: { runsOnDeviceId: '  ' }, absent: ['runsOnDeviceId'] },
  { name: 'writes changed', drafts: { writeApproval: 'allow' }, wrote: { writeApproval: 'allow' } },
  { name: 'writes empty draft keeps the record', record: { writeApproval: 'deny' }, drafts: { writeApproval: '' }, wrote: { writeApproval: 'deny' } },
  { name: 'missed run changed', drafts: { missedRun: 'skip' }, wrote: { missedRun: 'skip' } },
  { name: 'missed run empty draft keeps the record', record: { missedRun: 'skip' as never }, drafts: { missedRun: '' } },
  { name: 'reads set', drafts: { reads: ['notes', 'tasks'] }, wrote: { reads: ['notes', 'tasks'] } },
  { name: 'reads with non-strings', drafts: { reads: [1, 'two'] }, wrote: { reads: ['1', 'two'] } },
  { name: 'reads cleared', record: { reads: ['notes'] }, drafts: { reads: [] }, wrote: { reads: [] } },
  { name: 'reads kept with no draft', record: { reads: ['notes'] }, wrote: { reads: ['notes'] } },
  { name: 'reads non-array draft keeps the record', record: { reads: ['notes'] }, drafts: { reads: 'notes' }, wrote: { reads: ['notes'] } },
  { name: 'reads absent stays absent', record: { reads: undefined }, absent: ['reads'] },
  { name: 'Run on Mac now', drafts: { runRequestedAt: '2026-11-01T11:59:00.000Z' }, wrote: { runRequestedAt: '2026-11-01T11:59:00.000Z' } },
  { name: 'Run on Mac now trimmed', drafts: { runRequestedAt: ' 2026-11-01T11:59:00.000Z ' }, wrote: { runRequestedAt: '2026-11-01T11:59:00.000Z' } },
  { name: 'runRequestedAt empty draft keeps the record', record: { runRequestedAt: '2026-10-01T00:00:00.000Z' }, drafts: { runRequestedAt: ' ' }, wrote: { runRequestedAt: '2026-10-01T00:00:00.000Z' } },
  { name: 'runRequestedAt kept with no draft', record: { runRequestedAt: '2026-10-01T00:00:00.000Z' }, wrote: { runRequestedAt: '2026-10-01T00:00:00.000Z' } },
  { name: 'pinned and archived kept, drafts ignored', record: { pinned: true, archived: true }, drafts: { pinned: false, archived: false }, wrote: { pinned: true, archived: true } },
  { name: 'refused: invalid', valid: false, drafts: { name: 'x' } },
  { name: 'refused: vault closed', ready: false },
]

describe('routine: old and new write the same bytes', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now) })
  afterEach(() => { vi.useRealTimers(); bindRoutinePanelVault('routine_golden', undefined) })

  it.each(routineCases.map((testCase) => [testCase.name, testCase] as const))('%s', async (_name, testCase) => {
    const record = routineRecord(testCase.record)
    const before = routineContext(record, testCase)
    before.capture.result = oldRoutineDraftSave(before.ctx, record)
    // Both dispatch before returning: a plain boolean, the write already asked for.
    const dispatchedByOld = before.capture.requests.length
    const after = routineContext(record, testCase)
    after.capture.result = runKindSave(routineSpec(after.ctx), record, routineSaveContext(after.ctx))
    expect(after.capture.requests.length).toBe(dispatchedByOld)
    await flush()
    // The old body writes model, modelBaseUrl and modelProvider as empty or undefined keys; the skeleton deletes them. The bytes are the same.
    expectSameWrite('routine', record, before.capture, after.capture, true)
    if (testCase.wrote) expect(before.capture.requests[0]?.object).toMatchObject(testCase.wrote)
    for (const key of testCase.absent ?? []) expect((after.capture.requests[0]?.object as unknown as Record<string, unknown>)[key]).toBeUndefined()
  })

  it('a routine panel on another vault writes through that vault, the same record', async () => {
    const written: unknown[][] = []
    const record = routineRecord()
    const testCase: RoutineCase = { name: 'bound', drafts: { name: 'Second vault', enabled: true } }
    bindRoutinePanelVault(record.id, 'vault_two', async (vaultId, saved) => { written.push([vaultId, saved]) })
    const before = routineContext(record, testCase)
    expect(oldRoutineDraftSave(before.ctx, record)).toBe(true)
    const after = routineContext(record, testCase)
    expect(runKindSave(routineSpec(after.ctx), record, routineSaveContext(after.ctx))).toBe(true)
    await flush()
    expect(written).toHaveLength(2)
    const bytes = (entry: unknown[]) => serializeWorkspaceObject('routine', entry[1] as RoutineRecord, { preserveUnknownFrom: null })
    expect(written[1]?.[0]).toBe(written[0]?.[0])
    expect(bytes(written[1] ?? [])).toBe(bytes(written[0] ?? []))
    expect(before.capture.requests.length + after.capture.requests.length).toBe(0)
  })

  it('a bound vault that is not open refuses with the same message; a rejected write reports the same', async () => {
    const record = routineRecord()
    bindRoutinePanelVault(record.id, 'vault_two', () => 'missing')
    const before = routineContext(record, { name: 'x' })
    const after = routineContext(record, { name: 'x' })
    expect(oldRoutineDraftSave(before.ctx, record)).toBe(false)
    expect(runKindSave(routineSpec(after.ctx), record, routineSaveContext(after.ctx))).toBe(false)
    expect(after.capture.errors).toEqual(before.capture.errors)
    expect(before.capture.errors).toHaveLength(1)
    bindRoutinePanelVault(record.id, 'vault_two', async () => { throw new Error('locked') })
    const before2 = routineContext(record, { name: 'x' })
    const after2 = routineContext(record, { name: 'x' })
    oldRoutineDraftSave(before2.ctx, record)
    runKindSave(routineSpec(after2.ctx), record, routineSaveContext(after2.ctx))
    await flush()
    expect(before2.capture.errors).toHaveLength(1)
    expect(after2.capture.errors).toEqual(before2.capture.errors)
  })

  it('a failed save reports the same error', async () => {
    for (const mutation of [async () => failedReport('disk full', {}, { kind: 'routine', objectId: 'routine_golden' }), async () => { throw new Error('boom') }]) {
      const record = routineRecord()
      const before = routineContext(record, { name: 'x' }, mutation)
      const after = routineContext(record, { name: 'x' }, mutation)
      oldRoutineDraftSave(before.ctx, record)
      runKindSave(routineSpec(after.ctx), record, routineSaveContext(after.ctx))
      await flush()
      expect(before.capture.errors).toHaveLength(1)
      expect(after.capture.errors).toEqual(before.capture.errors)
    }
  })
})

// ---- the checks the brief names -----------------------------------------------------------------

const systemKeys = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])

describe('machine fields apply at save', () => {
  it('pins every task and routine field as user-written or machine-written', () => {
    const machine = (kind: ObjectKind, user: readonly { key: string }[]) => {
      const users = new Set(user.map((field) => field.key))
      return objectSchemas[kind].fields.map((field) => field.key).filter((key) => !systemKeys.has(key) && !users.has(key))
    }
    expect(machine('task', kindSaveFields('task')).sort()).toEqual(['recurrenceSourceId', 'recurrenceSuccessorDate', 'sequence', 'sourceChatId', 'sourceChatMessageId', 'sourceId', 'sourcePaperId', 'sourcePaperRowId', 'sourceQuoteText', 'statusBeforeCheck'].sort())
    expect(machine('routine', kindSaveFields('routine'))).toEqual(['enabledAt'])
    for (const field of [...kindSaveFields('task'), ...kindSaveFields('routine')]) expect(objectSchemas.task.fields.some((item) => item.key === field.key) || objectSchemas.routine.fields.some((item) => item.key === field.key)).toBe(true)
  })

  it('today\'s generic list would write those machine fields from a draft', () => {
    expect(schemaKindDraftFieldKeys('routine')).toContain('enabledAt')
    expect(schemaKindDraftFieldKeys('task')).toEqual(expect.arrayContaining(['recurrenceSuccessorDate', 'statusBeforeCheck', 'sourceId']))
    expect(schemaKindDraftFieldKeys('person')).toEqual(expect.arrayContaining(['emails', 'mergedIds', 'external']))
    expect(schemaKindDraftFieldKeys('card')).toEqual(expect.arrayContaining(['fsrsStability', 'reviewLog']))
  })

  it('a stale panel copy of a machine field cannot undo a newer file value, when the file has a base (three-way merge)', () => {
    const base = routineRecord({ enabled: true, enabledAt: '2026-01-01T00:00:00.000Z' })
    const disk = { ...base, enabledAt: '2026-06-01T00:00:00.000Z' }
    const panel = { ...base, name: 'Renamed' }
    const merged = mergeObjectRevisions('routine', base, panel, disk)
    expect(merged.status).toBe('merged')
    expect(merged.status === 'merged' && merged.object).toMatchObject({ name: 'Renamed', enabledAt: '2026-06-01T00:00:00.000Z' })
  })
})

describe('refusals the skeleton must keep', () => {
  beforeEach(() => bindVaultDeletedLocally('vault_golden', (id) => id === 'task_golden' || id === 'routine_golden'))
  afterEach(() => bindVaultDeletedLocally('vault_golden', null))

  it('task: deleted here while the save resolved writes nothing, old and new', async () => {
    const testCase: TaskCase = { name: 'deleted', record: {} }
    const record = goldenTask(testCase)
    const before = taskContext(record, testCase)
    expect(await oldTaskDraftSave(before.ctx, record)).toBe(false)
    const after = taskContext(record, testCase)
    expect(await runKindSave(taskSaveSpec(after.ctx), record, taskSaveContext(after.ctx))).toBe(false)
    await flush()
    expect(before.capture.requests.length + after.capture.requests.length).toBe(0)
  })

  it('routine: the one deliberate difference. The old save recreates a just-deleted routine, the new one refuses', async () => {
    const record = routineRecord()
    const before = routineContext(record, { name: 'deleted' })
    expect(oldRoutineDraftSave(before.ctx, record)).toBe(true)
    await flush()
    expect(before.capture.requests).toHaveLength(1)
    const after = routineContext(record, { name: 'deleted' })
    expect(runKindSave(routineSpec(after.ctx), record, routineSaveContext(after.ctx))).toBe(false)
    await flush()
    expect(after.capture.requests).toHaveLength(0)
  })

  it('the guard is asked after prepareSave, so a delete during the wait still refuses', async () => {
    const deleted = new Set<string>()
    bindVaultDeletedLocally('vault_golden', (id) => deleted.has(id))
    const testCase: TaskCase = { name: 'race', record: { sequence: undefined }, loaded: false, drafts: { projectId: 'project_garden' } }
    const record = goldenTask(testCase)
    const { ctx, capture } = taskContext(record, { ...testCase, ctx: { nextTaskSequenceForContext: async () => { deleted.add(record.id); return 1 } } })
    expect(await runKindSave(taskSaveSpec(ctx), record, taskSaveContext(ctx))).toBe(false)
    await flush()
    expect(capture.requests).toHaveLength(0)
  })

  it('project: the Inbox rename refusal fits prepareSave, with the same message and no write', async () => {
    const errors: string[] = []
    const requests: unknown[] = []
    const inbox = projectRecordFixture({ id: 'project_inbox', name: inboxProjectName })
    expect(isInboxProjectId(inbox.id)).toBe(true)
    const spec: KindSaveSpec<'project'> = {
      kind: 'project',
      fields: [{ key: 'name', type: 'text', trim: true }],
      blankRecord: unusedBlank,
      isValid: () => true,
      prepareSave: (saved, { existing }) => {
        if (isInboxProjectId(existing?.id) && saved.name !== inboxProjectName) {
          errors.push(`${inboxProjectName} is a system project and cannot be renamed.`)
          return false
        }
        return saved
      },
      saveErrorEntry: (path) => appErrorDetailEntry(path, 'x'),
    }
    const ctx = (name: string): KindSaveContext<'project'> => ({
      workspaceReady: true, sessionVaultId: 'vault_golden', records: [inbox], showAppError: () => undefined,
      draftField: (_key, field, fallback) => (field === 'name' ? name : fallback),
      saveObjectMutation: async (request) => { requests.push(request); return okObjectMutationReport() },
    })
    expect(runKindSave(spec, inbox as ProjectRecord, ctx('Renamed'))).toBe(false)
    expect(errors).toEqual(['Inbox is a system project and cannot be renamed.'])
    expect(requests).toHaveLength(0)
    expect(runKindSave(spec, inbox as ProjectRecord, ctx(' Inbox '))).toBe(true)
    expect(requests).toHaveLength(1)
  })
})

describe('save tracking at close matches method names', () => {
  it('a thin xDraftSave wrapper stays tracked through the real shim; a generic name would not be', async () => {
    let release: (valid: boolean) => void = () => undefined
    const spec: KindSaveSpec<'team'> = {
      kind: 'team', fields: [], blankRecord: unusedBlank, saveErrorEntry: (path) => appErrorDetailEntry(path, 'x'),
      isValid: () => new Promise<boolean>((resolve) => { release = resolve }),
    }
    const requests: unknown[] = []
    const ctx: KindSaveContext<'team'> = {
      workspaceReady: true, sessionVaultId: 'vault_golden', records: [], showAppError: () => undefined,
      draftField: (_key, _field, fallback) => fallback,
      saveObjectMutation: async (request) => { requests.push(request); return okObjectMutationReport() },
    }
    const team = { id: 'team_a', name: 'A', members: [], leads: [], subteams: [], description: '', createdAt: '', updatedAt: '' } as never
    const actions = bindAppHooks({ team: {} } as unknown as HookRegistry<'app'>, {} as unknown as ShellHookContext, () => ({ save: (record: never) => runKindSave(spec, record, ctx) }))
    void (actions.team.save as (record: never) => unknown)(team)
    let settled = false
    const waiting = (async () => { await pendingSavesSettled(); settled = true })()
    await flush()
    expect(settled).toBe(false)
    release(true)
    await waiting
    expect(settled).toBe(true)
    expect(requests).toHaveLength(1)
    expect(TRACKED_WRITE_HOOKS.has('save')).toBe(true)
    expect(TRACKED_WRITE_HOOKS.has('runKindSave')).toBe(false)
  })
})

describe('the panel route', () => {
  it('default: loaded or blank record through the kind save; a refusal rejects so the close keeps the panel; nothing loaded saves nothing', async () => {
    const record = routineRecord()
    const save = vi.fn((_record: RoutineRecord): unknown => true)
    const spec = { kind: 'routine', fields: [], blankRecord: unusedBlank, isValid: () => true, saveErrorEntry: () => appErrorDetailEntry('', '') } as KindSaveSpec<'routine'>
    expect(saveKindPanel(spec, record.id, {}, { loadedRecord: () => record, save, draftField: unusedDraftField })).toBeUndefined()
    expect(save).toHaveBeenCalledWith(record)
    save.mockClear()
    expect(saveKindPanel({ ...spec, blankRecord: () => record }, record.id, {}, { loadedRecord: () => undefined, save, draftField: unusedDraftField })).toBeUndefined()
    expect(save).toHaveBeenCalledWith(record)
    await expect(saveKindPanel(spec, record.id, {}, { loadedRecord: () => record, save: () => false, draftField: unusedDraftField })).rejects.toThrow('The save was refused.')
    await expect(saveKindPanel(spec, record.id, {}, { loadedRecord: () => record, save: async () => false, draftField: unusedDraftField })).rejects.toThrow('The save was refused.')
    await expect(saveKindPanel(spec, record.id, {}, { loadedRecord: () => record, save: async () => true, draftField: unusedDraftField })).resolves.toBeUndefined()
  })

  it('task: a draft panel saves a blank task under its id', () => {
    const testCase: TaskCase = { name: 'blank', record: {} }
    const { ctx } = taskContext(goldenTask(testCase), testCase)
    const save = vi.fn((_record: TaskRecord): unknown => true)
    saveKindPanel(taskSaveSpec(ctx), 'task_new', {}, { loadedRecord: () => undefined, save, draftField: unusedDraftField })
    expect(save.mock.calls[0]?.[0]).toMatchObject({ id: 'task_new', name: '' })
  })

  it('saveRoute: a person re-keys the panel to its minted id', async () => {
    const spec: KindSaveSpec<'person'> = { kind: 'person', fields: [], isValid: () => true, saveErrorEntry: () => appErrorDetailEntry('', ''), blankRecord: () => { throw new Error('unused') }, saveRoute: () => 'person:person_minted' }
    expect(saveKindPanel(spec, '', {}, { loadedRecord: () => undefined, save: () => true, draftField: (_k: string, _f: string, fallback: unknown) => fallback })).toBe('person:person_minted')
  })
})

describe('person contact fields (listed, not fixed: the loss is in the read, before any save)', () => {
  const file = (head: string) => `format = "poutine.person.v1"\nid = "person_a"\nfirstName = "Ann"\n${head}createdAt = "2026-01-01T00:00:00.000Z"\nupdatedAt = "2026-01-01T00:00:00.000Z"\n`
  it('reading keeps a contact value the schema dislikes (A3c), so the old spread-and-save and the skeleton write the same loss', () => {
    const raw = file('emails = ["not an email","x@y.co"]\nprimaryEmail = "nope"\nmergedIds = ["bob"]\n')
    const read = parseWorkspaceObjectForKind(raw, 'person') as PersonRecord
    expect(read.emails).toEqual(['x@y.co', 'not an email'])
    expect(read.primaryEmail).toBe('nope')
    expect(read.mergedIds).toEqual(['bob'])
    const oldSave: PersonRecord = { ...read, firstName: 'Ann', updatedAt: now.toISOString() }
    const newSave = assembleSavedRecord<'person'>([], read, new Map(), now.toISOString())
    expect(serializeWorkspaceObjectForSave('person', newSave, { preserveUnknownFrom: raw }).text).toBe(serializeWorkspaceObjectForSave('person', oldSave, { preserveUnknownFrom: raw }).text)
    const text = serializeWorkspaceObjectForSave('person', newSave, { preserveUnknownFrom: raw }).text
    expect(text).toContain('not an email')
    expect(text).toContain('mergedIds')
  })
})

function typicalText(field: { type: string; key: string; enumValues?: readonly string[]; values?: readonly string[] }) {
  const options = field.enumValues ?? field.values
  if (options?.[0]) return options[0]
  return field.type === 'date' ? '2026-01-02' : field.type === 'text' || field.type === 'string' || field.type === 'markdown' ? 'typed' : '2026-01-02T03:04:05.000Z'
}

describe('plain kinds: the same skeleton replaces schemaKindOrchestrators.draftSave', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now) })
  afterEach(() => { vi.useRealTimers() })
  const plain = ['team', 'study', 'learnday', 'learnpack'] as const
  const draftSets: Array<[string, (kind: ObjectKind) => Record<string, unknown>]> = [
    ['no drafts', () => ({})],
    ['every field a typical value', (kind) => Object.fromEntries(objectSchemas[kind].fields.filter((f) => schemaKindDraftFieldKeys(kind).includes(f.key)).map((f) => [f.key, f.type === 'boolean' ? true : f.type === 'number' ? '7' : f.type === 'string[]' ? ['x'] : f.type === 'id[]' ? [] : typicalText(f)]))],
    ['every field emptied', (kind) => Object.fromEntries(objectSchemas[kind].fields.filter((f) => schemaKindDraftFieldKeys(kind).includes(f.key) && !f.required && f.type !== 'number' && f.key !== objectSchemas[kind].displayField).map((f) => [f.key, f.type === 'boolean' ? false : f.type === 'string[]' || f.type === 'id[]' ? [] : '']))],
  ]
  const cases = plain.flatMap((kind) => draftSets.map(([name, drafts]) => [`${kind}: ${name}`, kind, drafts(kind)] as const))
  it.each(cases)('%s', async (_name, kind, drafts) => {
    const record = createBlankObjectRecord(kind, { [objectSchemas[kind].displayField]: 'Named' } as never) as WorkspaceObject
    const run = () => {
      const capture: Capture = { result: undefined, requests: [], errors: [], other: [] }
      const ctx = {
        workspaceReady: true, sessionVaultId: 'vault_golden', records: [record] as never,
        draftField: ((_key: string, field: string, fallback: unknown) => (field in drafts ? drafts[field] : fallback)),
        saveObjectMutation: async (request: SaveObjectRequest) => { capture.requests.push(request); return okObjectMutationReport() },
        showAppError: (...args: unknown[]) => capture.errors.push(args),
      }
      return { ctx, capture }
    }
    const before = run()
    before.capture.result = oldSchemaDraftSave(kind as never, { ...before.ctx, openPanel: () => undefined } as never, record as never)
    const after = run()
    const spec = { kind, fields: kindSaveFields(kind), isValid: (item: never) => schemaKindEditorState(kind, item, after.ctx.records, after.ctx.draftField as never).valid, saveErrorEntry: (path: string) => appErrorDetailEntry(path, 'x') } as unknown as KindSaveSpec<'team'>
    after.capture.result = runKindSave(spec, record as never, after.ctx as never)
    await flush()
    expectSameWrite(kind, record, before.capture, after.capture)
  })
})
