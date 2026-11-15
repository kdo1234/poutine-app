import { defaultSaveOf } from '../../test/kindSaveHarness'
import { pendingSavesSettled } from '../pendingSaves'
import { recordWithDefaults } from '../../domain/newRecord'
import { testReadModelReader } from '../../test/readModelTestClient'
import { testVaultReadModelOf } from '../../test/readModelTestUtils'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { projectRecordFixture, personRecordFixture, failedReport } from '../../test/recordFixtures'
import { describe, expect, it, vi } from 'vitest'
import { createNote, createTask } from '../../domain/markdown'
import type { NoteRecord, PaperRecord, TaskRecord, WorkspaceObject } from '../../domain/types'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import { bindVaultDeletedLocally } from '../../services/localObjectMergeHints'
import { expectMergeRequestIncludesNoteReferenceUpdate, indexedReferrerLoader, noteReferencingMergedObject } from '../../test/orchestratorMergeFixtures'
import type { TaskOrchestratorContext } from './taskOrchestrators'
import { makeTaskOrchestrators } from './taskOrchestrators'
import type { SaveManyRequest, SaveObjectRequest } from '../objectMutationCoordinator'
import { shownAppError } from '../../test/shownAppError'
import { at } from '../../test/at';

/** The reader over a real read model holding `objects` (what an event resolves through). */
async function readerOf(objects: readonly WorkspaceObject[]) {
  return testReadModelReader(await testVaultReadModelOf(objects))
}

function draftReadsOf(taskEditorDraft: TaskOrchestratorContext['taskEditorDraft'], records: readonly TaskRecord[]): TaskOrchestratorContext['draftField'] {
  return ((id: string, field: string, fallback: unknown) => {
    const record = records.find((item) => item.id === id)
    const draft: Record<string, unknown> = record ? { ...taskEditorDraft(record) } : {}
    return field in draft ? draft[field] : fallback
  }) as TaskOrchestratorContext['draftField']
}

function context(overrides: Partial<TaskOrchestratorContext> = {}): TaskOrchestratorContext {
  const task = createTask('Original task', { id: 'task_one' })
  return {
    sessionVaultId: 'vault_test',
    workspaceReady: true,
    vaultPath: '/vault',
    taskRecords: [task],
    readModel: testReadModelReader(null),
    personRecords: [],
    loadObjectReferrers: async () => [],
    loadObject: async () => null,
    selectedObjectIds: {},
    taskById: new Map([[task.id, task]]),
    vaultSettings: {},
    chatContextProjectId: '',
    chatContextTaskId: '',
    chatContextTranscriptId: '',
    chatContextTask: null,
    patchDrafts: vi.fn(),
    patchDraft: vi.fn(),
    draftField: vi.fn((_key, _field, fallback) => fallback),
    clearDraft: vi.fn(),
    markObjectFieldTouched: vi.fn(),
    setSelectedObjectId: vi.fn(),
    clearSelectedObjectId: vi.fn(),
    openObjectPanel: vi.fn(),
    openTaskPanel: vi.fn(),
    saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
    saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
    runDeleteSet: vi.fn(async () => true),
    showAppError: vi.fn(),
    confirmMergeTask: vi.fn(async () => 'kept'),
    chatCreationContext: vi.fn(() => ({})),
    editorStatesFor: () => ({ editorStates: { task: vi.fn(() => ({ dirty: true, valid: true })) } }),
    taskEditorDraft: vi.fn((record: TaskRecord) => ({
      name: record.name,
      status: record.status,
      assignees: [...record.assignees],
      dueDate: record.dueDate ?? '',
      urgent: record.urgent,
      projectId: '',
      parentTaskId: '',
      transcriptId: '',
      completedAt: '',
      recurrence: '',
    })),
    nextTaskSequenceForContext: vi.fn(() => 0),
    openTaskDraft: vi.fn(),
    createWorkspaceTask: vi.fn(async () => undefined),
    noteFromChatMessageClip: vi.fn(),
    taskSuggestionDraftText: vi.fn(() => ''),
    transcriptDraftSave: vi.fn(() => true),
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    ...(overrides.taskEditorDraft ? { draftField: draftReadsOf(overrides.taskEditorDraft, overrides.taskRecords ?? [task]) } : {}),
    ...overrides,
  }
}

describe('task orchestrators', () => {
  it('display becomes the task name, and mode reaches the panel', () => {
    const openTaskDraft = vi.fn()
    makeTaskOrchestrators(context({ openTaskDraft })).taskCreateFromButton({ display: 'Buy milk', mode: 'same-group' })
    expect(openTaskDraft).toHaveBeenCalledWith(expect.objectContaining({ name: 'Buy milk' }), { mode: 'same-group' })
  })

  it('saves the project id the draft holds, loaded or not, and never matches a typed name (KIND-3)', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` }))
    const task = createTask('Original task', { id: 'task_one', projectId: 'project_p299' })
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const draft = (project: string) => ({ name: 'Edited', status: 'open' as const, assignees: [] as string[], dueDate: '', urgent: false, projectId: project, parentTaskId: '', transcriptId: '', completedAt: '', recurrence: '' })
    const readModel = await readerOf(crowd)

    await defaultSaveOf('task', context({ taskRecords: [task], readModel, saveObjectMutation, taskEditorDraft: vi.fn(() => draft('project_p299')) }))(task)
    await defaultSaveOf('task', context({ taskRecords: [task], readModel, saveObjectMutation, taskEditorDraft: vi.fn(() => draft('project_p7')) }))(task)

    const saved = (saveObjectMutation.mock.calls as unknown as Array<[{ object: { projectId?: string } }]>).map((call) => call[0].object.projectId)
    expect(saved).toEqual(['project_p299', 'project_p7'])

    // Typed text that was never picked is invalid (the editor state refuses it): nothing is saved.
    const refused = vi.fn(async () => okObjectMutationReport())
    const editorStatesFor: TaskOrchestratorContext['editorStatesFor'] = () => ({ editorStates: { task: () => ({ dirty: true, valid: false }) } })
    expect(await defaultSaveOf('task', context({ taskRecords: [task], readModel, saveObjectMutation: refused, editorStatesFor, taskEditorDraft: vi.fn(() => draft('Project 7')) }))(task)).toBe(false)
    expect(refused).not.toHaveBeenCalled()
  })

  it('creates a transcript suggestion\'s task in the project of the transcript\'s task, loaded or not (READ-1)', async () => {
    const unloaded = createTask('Planning', { id: 'task_unloaded', projectId: 'project_garden' })
    const createWorkspaceTask = vi.fn(async () => undefined)
    const tasks = makeTaskOrchestrators(context({
      taskById: new Map(),
      loadObject: async (kind, id) => kind === 'task' && id === unloaded.id ? unloaded : null,
      createWorkspaceTask,
    }))
    const transcript = { id: 'transcript_one', taskId: unloaded.id } as unknown as Parameters<typeof tasks.taskCreateFromSuggestion>[0]

    await tasks.taskCreateFromSuggestion(transcript, { title: 'Order seeds', assignees: [], dueDate: '', urgent: false } as unknown as Parameters<typeof tasks.taskCreateFromSuggestion>[1])

    expect(createWorkspaceTask).toHaveBeenCalledWith(expect.objectContaining({ name: 'Order seeds', projectId: 'project_garden', transcriptId: 'transcript_one' }), { focus: true })
  })

  it('keeps an untouched project and transcript when a task is renamed with no read model or a lagging one (STORE-4)', async () => {
    const task = createTask('Original task', { id: 'task_one', projectId: 'project_unindexed', transcriptId: 'transcript_unindexed' })
    const lagging = await readerOf([projectRecordFixture({ id: 'project_other', name: 'Other' })])
    for (const readModel of [testReadModelReader(null), lagging]) {
      const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
      const patchDrafts = vi.fn()
      const draft = { name: 'Renamed', status: 'open' as const, assignees: [] as string[], dueDate: '', urgent: false, projectId: 'project_unindexed', parentTaskId: '', transcriptId: 'transcript_unindexed', completedAt: '', recurrence: '' }
      const taskContext = context({ taskRecords: [task], readModel, saveObjectMutation, patchDrafts, taskEditorDraft: vi.fn(() => draft) })
      const orchestrators = { ...makeTaskOrchestrators(taskContext), taskDraftSave: defaultSaveOf('task', taskContext) }
      await orchestrators.taskDraftSave(task)
      await orchestrators.taskDraftClone(task)
      const saved = at((saveObjectMutation.mock.calls as unknown as Array<[{ object: TaskRecord }]>), 0)[0].object
      expect(saved).toMatchObject({ name: 'Renamed', projectId: 'project_unindexed', transcriptId: 'transcript_unindexed' })
      const cloneDraft = at((patchDrafts.mock.calls as unknown as Array<[string, { projectId: string; transcriptId: string }]>), 0)[1]
      expect(cloneDraft).toMatchObject({ projectId: 'project_unindexed', transcriptId: 'transcript_unindexed' })
    }
  })

  it('clones a team-owned task with its owning teams', async () => {
    const task = createTask('Team task', { id: 'task_team', assigneeTeams: ['team_platform'] })
    const patchDrafts = vi.fn()
    const draft = { name: 'Team task', status: 'open' as const, assignees: [] as string[], assigneeTeams: ['team_platform'], dueDate: '', urgent: false, projectId: '', parentTaskId: '', transcriptId: '', completedAt: '', recurrence: '' }
    await makeTaskOrchestrators(context({ taskRecords: [task], patchDrafts, taskEditorDraft: vi.fn(() => draft) })).taskDraftClone(task)
    const cloneDraft = at((patchDrafts.mock.calls as unknown as Array<[string, { assigneeTeams?: string[] }]>), 0)[1]
    expect(cloneDraft.assigneeTeams).toEqual(['team_platform'])
  })

  it('a clone of a recurring task doesn\'t recur (decision 12)', async () => {
    const task = createTask('Weekly', { id: 'task_weekly', recurrence: 'weekly' } as Partial<TaskRecord>)
    const patchDrafts = vi.fn()
    const draft = { name: 'Weekly', status: 'new' as const, assignees: [] as string[], dueDate: '2026-07-01', urgent: false, projectId: '', parentTaskId: '', transcriptId: '', completedAt: '', recurrence: 'weekly', tags: [] as string[] }
    await makeTaskOrchestrators(context({ taskRecords: [task], patchDrafts, taskEditorDraft: vi.fn(() => draft) })).taskDraftClone(task)
    const cloneDraft = at((patchDrafts.mock.calls as unknown as Array<[string, { name: string; dueDate: string; recurrence?: string }]>), 0)[1]
    expect(cloneDraft).toMatchObject({ name: 'Weekly (copy)', dueDate: '2026-07-01' })
    expect(cloneDraft.recurrence || '').toBe('')
  })

  it('clones a task with its tags', async () => {
    const task = createTask('Tagged', { id: 'task_tagged', tags: ['home'] })
    const patchDrafts = vi.fn()
    const draft = { name: 'Tagged', status: 'open' as const, assignees: [] as string[], dueDate: '', urgent: false, projectId: '', parentTaskId: '', transcriptId: '', completedAt: '', recurrence: '', tags: ['home'] }
    await makeTaskOrchestrators(context({ taskRecords: [task], patchDrafts, taskEditorDraft: vi.fn(() => draft) })).taskDraftClone(task)
    const cloneDraft = at((patchDrafts.mock.calls as unknown as Array<[string, { tags?: string[] }]>), 0)[1]
    expect(cloneDraft.tags).toEqual(['home'])
  })

  it('names a clone "(copy)" and its first save starts from the source file\'s unknown keys and comments (FR82)', async () => {
    const task = createTask('Team task', { id: 'task_team' })
    const patchDrafts = vi.fn()
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const draft = { name: 'Team task', status: 'open' as const, assignees: [] as string[], dueDate: '', urgent: false, projectId: '', parentTaskId: '', transcriptId: '', completedAt: '', recurrence: '' }
    const taskContext = context({ taskRecords: [task], patchDrafts, saveObjectMutation, taskEditorDraft: vi.fn((record: TaskRecord) => ({ ...draft, name: record.name })) })
    const tasks = { ...makeTaskOrchestrators(taskContext), taskDraftSave: defaultSaveOf('task', taskContext) }
    await tasks.taskDraftClone(task)
    const [cloneId, cloneDraft] = at((patchDrafts.mock.calls as unknown as Array<[string, { name: string }]>), 0)
    expect(cloneDraft.name).toBe('Team task (copy)')
    await tasks.taskDraftSave(createTask('Team task (copy)', { id: cloneId }))
    await tasks.taskDraftSave(createTask('Team task (copy)', { id: cloneId }))
    const requests = (saveObjectMutation.mock.calls as unknown as Array<[{ unknownFromPath?: string }]>).map(([request]) => request.unknownFromPath)
    // Only until the clone's file exists: a later save of it is an ordinary save.
    expect(requests).toEqual(['task/task_team.toml', undefined])
  })

  it('saves an edited task from an object panel without closing the panel', async () => {
    const task = createTask('Original task', { id: 'task_one' })
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const ctx = context({
      taskRecords: [task],
      taskById: new Map([[task.id, task]]),
      saveObjectMutation,
      taskEditorDraft: vi.fn(() => ({
        name: 'Edited from panel',
        status: 'open' as const,
        assignees: [] as string[],
        dueDate: '',
        urgent: true,
        projectId: '',
        parentTaskId: '',
        transcriptId: '',
        completedAt: '',
        recurrence: '',
      })),
    })

    const saved = await defaultSaveOf('task', ctx)(task)
    await Promise.resolve()

    expect(saved).toBe(true)
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      object: expect.objectContaining({
        id: 'task_one',
        name: 'Edited from panel',
        urgent: true,
      }),
      previous: task,
      source: 'orchestrator',
      errorPath: 'task/task_one.toml',
    }))
  })

  it('does not save a task this window deleted while the draft save was resolving (APP-4)', async () => {
    const task = createTask('Original task', { id: 'task_one' })
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    bindVaultDeletedLocally('vault_test', (id) => id === 'task_one')
    try {
      const saved = await defaultSaveOf('task', context({
        taskRecords: [task],
        taskById: new Map([[task.id, task]]),
        saveObjectMutation,
      }))(task)

      expect(saved).toBe(false)
      expect(saveObjectMutation).not.toHaveBeenCalled()
    } finally {
      bindVaultDeletedLocally('vault_test', null)
    }
  })

  it('populates the field whose Add task opened this task\'s panel, and no other (APP-2)', async () => {
    const task = createTask('Linked task', { id: 'task_linked' })
    const patchDraft = vi.fn()
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('task:task_linked', { objectKey: 'note:note_1', recordId: 'note_1', fieldKey: 'taskId', draftFieldName: 'task', refKind: 'task' })
    pendingSingleReferenceTargets.set('task:task_other', { objectKey: 'note:note_2', recordId: 'note_2', fieldKey: 'taskId', draftFieldName: 'task', refKind: 'task' })
    const ctx = context({ taskRecords: [task], taskById: new Map([[task.id, task]]), patchDraft, pendingSingleReferenceTargets })

    expect(await defaultSaveOf('task', ctx)(task)).toBe(true)
    await Promise.resolve()

    expect(patchDraft).toHaveBeenCalledTimes(1)
    expect(patchDraft).toHaveBeenCalledWith('note_1', 'task', 'task_linked')
    expect(pendingSingleReferenceTargets.get('task:task_other')).not.toBeNull()
  })

  it('restores the previous task when a draft save fails', async () => {
    const task = createTask('Original task', { id: 'task_one' })
    const showAppError = vi.fn()
    const saveObjectMutation = vi.fn(async () => failedReport('task save failed', {}, { kind: 'task', objectId: 'task_one' }))
    const ctx = context({
      taskRecords: [task],
      taskById: new Map([[task.id, task]]),
      saveObjectMutation,
      showAppError,
      taskEditorDraft: vi.fn(() => ({
        name: 'Edited from panel',
        status: 'new' as const,
        assignees: [] as string[],
        dueDate: '',
        urgent: false,
        projectId: '',
        parentTaskId: '',
        transcriptId: '',
        completedAt: '',
        recurrence: '',
      })),
    })

    expect(await defaultSaveOf('task', ctx)(task)).toBe(true)
    await Promise.resolve()
    await Promise.resolve()

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      object: expect.objectContaining({ id: task.id, name: 'Edited from panel' }),
      previous: task,
    }))
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'task/task_one.toml', message: 'task save failed' }), { supersedes: 'save' })
  })

  it('creates a task from a chat message through the coordinator', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const setSelectedObjectId = vi.fn()
    const openTaskPanel = vi.fn()
    const ctx = context({
      saveObjectMutation,
      setSelectedObjectId,
      openTaskPanel,
    })

    await makeTaskOrchestrators(ctx).taskCreateFromChatMessage({
      chatId: 'chat_one',
      messageId: 'msg_one',
      text: 'Follow up\nMore details',
    })

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      object: expect.objectContaining({
        name: 'Follow up',
        sourceChatId: 'chat_one',
        sourceChatMessageId: 'msg_one',
      }),
      source: 'orchestrator',
    }))
    const savedTask = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0].object as TaskRecord
    expect(setSelectedObjectId).toHaveBeenCalledWith('task', savedTask.id)
    expect(openTaskPanel).toHaveBeenCalledWith(savedTask.id)
  })

  it('reports coordinator failure when creating a task from a chat message fails', async () => {
    const saveObjectMutation = vi.fn(async () => failedReport('chat task save failed', {}, { kind: 'task', objectId: 'task_one' }))
    const showAppError = vi.fn()
    const setSelectedObjectId = vi.fn()
    const openTaskPanel = vi.fn()
    const ctx = context({
      saveObjectMutation,
      showAppError,
      setSelectedObjectId,
      openTaskPanel,
    })

    await makeTaskOrchestrators(ctx).taskCreateFromChatMessage({
      chatId: 'chat_one',
      messageId: 'msg_one',
      text: 'Follow up',
    })

    expect(showAppError).toHaveBeenCalledWith(shownAppError({ message: 'chat task save failed' }))
    expect(setSelectedObjectId).not.toHaveBeenCalled()
    expect(openTaskPanel).not.toHaveBeenCalled()
  })

  it('creates a task and note from a chat message in one coordinator batch', async () => {
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const setSelectedObjectId = vi.fn()
    const openTaskPanel = vi.fn()
    const ctx = context({
      saveManyObjectMutations,
      setSelectedObjectId,
      openTaskPanel,
      noteFromChatMessageClip: vi.fn((_clip, taskId) => ({ ...createNote('Note', 'Body'), id: 'note_chat', taskId })),
    })

    await makeTaskOrchestrators(ctx).taskWithNoteCreateFromChatMessage({
      chatId: 'chat_one',
      messageId: 'msg_one',
      text: 'Follow up',
    })

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    const taskMutation = at(request.mutations, 0)
    const noteMutation = request.mutations[1]
    expect(request.source).toBe('orchestrator')
    expect(taskMutation).toEqual(expect.objectContaining({
      type: 'save',
      kind: 'task',
      object: expect.objectContaining({ name: 'Follow up', sourceChatId: 'chat_one' }),
    }))
    expect(noteMutation).toEqual(expect.objectContaining({
      type: 'save',
      kind: 'note',
      object: expect.objectContaining({ id: 'note_chat' }),
      errorPath: 'note/note_chat.md',
    }))
    const savedTask = taskMutation.type === 'save' ? taskMutation.object as TaskRecord : undefined
    expect(savedTask).toBeDefined()
    expect(setSelectedObjectId).toHaveBeenCalledWith('task', savedTask!.id)
    expect(openTaskPanel).toHaveBeenCalledWith(savedTask!.id)
  })

  it('reports coordinator failure when creating a task and note from chat fails', async () => {
    const saveManyObjectMutations = vi.fn(async () => failedReport('chat task note save failed', {}, { kind: 'task', objectId: 'task_one' }))
    const showAppError = vi.fn()
    const openTaskPanel = vi.fn()
    const ctx = context({
      saveManyObjectMutations,
      showAppError,
      openTaskPanel,
      noteFromChatMessageClip: vi.fn((_clip, taskId) => ({ ...createNote('Note', 'Body'), id: 'note_chat', taskId })),
    })

    await makeTaskOrchestrators(ctx).taskWithNoteCreateFromChatMessage({
      chatId: 'chat_one',
      messageId: 'msg_one',
      text: 'Follow up',
    })

    expect(showAppError).toHaveBeenCalledWith(shownAppError({ message: 'chat task note save failed' }))
    expect(openTaskPanel).not.toHaveBeenCalled()
  })

  it('a merge holds quit from the answer on: the batch, then the delete of the merged-away task', async () => {
    const taskA = createTask('Alpha', { id: 'task_a' })
    const taskB = createTask('Beta', { id: 'task_b' })
    let answer: (id: string) => void = () => undefined
    let finishDelete: (ok: boolean) => void = () => undefined
    const confirmMergeTask = vi.fn(() => new Promise<string | null>((resolve) => { answer = resolve as (id: string) => void }))
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const runDeleteSet = vi.fn(() => new Promise<boolean>((resolve) => { finishDelete = resolve }))
    const ctx = context({
      taskRecords: [taskA, taskB],
      loadObjectReferrers: await indexedReferrerLoader([taskA, taskB]),
      taskById: new Map([[taskA.id, taskA], [taskB.id, taskB]]),
      confirmMergeTask,
      saveManyObjectMutations,
      runDeleteSet,
    })
    const merge = makeTaskOrchestrators(ctx).taskMergeTasks([taskA.id, taskB.id])
    await vi.waitFor(() => expect(confirmMergeTask).toHaveBeenCalled())
    await pendingSavesSettled()   // the dialog is open: nothing is decided, quit does not wait
    answer(taskA.id)
    await vi.waitFor(() => expect(runDeleteSet).toHaveBeenCalled())   // the batch saved; the delete is held
    let settled = false
    void pendingSavesSettled().then(() => { settled = true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    finishDelete(true)
    await merge
    await pendingSavesSettled()
  })

  it('submits task merge updates in one coordinator batch, then deletes the merged-away task as one delete operation', async () => {
    const taskA = createTask('Alpha', { id: 'task_a' })
    const taskB = createTask('Beta', { id: 'task_b' })
    const referencingNote: NoteRecord = noteReferencingMergedObject(taskB.id, 'Beta', { taskId: taskB.id })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const clearDraft = vi.fn()
    const runDeleteSet = vi.fn(async () => true)
    const openTaskPanel = vi.fn()
    const ctx = context({
      taskRecords: [taskA, taskB],
      loadObjectReferrers: await indexedReferrerLoader([taskA, taskB, referencingNote]),
      taskById: new Map([[taskA.id, taskA], [taskB.id, taskB]]),
      saveManyObjectMutations,
      runDeleteSet,
      clearDraft,
      openTaskPanel,
    })

    await makeTaskOrchestrators(ctx).taskMergeTasks([taskA.id, taskB.id])

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expectMergeRequestIncludesNoteReferenceUpdate(request, referencingNote, { taskId: taskA.id })
    expect(request.mutations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'save',
        kind: 'task',
        previous: taskA,
        object: expect.objectContaining({ id: taskA.id, name: expect.stringContaining('Alpha') }),
        errorPath: 'task/task_a.toml',
      }),
      expect.objectContaining({
        type: 'save',
        kind: 'note',
        object: expect.objectContaining({ taskId: taskA.id }),
      }),
    ]))
    expect(runDeleteSet).toHaveBeenCalledWith('Merged tasks', [expect.objectContaining({ kind: 'task', id: taskB.id })])
    expect(openTaskPanel).toHaveBeenCalledWith(taskA.id)
  })

  it('rewrites references held by objects that are not loaded, and merges a task that is not loaded (index-backed)', async () => {
    const taskA = createTask('Alpha', { id: 'task_a' })
    const unloadedTask = createTask('Beta', { id: 'task_b' })
    const unloadedChild = createTask('Child', { id: 'task_child', parentTaskId: unloadedTask.id })
    const unloadedPage = paperLinkedToTask(unloadedTask.id)
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const runDeleteSet = vi.fn(async () => true)
    const ctx = context({
      taskRecords: [taskA],
      taskById: new Map([[taskA.id, taskA]]),
      loadObject: async (_kind, id) => id === unloadedTask.id ? unloadedTask : null,
      loadObjectReferrers: await indexedReferrerLoader([taskA, unloadedTask, unloadedChild, unloadedPage]),
      confirmMergeTask: vi.fn(async () => 'kept'),
      saveManyObjectMutations,
      runDeleteSet,
    })

    await makeTaskOrchestrators(ctx).taskMergeTasks([taskA.id, unloadedTask.id])

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expect(request.mutations).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'save', kind: 'task', previous: unloadedChild, object: expect.objectContaining({ parentTaskId: taskA.id }) }),
      expect.objectContaining({ type: 'save', kind: 'paper', previous: unloadedPage, object: expect.objectContaining({ rows: [expect.objectContaining({ objectId: taskA.id })] }) }),
    ]))
    expect(runDeleteSet).toHaveBeenCalledWith('Merged tasks', [expect.objectContaining({ kind: 'task', id: unloadedTask.id })])
  })

  it('refuses to merge tasks when the index cannot list their referrers', async () => {
    const taskA = createTask('Alpha', { id: 'task_a' })
    const taskB = createTask('Beta', { id: 'task_b' })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const showAppError = vi.fn()
    const ctx = context({
      taskRecords: [taskA, taskB],
      loadObjectReferrers: async () => null,
      saveManyObjectMutations,
      showAppError,
    })

    await makeTaskOrchestrators(ctx).taskMergeTasks([taskA.id, taskB.id])

    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ message: expect.stringContaining('vault index') }))
  })

  it('does not clean up merged-away task UI when the merged-away delete fails', async () => {
    const taskA = createTask('Alpha', { id: 'task_a' })
    const taskB = createTask('Beta', { id: 'task_b' })
    const referencingNote: NoteRecord = noteReferencingMergedObject(taskB.id, 'Beta', { taskId: taskB.id })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const runDeleteSet = vi.fn(async () => false)
    const clearDraft = vi.fn()
    const openTaskPanel = vi.fn()
    const showAppError = vi.fn()
    const ctx = context({
      taskRecords: [taskA, taskB],
      loadObjectReferrers: await indexedReferrerLoader([taskA, taskB, referencingNote]),
      taskById: new Map([[taskA.id, taskA], [taskB.id, taskB]]),
      saveManyObjectMutations,
      runDeleteSet,
      clearDraft,
      openTaskPanel,
      showAppError,
    })

    await makeTaskOrchestrators(ctx).taskMergeTasks([taskA.id, taskB.id])

    expect(runDeleteSet).toHaveBeenCalledWith('Merged tasks', [expect.objectContaining({ kind: 'task', id: taskB.id })])
    expect(clearDraft).not.toHaveBeenCalledWith(taskB.id)
    expect(openTaskPanel).not.toHaveBeenCalled()
  })

  it('creates a checklist task through the reader: date, person, project and tick, and saves it once', async () => {
    const today = new Date(2026, 9, 27)
    const ava = personRecordFixture({ id: 'person_ava', firstName: 'Ava', lastName: 'Ng' })
    const beaOne = personRecordFixture({ id: 'person_bea_1', firstName: 'Bea', lastName: 'One' })
    const beaTwo = personRecordFixture({ id: 'person_bea_2', firstName: 'Bea', lastName: 'Two' })
    const readModel = await readerOf([ava, beaOne, beaTwo])
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const openTaskPanel = vi.fn()
    const created = await makeTaskOrchestrators(context({
      readModel,
      personRecords: [ava, beaOne, beaTwo],
      saveObjectMutation,
      openTaskPanel,
    })).taskCreateFromChecklist({
      text: 'Call **Bob** tomorrow urgent @Ava @Bea @Noone #groceries',
      label: 'Call Bob tomorrow urgent @Ava @Bea @Noone #groceries',
      checked: true,
      projectId: 'project_note',
      today,
    })

    expect(created.linkText).toBe('Call **Bob** @Bea @Noone')
    expect(created.task).toMatchObject({
      name: 'Call Bob @Bea @Noone',
      tags: ['groceries'],
      dueDate: '2026-10-28',
      urgent: true,
      status: 'done',
      completedAt: '2026-10-27',
      projectId: 'project_note',
      assignees: ['person_ava'],
    })
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      object: created.task,
      previous: undefined,
      source: 'orchestrator',
      createOnly: true,
    }))
    expect(openTaskPanel).not.toHaveBeenCalled()
  })

  it('refuses a checklist task when the save does not land or the workspace is not ready', async () => {
    const saveObjectMutation = vi.fn(async () => failedReport('disk full', {}, { kind: 'task', objectId: 'task_x', operation: 'save' }))
    const tasks = makeTaskOrchestrators(context({ saveObjectMutation }))
    await expect(tasks.taskCreateFromChecklist({ text: 'Buy milk', label: 'Buy milk', checked: false })).rejects.toThrow('disk full')
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    await expect(makeTaskOrchestrators(context({ workspaceReady: false })).taskCreateFromChecklist({
      text: 'Buy milk',
      label: 'Buy milk',
      checked: false,
    })).rejects.toThrow('not ready')
  })
})

function paperLinkedToTask(taskId: string): PaperRecord {
  return recordWithDefaults('paper', {
    id: 'paper_task_link',
    name: 'Planning',
    participants: [],
    rows: [{ rowId: 'row_1', type: 'task', objectId: taskId, height: 88, title: 'Linked task' }],
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    pinned: false,
  })
}


