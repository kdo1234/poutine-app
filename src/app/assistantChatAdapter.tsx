import type { ChatModelAdapter, ThreadMessage } from '@assistant-ui/react'
import { chatMessage } from '../domain/chatMessages'
import { codingAgentSessionDropNote, isCodingAgentId } from '../domain/codingAgentHarness'
import { chatCodingAgentRun, codingAgentRunsFrom, type CodingAgentRuns } from '../domain/codingAgentModels'
import { parseSlashArgsResult, parseSlashCommand, slashCommandDefinitions, slashMentionNames, taskSlashTitle } from '../domain/commands'
import { resolveTaskDueDateKeyword } from '../domain/slashDates'
import { formatLocalDate } from '../domain/dateDisplay'
import { errorMessageOr, isAbortError } from '../domain/errors'
import { createNote, createTask } from '../domain/markdown'
import { sourceDisplayTitle } from '../domain/sources'
import {
  noteDisplayTitle,
  newNoteTitle,
  splitPeopleDraft,
  transcriptDisplayName,
} from '../domain/references'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { assistantMessageMetadata, modelResponseLog, modelResponsePreview, type AssistantCommandMetadata, type ModelSwitchDivider } from '../domain/modelResponseLog'
import type { ChatMessage, SourceRecord, ModelConfig, NoteRecord, ObjectKind, PaperRecord, PersonRecord, ProjectRecord, TaskRecord, TranscriptRecord, TranscriptTaskSuggestion } from '../domain/types'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'
import { aiResponse, modelSelectKey, ollamaOptionPresets, streamModel, type AiRequestOptions, type AiResponse } from '../services/ai'
import { modelFromResolve } from '../services/resolveModel'
import { estimateTokens, ModelNotFoundError } from '../services/aiCore'
import { macHarnessGenerationHint } from '../domain/deviceEditorModel'
import { assertChatMessageSaved, ChatMessageNotSavedError } from '../services/chatMessageSaveGate'
import { sourceChipOf } from '../services/chatAttachmentRef'
import { remoteModelSetupError } from '../services/remoteModelReadiness'
import { publishPromptShortenedNotice } from './appNoticeStore'
import { anthropicWorkspaceTools } from '../services/anthropicWorkspaceTools'
import { ollamaChatToolInstructions } from '../domain/codingAgentToolCatalog'
import type { ActiveModelInvocation, ModelInvocationSource } from '../services/modelInvocationTracking'
import { currentDateTool } from '../eval/taskEvalPrompts'
import { capContextText, ollamaBudgetedSystemPrompt, ollamaSystemBudgetCharacters, omitSlashCommandTitles, workspaceContextMessage, type WorkspaceContextSection } from '../domain/ollamaContextBudget'
import { escapeUntrusted } from '../domain/untrustedBlock'
import {
  extractExecutableSlashCommandFromModelText,
  personDisplayName,
  personNameFromParts,
  splitPersonName,
  textFromThreadMessage,
  threadMessagesToChatMessages,
} from './appHelpers'
import { personDraftFields } from './personPanelModel'
import { createRandomPersonId } from '../domain/personIds'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { VaultSettings } from '../services/vaultSettings'
import { objectKindUiLabel } from '../domain/objectKindConfig'
import { platformRuntimePolicy } from './platformPolicy'
import { queuedPromptContextMetadataKey, type VaultChatContext } from '../services/chatVault'
import type { CreateOptions, CreateResult } from './kindHooks/kindCreators'
import { programmaticOpen } from './openModeForClick'
import type { TaskEditorDraft, WorkspaceSection } from './types'
import type { ChatContextScope } from '../components/useChatContext'
import { resolveReferences } from './objectReferenceResolution'
import type { ReadModelReader } from '../services/readModel/client/types'
import type { ChatContextRecordLookup, ChatContextRecordResolver } from './chatContextRecords'
import { unusedObjectId, type ObjectIdTaken } from './objectIdReadModel'
import { pageTextReader, resolveChatAttachments, sessionRecognizedText } from './chatAttachmentResolver'
import { readChatSourceFile, readChatSourcePages, readChatSourceText } from './orchestrators/chatSourceStore'
import { modelImageInput } from '../services/modelImageInput'
import { platformApi } from '../platform/platformApi'
import { logRuntimeError } from '../services/logger'
import type { ActionRegistry } from './actions/actionRegistry'
import { shellCallbacks } from './actions/shellActions'

export type AssistantCommandResult = { ok: boolean; content: string; modelSwitch?: ModelSwitchDivider; modelResponse?: ReturnType<typeof modelResponseLog>; taskExtraction?: { suggestions: TranscriptTaskSuggestion[]; parseStatus: string } }

type ChatModelMatch =
  | { kind: 'one'; model: ModelConfig }
  | { kind: 'many'; models: ModelConfig[] }
  | { kind: 'none' }

/** Exact select key, then one id or label. Several rows stay unresolved. */
function matchingChatModel(models: readonly ModelConfig[], modelArg: string, labelFor: (model: ModelConfig) => string): ChatModelMatch {
  const needle = modelArg.trim().toLowerCase()
  if (!needle) return { kind: 'none' }
  const labelOf = (model: ModelConfig) => String(labelFor(model) ?? '').trim().toLowerCase()
  const resolve = (matches: ModelConfig[]): ChatModelMatch => {
    const [only] = matches
    if (matches.length === 1 && only) return { kind: 'one', model: only }
    if (matches.length > 1) return { kind: 'many', models: matches }
    return { kind: 'none' }
  }
  const byKey = resolve(models.filter((model) => modelSelectKey(model).toLowerCase() === needle))
  if (byKey.kind !== 'none') return byKey
  const byIdOrLabel = resolve(models.filter((model) => model.model.trim().toLowerCase() === needle || labelOf(model) === needle))
  if (byIdOrLabel.kind !== 'none') return byIdOrLabel
  return resolve(models.filter((model) => `${modelSelectKey(model)} ${labelOf(model)}`.includes(needle)))
}

export type UseAssistantChatDeps = {
  workspaceReady: boolean
  /** The window's mounted vault — panels opened from chat commands are scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  vaultSettings: VaultSettings
  chatModel: ModelConfig
  chatExtractionMode: string
  chatContextForChat?: (chatId: string) => ChatContextScope
  availableModels: ModelConfig[]
  queryTools: WorkspaceQueryTools
  noteById: Map<string, NoteRecord>
  /** The primary vault's reader: a command resolves whole-vault reference labels through it
   *  when it runs (read model), never from loaded or capped lists. */
  readModel: ReadModelReader
  /** A context object by id: loaded, else a single-object read-model lookup (render time: the chat chrome). */
  chatContextRecord: ChatContextRecordLookup
  /** The same, resolved when a message is sent (awaited through the reader): what the prompt names. */
  chatContextRecordAt?: ChatContextRecordResolver
  /** New object ids are checked against the whole vault. */
  objectIdTaken: ObjectIdTaken
  chatContextPersonId: string
  chatContextProjectId: string
  chatContextChatId: string
  chatContextDate: string
  chatContextNoteExcerpt: string
  chatContextPerson: PersonRecord | undefined
  chatContextProject: ProjectRecord | undefined
  chatContextTask: TaskRecord | undefined
  chatContextNote: NoteRecord | undefined
  chatContextTranscript: TranscriptRecord | undefined
  chatContextPage: PaperRecord | undefined
  chatContextSource: SourceRecord | undefined
  chatContextChatRow: WorkspaceIndexSearchRow | undefined
  setChatContextPersonId: (value: string) => void
  setChatContextProjectId: (value: string) => void
  setChatContextTaskId: (value: string) => void
  setChatContextNoteId: (value: string) => void
  setChatContextNoteExcerpt: (value: string) => void
  setChatContextTranscriptId: (value: string) => void
  setChatContextPageId: (value: string) => void
  setChatContextSourceId: (value: string) => void
  setChatContextChatId: (value: string) => void
  setChatContextDate: (value: string) => void
  setChatExtractionMode: (value: 'chat' | 'extract_tasks') => void
  setChatModelKey: (value: string) => void
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  /** Command-time reference ids, resolved through the read-model client. */
  resolveSlashReference: (kind: ObjectKind | 'chat', value: string) => Promise<string>
  resolveSlashReferenceList: (kind: ObjectKind, value: string) => Promise<string[]>
  draftField: <T>(objectKey: string, field: string, fallback: T) => T
  patchDraft: (objectKey: string, field: string, value: unknown) => void
  patchDrafts: (objectKey: string, fields: Record<string, unknown>) => void
  projectCreateFromButton: (options?: CreateOptions<'project'>) => CreateResult
  /** The action registry: the adapter opens panels and task drafts, saves a task with its Created notice, and opens a list section by running ids (APP-1). */
  actions: ActionRegistry
  updateWorkspaceSearch: (section: WorkspaceSection, value: string) => void
  updateTaskDraft: (task: TaskRecord, patch: Partial<TaskEditorDraft>) => void
  objectReferenceLabel: (id: string) => string
  /** The model's name without its live status, for text that stays in the transcript. */
  modelSettledLabel: (model: ModelConfig) => string
  modelAvailabilityError: (model: ModelConfig) => string
  personReferenceLabel: (value: string) => string
  assistantCommandMetadata: (command: string, result: AssistantCommandResult) => AssistantCommandMetadata
  beginModelInvocation: (
    source: ModelInvocationSource,
    config: ModelConfig,
    messages: ChatMessage[],
    requestOptions?: AiRequestOptions,
    relatedTaskId?: string,
  ) => ActiveModelInvocation
  finishModelInvocation: (invocation: ActiveModelInvocation, aiResponse: AiResponse) => ReturnType<ActiveModelInvocation['finish']>
  failModelInvocation: (invocation: ActiveModelInvocation, error: unknown) => ReturnType<ActiveModelInvocation['fail']>
  showChatResponseNotification: (threadId: string | undefined, messages: readonly ThreadMessage[], body?: string) => void
  showServerConnectionError: (error: unknown) => void
  runChatTaskExtractionRequest: (text: string, abortSignal?: AbortSignal, contextOverride?: ChatContextScope) => Promise<{ content: string; modelResponse?: ReturnType<typeof modelResponseLog>; suggestions: TranscriptTaskSuggestion[]; parseStatus: string }>
  runNaturalTaskCreationRequest: (text: string, abortSignal?: AbortSignal, contextOverride?: ChatContextScope) => Promise<{ content: string; modelResponse?: ReturnType<typeof modelResponseLog> } | null>
}

/**
 * Builds the chat model adapter (slash commands, task extraction, workspace tool context,
 * streaming). Loaded on the first chat message, not at startup (U5 bundle budget); see
 * `useAssistantChat`. Pure factory: no React hooks, closes over one render's deps.
 */
export function createAssistantChatAdapter(deps: UseAssistantChatDeps) {
  const {
    workspaceReady,
    sessionVaultId,
    vaultPath,
    vaultSettings,
    chatModel,
    chatExtractionMode,
    chatContextForChat,
    availableModels,
    queryTools,
    noteById,
    readModel,
    chatContextRecord,
    chatContextRecordAt,
    objectIdTaken,
    chatContextPersonId,
    chatContextProjectId,
    chatContextChatId,
    chatContextDate,
    chatContextNoteExcerpt,
    chatContextPerson,
    chatContextProject,
    chatContextTask,
    chatContextNote,
    chatContextTranscript,
    chatContextPage,
    chatContextSource,
    chatContextChatRow,
    setChatContextPersonId,
    setChatContextProjectId,
    setChatContextTaskId,
    setChatContextNoteId,
    setChatContextNoteExcerpt,
    setChatContextTranscriptId,
    setChatContextPageId,
    setChatContextSourceId,
    setChatContextChatId,
    setChatContextDate,
    setChatExtractionMode,
    setChatModelKey,
    setSelectedObjectId,
    resolveSlashReference: resolveSlashReferenceId,
    resolveSlashReferenceList: resolveSlashReferenceIds,
    draftField,
    patchDraft,
    patchDrafts,
    projectCreateFromButton,
    actions,
    updateWorkspaceSearch,
    updateTaskDraft,
    objectReferenceLabel,
    modelSettledLabel,
    modelAvailabilityError,
    assistantCommandMetadata,
    beginModelInvocation,
    finishModelInvocation,
    failModelInvocation,
    showChatResponseNotification,
    showServerConnectionError,
    runChatTaskExtractionRequest,
    runNaturalTaskCreationRequest,
  } = deps
  const { openTaskDraft, createWorkspaceTask, openObjectPanel, openWorkspaceSection } = shellCallbacks(actions)

  /** A slash reference's id, '' when nothing matches (or the read model cannot answer). */
  const resolveSlashReference = (kind: ObjectKind | 'chat', value: string) => resolveSlashReferenceId(kind, value).catch((error: unknown) => { logRuntimeError('index.slash_reference_failed', error); return '' })
  const resolveSlashReferenceList = (kind: ObjectKind, value: string) => resolveSlashReferenceIds(kind, value).catch((error: unknown) => { logRuntimeError('index.slash_reference_list_failed', error); return [] })
  /** A reference's whole-vault label (read model), the id itself when none is known. */
  const referenceLabelFor = (kind: ObjectKind, id: string) => resolveReferences(readModel, (references) => references.forKind(kind).labelFor(id)).catch((error: unknown) => { logRuntimeError('index.reference_label_failed', error); return id })
  // People's labels at command time (the one resolver: a same-name person's label carries its email).
  const personLabelsFor = async (ids: readonly string[]) => Promise.all(ids.map((id) => referenceLabelFor('person', id)))

  function chatScopeForThread(threadId: string | undefined): ChatContextScope {
    return chatContextForChat?.(threadId ?? '') ?? {
      chatContextPersonId,
      setChatContextPersonId,
      chatContextProjectId,
      setChatContextProjectId,
      chatContextTaskId: chatContextTask?.id ?? '',
      setChatContextTaskId,
      chatContextNoteId: chatContextNote?.id ?? '',
      setChatContextNoteId,
      chatContextNoteExcerpt,
      setChatContextNoteExcerpt,
      chatContextTranscriptId: chatContextTranscript?.id ?? '',
      setChatContextTranscriptId,
      chatContextPageId: chatContextPage?.id ?? '',
      setChatContextPageId,
      chatContextSourceId: chatContextSource?.id ?? '',
      setChatContextSourceId,
      chatContextChatId,
      setChatContextChatId,
      chatContextDate,
      setChatContextDate,
      chatModelKey: modelSelectKey(chatModel),
      setChatModelKey,
      chatExtractionMode: chatExtractionMode === 'extract_tasks' ? 'extract_tasks' : 'chat',
      setChatExtractionMode,
      chatModel,
      // No per-chat context here, so no per-chat agent choice either: the agents run their defaults.
      chatAgentRuns: {},
      setChatAgentRun: () => undefined,
      chatSavedModel: null,
      chatModelIsOverride: false,
      chatContextPerson,
      chatContextProject,
      chatContextTask,
      chatContextNote,
      chatContextTranscript,
      chatContextPage,
      chatContextSource,
      chatContextChatRows: [],
      chatContextChatRow,
      chatContextState: {},
    }
  }

  function chatScopeWithQueuedContext(base: ChatContextScope, context: VaultChatContext | undefined): ChatContextScope {
    if (!context) return base
    // A queued prompt keeps the model it was queued with. One that is no longer offered stays
    // as it was, so the send is blocked with its setup step instead of running on another model.
    const queuedModel = context.model
    const model = queuedModel
      ? availableModels.find((item) => (
        item.provider === queuedModel.provider
        && item.model === queuedModel.model
        && (item.baseUrl ?? '') === (queuedModel.baseUrl ?? '')
      )) ?? { provider: queuedModel.provider, model: queuedModel.model, ...(queuedModel.baseUrl ? { baseUrl: queuedModel.baseUrl } : {}) }
      : base.chatModel
    return {
      ...base,
      chatContextPersonId: context.personId ?? '',
      chatContextProjectId: context.projectId ?? '',
      chatContextTaskId: context.taskId ?? '',
      chatContextNoteId: context.noteId ?? '',
      chatContextNoteExcerpt: context.noteExcerpt ?? '',
      chatContextTranscriptId: context.transcriptId ?? '',
      chatContextPageId: context.paperId ?? '',
      chatContextSourceId: context.sourceId ?? '',
      chatContextChatId: context.chatId ?? '',
      chatContextDate: context.date ?? '',
      chatExtractionMode: context.mode === 'extract_tasks' ? 'extract_tasks' : context.mode === 'chat' ? 'chat' : base.chatExtractionMode,
      chatModelKey: modelSelectKey(model),
      chatModel: model,
      chatModelIsOverride: modelSelectKey(model) === modelSelectKey(base.chatModel) ? base.chatModelIsOverride : true,
      chatContextPerson: chatContextRecord('person', context.personId ?? ''),
      chatContextProject: chatContextRecord('project', context.projectId ?? ''),
      chatContextTask: chatContextRecord('task', context.taskId ?? ''),
      chatContextNote: chatContextRecord('note', context.noteId ?? ''),
      chatContextTranscript: chatContextRecord('transcript', context.transcriptId ?? ''),
      chatContextPage: chatContextRecord('paper', context.paperId ?? ''),
      chatContextSource: chatContextRecord('source', context.sourceId ?? ''),
      chatContextChatRow: context.chatId === base.chatContextChatId ? base.chatContextChatRow : undefined,
      chatContextObjectKind: context.objectKind && context.objectId ? context.objectKind : '',
      chatContextObjectId: context.objectKind && context.objectId ? context.objectId : '',
      // A queued prompt runs the agent choice it was queued with, as it runs its queued model.
      chatAgentRuns: codingAgentRunsFrom(context.agentRuns),
      chatContextState: context,
    }
  }

  /**
   * The scope's context records as the vault holds them when the message is sent: each slot
   * read through the reader (or taken loaded), not the render view's answer so far.
   */
  async function scopeWithSendTimeRecords(scope: ChatContextScope): Promise<ChatContextScope> {
    if (!chatContextRecordAt) return scope
    const [person, project, task, note, transcript, page, source] = await Promise.all([
      chatContextRecordAt('person', scope.chatContextPerson?.id || scope.chatContextPersonId || ''),
      chatContextRecordAt('project', scope.chatContextProject?.id || scope.chatContextProjectId || ''),
      chatContextRecordAt('task', scope.chatContextTask?.id || scope.chatContextTaskId || ''),
      chatContextRecordAt('note', scope.chatContextNote?.id || scope.chatContextNoteId || ''),
      chatContextRecordAt('transcript', scope.chatContextTranscript?.id || scope.chatContextTranscriptId || ''),
      chatContextRecordAt('paper', scope.chatContextPage?.id || scope.chatContextPageId || ''),
      chatContextRecordAt('source', scope.chatContextSource?.id || scope.chatContextSourceId || ''),
    ])
    return { ...scope, chatContextPerson: person, chatContextProject: project, chatContextTask: task, chatContextNote: note, chatContextTranscript: transcript, chatContextPage: page, chatContextSource: source }
  }

  function queuedContextFromMessage(message: ThreadMessage | undefined): VaultChatContext | undefined {
    const custom = message?.metadata?.custom
    if (!custom || typeof custom !== 'object') return undefined
    const value = custom[queuedPromptContextMetadataKey]
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  }

  function executedCommandContent(result: AssistantCommandResult, command: string) {
    return `${result.content}\n\n${result.ok ? 'Executed' : 'Skipped'}: \`${command}\``
  }

  async function runAssistantCommand(text: string, scope: ChatContextScope): Promise<AssistantCommandResult> {
    const {
      chatContextPersonId,
      chatContextProjectId,
      chatContextPerson,
      chatContextProject,
      chatContextTask,
      chatContextNote,
      chatContextTranscript,
      chatContextPage,
      chatContextSource,
      chatContextChatRow,
      setChatContextPersonId,
      setChatContextProjectId,
      setChatContextTaskId,
      setChatContextNoteId,
      setChatContextNoteExcerpt,
      setChatContextTranscriptId,
      setChatContextPageId,
      setChatContextSourceId,
      setChatContextChatId,
      setChatContextDate,
      setChatExtractionMode,
      setChatModelKey,
    } = scope
    if (!workspaceReady) return { ok: false, content: 'Choose a vault before using chat commands.' }
    const command = parseSlashCommand(text)
    if (command.name === 'task') {
      const parsedArgs = parseSlashArgsResult(command.args, command.name)
      if (parsedArgs.error) return { ok: false, content: parsedArgs.error }
      const args = parsedArgs.args
      const title = taskSlashTitle(args.title || '')
      const project = args.project
      const dueDate = resolveTaskDueDateKeyword(args.dueDate)
      const assignees = args.assignees ? splitPeopleDraft(args.assignees) : slashMentionNames(command.args)
      const projectId = project ? await resolveSlashReference('project', project) : ''
      const parentTaskId = args.parentTaskId ? await resolveSlashReference('task', args.parentTaskId) : ''
      const resolvedAssigneeIds = await Promise.all(assignees.map((name) => resolveSlashReference('person', name)))
      const assigneeIds = resolvedAssigneeIds.filter(Boolean)
      const contextAssignees = assigneeIds.length > 0 ? assigneeIds : chatContextPersonId ? [chatContextPersonId] : []
      const task = createTask(title, {
        projectId: projectId || chatContextProjectId || undefined,
        dueDate,
        assignees: contextAssignees,
        parentTaskId: parentTaskId || undefined,
        status: args.status === 'done' ? 'done' : args.status === 'open' ? 'open' : 'new',
        urgent: args.urgent === 'true' || /\burgent\b/i.test(command.args),
      })
      // Text the command named that resolves to no single object stays in the field, unresolved,
      // for the user to pick (KIND-3): it is never stored as a name.
      const unknownPeople = assignees.filter((_name, index) => !resolvedAssigneeIds[index])
      const unknownPerson = unknownPeople[0]
      // Everything the command named resolved: the task is saved now and confirmed by the shared notice (Created · Open · Undo).
      // Text that did not resolve needs the editor's pickers, so that task stays a draft.
      if (task.name.trim() && !(project && !projectId) && !unknownPerson) {
        await createWorkspaceTask(task, programmaticOpen)
        return { ok: true, content: `Created task "${task.name}".` }
      }
      openTaskDraft(task, programmaticOpen)
      if (project && !projectId) {
        updateTaskDraft(task, { projectId: project })
      } else if (unknownPerson) {
        patchDraft(task.id, 'assigneeInput', unknownPeople.join(', '))
      }
      const content = project && !projectId
        ? `Created task draft "${task.name}". Choose an existing project or add "${project}" from the project picker.`
        : unknownPerson
          ? `Created task draft "${task.name}". Choose an existing person or add "${unknownPerson}" from the assignee picker.`
          : `Created task draft "${task.name}". It will autosave from the editor.`
      return { ok: true, content }
    } else if (command.name === 'note') {
      const parsedArgs = parseSlashArgsResult(command.args, command.name)
      if (parsedArgs.error) return { ok: false, content: parsedArgs.error }
      const args = parsedArgs.args
      const body = args.body ?? args.title ?? command.args.trim()
      const note = createNote(noteDisplayTitle(body), body)
      const taskId = args.task ? await resolveSlashReference('task', args.task) : ''
      const peopleArgs = splitPeopleDraft(args.people ?? '')
      const peopleIds = peopleArgs.length > 0 ? (await Promise.all(peopleArgs.map((person) => resolveSlashReference('person', person)))).filter(Boolean) : chatContextPersonId ? [chatContextPersonId] : []
      const projectArg = args.project
      const projectId = projectArg ? await resolveSlashReference('project', projectArg) : chatContextProjectId
      // Reference drafts hold ids (KIND-3); what named no single object stays as unresolved text.
      const noteFields: Record<string, unknown> = { body }
      if (taskId || args.task) noteFields.taskId = taskId || args.task
      if (peopleIds.length > 0) noteFields.people = peopleIds
      if (projectId || projectArg) noteFields.projectId = projectId || projectArg
      patchDrafts(note.id, noteFields)
      setSelectedObjectId('note', note.id)
      openObjectPanel({ id: `note:${note.id}`, vaultId: sessionVaultId, type: 'note', noteId: note.id }, undefined, 'push', programmaticOpen)
      const content = `Created note draft "${noteDisplayTitle(note.body, newNoteTitle)}". It will autosave from the editor.`
      return { ok: true, content }
    } else if (command.name === 'project') {
      const parsedArgs = parseSlashArgsResult(command.args, command.name)
      if (parsedArgs.error) return { ok: false, content: parsedArgs.error }
      const args = parsedArgs.args
      const name = args.name ?? args.title ?? command.args.trim()
      const parentProjectId = args.parentProjectId ? await resolveSlashReference('project', args.parentProjectId) : ''
      const ownerId = args.owner ? await resolveSlashReference('person', args.owner) : chatContextPersonId
      const memberIds = args.members ? await resolveSlashReferenceList('person', args.members) : null
      const projectId = await projectCreateFromButton({ display: name })
      if (!projectId) return { ok: false, content: 'Workspace is not ready.' }
      const projectKey = projectId
      // Reference drafts hold ids (KIND-3); what named no single object stays as unresolved text.
      patchDrafts(projectKey, {
        name,
        description: draftField(projectKey, 'description', ''),
        ...(parentProjectId || args.parentProjectId ? { parent: parentProjectId || args.parentProjectId } : {}),
        ...(ownerId || args.owner ? { ownerId: ownerId || args.owner } : {}),
        ...(memberIds ? { members: memberIds } : {}),
      })
      setSelectedObjectId('project', projectId)
      openObjectPanel({ id: `project:${projectId}`, vaultId: sessionVaultId, type: 'project', projectId }, undefined, 'push', programmaticOpen)
      const content = name ? `Opened project "${name}" from the project schema.` : 'Opened a new project from the project schema.'
      return { ok: true, content }
    } else if (command.name === 'person') {
      const parsedArgs = parseSlashArgsResult(command.args, command.name)
      if (parsedArgs.error) return { ok: false, content: parsedArgs.error }
      const args = parsedArgs.args
      const named = args.firstName || args.lastName ? { firstName: args.firstName ?? '', lastName: args.lastName ?? '' } : splitPersonName(args.title || command.args.trim())
      const { firstName, lastName } = named
      const name = personNameFromParts(firstName, lastName) || args.title || command.args.trim()
      // A provisional opaque id (never derived from the name); the panel shows
      // the person's drafts are keyed by that id.
      // A random id unused in the whole vault, checked through the reader as it is created.
      const personId = await unusedObjectId(readModel, 'person', () => createRandomPersonId((id) => objectIdTaken('person', id)))
      patchDrafts(personId, personDraftFields({ firstName, lastName }))
      setSelectedObjectId('person', personId)
      openObjectPanel({ id: `person:${personId}`, vaultId: sessionVaultId, type: 'person', personId }, undefined, 'push', programmaticOpen)
      const content = name ? `Opened person "${name}" from the person schema.` : 'Opened a new person from the person schema.'
      return { ok: true, content }
    } else if (command.name === 'context') {
      const parsedArgs = parseSlashArgsResult(command.args, command.name)
      if (parsedArgs.error) return { ok: false, content: parsedArgs.error }
      const args = parsedArgs.args
      if (args.clear === 'true' || args.title?.toLowerCase() === 'clear') {
        setChatContextPersonId('')
        setChatContextProjectId('')
        setChatContextTaskId('')
        setChatContextNoteId('')
        setChatContextNoteExcerpt('')
        setChatContextTranscriptId('')
        setChatContextPageId('')
        setChatContextSourceId('')
        setChatContextChatId('')
        setChatContextDate('')
        return { ok: true, content: 'Cleared chat context.' }
      }

      const personArg = args.person
      const projectArg = args.project
      const taskArg = args.task
      const noteArg = args.note
      const transcriptArg = args.transcript
      const pageArg = args.paper
      const sourceArg = args.source
      const chatArg = args.chat
      const titleArg = args.title?.trim()
      const shouldClearPerson = personArg && ['none', 'clear', 'off', '-'].includes(personArg.toLowerCase())
      const shouldClearProject = projectArg && ['none', 'clear', 'off', '-'].includes(projectArg.toLowerCase())
      const shouldClearTask = taskArg && ['none', 'clear', 'off', '-'].includes(taskArg.toLowerCase())
      const shouldClearNote = noteArg && ['none', 'clear', 'off', '-'].includes(noteArg.toLowerCase())
      const shouldClearTranscript = transcriptArg && ['none', 'clear', 'off', '-'].includes(transcriptArg.toLowerCase())
      const shouldClearPage = pageArg && ['none', 'clear', 'off', '-'].includes(pageArg.toLowerCase())
      const shouldClearSource = sourceArg && ['none', 'clear', 'off', '-'].includes(sourceArg.toLowerCase())
      const shouldClearChat = chatArg && ['none', 'clear', 'off', '-'].includes(chatArg.toLowerCase())
      const nextPersonId = shouldClearPerson ? '' : personArg ? await resolveSlashReference('person', personArg) : titleArg ? await resolveSlashReference('person', titleArg) : ''
      const nextProjectId = shouldClearProject ? '' : projectArg ? await resolveSlashReference('project', projectArg) : titleArg && !nextPersonId ? await resolveSlashReference('project', titleArg) : ''
      const nextTaskId = shouldClearTask ? '' : taskArg ? await resolveSlashReference('task', taskArg) : ''
      const nextNoteId = shouldClearNote ? '' : noteArg ? await resolveSlashReference('note', noteArg) : ''
      const nextTranscriptId = shouldClearTranscript ? '' : transcriptArg ? await resolveSlashReference('transcript', transcriptArg) : ''
      const nextPageId = shouldClearPage ? '' : pageArg ? await resolveSlashReference('paper', pageArg) : ''
      const nextSourceId = shouldClearSource ? '' : sourceArg ? await resolveSlashReference('source', sourceArg) : ''
      const nextChatId = shouldClearChat ? '' : chatArg ? await resolveSlashReference('chat', chatArg) : ''
      const missing: string[] = []

      if (personArg && !shouldClearPerson && !nextPersonId) missing.push(`person "${personArg}"`)
      if (projectArg && !shouldClearProject && !nextProjectId) missing.push(`project "${projectArg}"`)
      if (taskArg && !shouldClearTask && !nextTaskId) missing.push(`task "${taskArg}"`)
      if (noteArg && !shouldClearNote && !nextNoteId) missing.push(`note "${noteArg}"`)
      if (transcriptArg && !shouldClearTranscript && !nextTranscriptId) missing.push(`transcript "${transcriptArg}"`)
      if (pageArg && !shouldClearPage && !nextPageId) missing.push(`page "${pageArg}"`)
      if (sourceArg && !shouldClearSource && !nextSourceId) missing.push(`source "${sourceArg}"`)
      if (chatArg && !shouldClearChat && !nextChatId) missing.push(`chat "${chatArg}"`)
      if (!personArg && !projectArg && !taskArg && !noteArg && !transcriptArg && !pageArg && !sourceArg && !chatArg && titleArg && !nextPersonId && !nextProjectId) missing.push(`context "${titleArg}"`)
      if (missing.length > 0) return { ok: false, content: `Unable to find ${missing.join(' or ')}.` }

      if (personArg || shouldClearPerson || nextPersonId) setChatContextPersonId(nextPersonId)
      if (projectArg || shouldClearProject || nextProjectId) setChatContextProjectId(nextProjectId)
      if (taskArg || shouldClearTask || nextTaskId) setChatContextTaskId(nextTaskId)
      if (noteArg || shouldClearNote || nextNoteId) {
        setChatContextNoteId(nextNoteId)
        setChatContextNoteExcerpt('')
      }
      if (transcriptArg || shouldClearTranscript || nextTranscriptId) setChatContextTranscriptId(nextTranscriptId)
      if (pageArg || shouldClearPage || nextPageId) setChatContextPageId(nextPageId)
      if (sourceArg || shouldClearSource || nextSourceId) setChatContextSourceId(nextSourceId)
      if (chatArg || shouldClearChat || nextChatId) setChatContextChatId(nextChatId)

      const personLabel = nextPersonId ? (await personLabelsFor([nextPersonId]))[0] : shouldClearPerson ? 'none' : chatContextPerson ? personDisplayName(chatContextPerson) : 'none'
      const projectLabel = nextProjectId ? await referenceLabelFor('project', nextProjectId) : shouldClearProject ? 'none' : chatContextProject?.name ?? 'none'
      const taskLabel = nextTaskId ? await referenceLabelFor('task', nextTaskId) : shouldClearTask ? 'none' : chatContextTask?.name ?? 'none'
      const nextNote = nextNoteId ? noteById.get(nextNoteId) : undefined
      const noteLabel = nextNote ? noteDisplayTitle(nextNote.body, newNoteTitle) : shouldClearNote ? 'none' : chatContextNote ? noteDisplayTitle(chatContextNote.body, newNoteTitle) : 'none'
      const transcriptLabel = nextTranscriptId ? await referenceLabelFor('transcript', nextTranscriptId) : shouldClearTranscript ? 'none' : chatContextTranscript ? transcriptDisplayName(chatContextTranscript) : 'none'
      const pageLabel = nextPageId ? await referenceLabelFor('paper', nextPageId) : shouldClearPage ? 'none' : chatContextPage?.name ?? 'none'
      const sourceLabel = nextSourceId ? await referenceLabelFor('source', nextSourceId) : shouldClearSource ? 'none' : chatContextSource ? sourceDisplayTitle(chatContextSource) : 'none'
      const chatLabel = nextChatId ? objectReferenceLabel(nextChatId) : shouldClearChat ? 'none' : chatContextChatRow?.title ?? 'none'
      const changed = Boolean(personArg || projectArg || taskArg || noteArg || transcriptArg || pageArg || sourceArg || chatArg || nextPersonId || nextProjectId || nextTaskId || nextNoteId || nextTranscriptId || nextPageId || nextSourceId || nextChatId || shouldClearPerson || shouldClearProject || shouldClearTask || shouldClearNote || shouldClearTranscript || shouldClearPage || shouldClearSource || shouldClearChat)
      return {
        ok: changed,
        content: changed ? `Chat context: person ${personLabel}; project ${projectLabel}; task ${taskLabel}; note ${noteLabel}; transcript ${transcriptLabel}; paper ${pageLabel}; source ${sourceLabel}; chat ${chatLabel}.` : 'Use /context person:<person> project:<project> task:<task> note:<note> transcript:<transcript> paper:<paper> source:<source> chat:<chat> to set chat context.',
      }
    } else if (command.name === 'search') {
      openWorkspaceSection('tasks')
      updateWorkspaceSearch('tasks', command.args)
      const content = command.args ? `Searching the vault for "${command.args}".` : 'Cleared the search query.'
      return { ok: true, content }
    } else if (command.name === 'model') {
      const match = matchingChatModel(availableModels, command.args, modelSettledLabel)
      if (match.kind === 'one') {
        setChatModelKey(modelSelectKey(match.model))
        const label = modelSettledLabel(match.model)
        const { provider, model, baseUrl } = match.model
        const sessionDropped = isCodingAgentId(provider)
        return {
          ok: true,
          content: `This chat now uses ${label}.`,
          modelSwitch: {
            provider,
            model,
            ...(baseUrl ? { baseUrl } : {}),
            label,
            ...(sessionDropped ? { sessionDropped: true, sessionNote: codingAgentSessionDropNote(label) } : {}),
          },
        }
      }
      if (match.kind === 'many') {
        return { ok: false, content: `Which host? ${match.models.map(modelSettledLabel).join('; ')}` }
      }
      return { ok: false, content: `Available models: ${availableModels.map(modelSettledLabel).join('; ')}` }
    } else if (command.name === 'extract') {
      const args = command.args.trim()
      if (['off', 'chat', 'normal'].includes(args.toLowerCase())) {
        setChatExtractionMode('chat')
        return { ok: true, content: 'Chat mode: Chat.' }
      }
      if (!args) {
        setChatExtractionMode('extract_tasks')
        return { ok: true, content: 'Chat mode: Extract tasks. The next submitted text will run through the official task extractor.' }
      }
      const result = await runChatTaskExtractionRequest(args, undefined, scope)
      return {
        ok: !result.content.startsWith('Task extraction failed:'),
        content: result.content,
        modelResponse: result.modelResponse,
        taskExtraction: { suggestions: result.suggestions, parseStatus: result.parseStatus },
      }
    } else if (command.name === 'unknown') {
      const matchingCommands = slashCommandDefinitions.filter((definition) => definition.name.startsWith(command.rawName))
      const content = matchingCommands.length > 0
        ? `Choose a slash command from the autocomplete menu: ${matchingCommands.map((definition) => definition.signature).join(', ')}`
        : `No slash command matches "/${command.rawName}".`
      return { ok: false, content }
    }

    // Only a slash command reaches here (the caller sends plain chat text to the model itself).
    return { ok: false, content: 'Type a message or a slash command.' }
  }

  const assistantAdapter: ChatModelAdapter = {
    async *run(options) {
      const { messages, abortSignal } = options
      const latestUserMessage = [...messages].reverse().find((message) => message.role === 'user')
      if (latestUserMessage) {
        try {
          await assertChatMessageSaved(latestUserMessage.id)
        } catch (error) {
          yield { status: { type: 'incomplete', reason: 'error', error: error instanceof ChatMessageNotSavedError ? error.message : 'Your message could not be saved, so it was not sent.' } }
          return
        }
      }
      const scope = await scopeWithSendTimeRecords(chatScopeWithQueuedContext(chatScopeForThread(options.unstable_threadId), queuedContextFromMessage(latestUserMessage)))
      const activeChatModel = modelFromResolve({ kind: 'chat', selected: scope.chatModel, pinned: null })
      const text = latestUserMessage ? textFromThreadMessage(latestUserMessage).trim() : ''
      const hasSourceChip = latestUserMessage?.attachments?.some((attachment) => sourceChipOf(attachment)) ?? false
      if (!text && !hasSourceChip) {
        yield {
          content: [{ type: 'text', text: 'Type a message or slash command.' }],
          status: { type: 'complete', reason: 'stop' },
        }
        return
      }

      const command = parseSlashCommand(text)
      if (command.name !== 'chat') {
        const result = await runAssistantCommand(text, scope)
        showChatResponseNotification(options.unstable_threadId, messages)
        const metadata = assistantMessageMetadata(result.modelResponse, undefined, assistantCommandMetadata(text, result), result.taskExtraction)
        yield {
          content: [{ type: 'text', text: result.content }],
          ...(metadata ? { metadata } : {}),
          status: { type: 'complete', reason: 'stop' },
        }
        return
      }

      // Readiness comes before any extraction or task-draft side effect (B8): a blocked send
      // changes nothing and says how to set the model up. A Mac harness with no device model
      // skips generation and shows the page editors' no-model hint (28i). It does not run
      // on a different model than the one the chat shows.
      const unavailable = macHarnessGenerationHint(activeChatModel, platformRuntimePolicy().shouldUseMobileMlxRuntime)
        || modelAvailabilityError(activeChatModel)
        || await remoteModelSetupError(activeChatModel)
      if (unavailable) {
        yield {
          status: { type: 'incomplete', reason: 'error', error: unavailable },
        }
        return
      }

      if (scope.chatExtractionMode === 'extract_tasks') {
        const result = await runChatTaskExtractionRequest(text, abortSignal, scope)
        showChatResponseNotification(options.unstable_threadId, messages, 'Task extraction complete.')
        const metadata = assistantMessageMetadata(result.modelResponse, undefined, undefined, { suggestions: result.suggestions, parseStatus: result.parseStatus })
        yield {
          content: [{ type: 'text', text: result.content }],
          ...(metadata ? { metadata } : {}),
          status: { type: 'complete', reason: 'stop' },
        }
        return
      }

      // A coding agent creates tasks itself, with Poutine's create tool and its approval prompt. The
      // shortcut would run the task extractor on the chat's model, which a coding agent cannot be, so a
      // "create a task" message in its chat failed ("works in chat only") instead of reaching the agent.
      const naturalTaskResult = isCodingAgentId(scope.chatModel.provider) ? null : await runNaturalTaskCreationRequest(text, abortSignal, scope)
      if (naturalTaskResult) {
        showChatResponseNotification(options.unstable_threadId, messages)
        yield {
          content: [{ type: 'text', text: naturalTaskResult.content }],
          ...(assistantMessageMetadata(naturalTaskResult.modelResponse) ? { metadata: assistantMessageMetadata(naturalTaskResult.modelResponse) } : {}),
          status: { type: 'complete', reason: 'stop' },
        }
        return
      }

      let latestResponse: AiResponse | undefined
      let failureModelResponse: ReturnType<typeof modelResponseLog> | undefined
      try {
        const modelMessages = await modelMessagesForThread(messages, text, scope)
        const requestOptions = chatRequestOptions(activeChatModel, scope.chatAgentRuns, options.unstable_threadId ?? '')
        const invocation = beginModelInvocation('chat', activeChatModel, modelMessages, requestOptions)
        try {
          for await (const aiResponse of streamModel(activeChatModel, modelMessages, undefined, abortSignal, requestOptions)) {
            latestResponse = aiResponse
            yield {
              content: [{ type: 'text', text: aiResponse.content }],
              ...(assistantMessageMetadata(modelResponsePreview(activeChatModel, aiResponse, requestOptions), aiResponse.reasoningSummary) ? { metadata: assistantMessageMetadata(modelResponsePreview(activeChatModel, aiResponse, requestOptions), aiResponse.reasoningSummary) } : {}),
              status: { type: 'running' },
            }
          }
        } catch (error) {
          const record = failModelInvocation(invocation, error)
          failureModelResponse = modelResponseLog(record)
          throw error
        }
        const finalResponse = latestResponse ?? aiResponse('', estimateTokens(text), 0, 0)
        if (finalResponse.contextWindow?.promptTruncated) publishPromptShortenedNotice(options.unstable_threadId)
        const record = finishModelInvocation(invocation, finalResponse)
        const emittedCommand = extractExecutableSlashCommandFromModelText(finalResponse.content)
        if (emittedCommand) {
          const commandResult = await runAssistantCommand(emittedCommand, scope)
          const modelContent = finalResponse.content.trim()
          showChatResponseNotification(options.unstable_threadId, messages)
          const commandMetadata = assistantCommandMetadata(emittedCommand, commandResult)
          yield {
            content: [{
              type: 'text',
              text: !commandResult.ok && modelContent
                ? `${modelContent}\n\nCommand failed: ${commandResult.content}\n\nSkipped: \`${emittedCommand}\``
                : executedCommandContent(commandResult, emittedCommand),
            }],
            metadata: assistantMessageMetadata(modelResponseLog(record), finalResponse.reasoningSummary, commandMetadata),
            status: { type: 'complete', reason: 'stop' },
          }
          return
        }
        showChatResponseNotification(options.unstable_threadId, messages)
        yield {
          content: [{ type: 'text', text: finalResponse.content }],
          metadata: assistantMessageMetadata(modelResponseLog(record), finalResponse.reasoningSummary),
          status: { type: 'complete', reason: 'stop' },
        }
      } catch (error) {
        if (isAbortError(error)) {
          yield {
            content: [{ type: 'text', text: '' }],
            status: { type: 'incomplete', reason: 'cancelled' },
          }
          return
        }
        const content = errorMessageOr(error, 'The model call failed.')
        showServerConnectionError(error)
        const responseMetadata = latestResponse || failureModelResponse
          ? assistantMessageMetadata(failureModelResponse, latestResponse?.reasoningSummary)
          : undefined
        // A typed model error keeps its fix with the reply (R14): the row shows it as a button.
        const errorAction = error instanceof ModelNotFoundError ? error.action : null
        const metadata = errorAction ? { ...responseMetadata, custom: { ...responseMetadata?.custom, error_action: errorAction } } : responseMetadata
        yield {
          ...(latestResponse ? { content: [{ type: 'text', text: latestResponse.content }] } : {}),
          ...(metadata ? { metadata } : {}),
          status: { type: 'incomplete', reason: 'error', error: content },
        }
      }
    },
  }

  /** `chatId`: the asking chat, so a write's approval is drawn in that chat's panel. */
  function chatRequestOptions(model: ModelConfig, agentRuns: CodingAgentRuns, chatId: string): AiRequestOptions {
    const agent = isCodingAgentId(model.provider) ? model.provider : null
    return {
      ollamaOptions: ollamaOptionPresets.chat,
      // Native tools for providers that have a tool channel. Ollama still
      // carries the XML dump; the provider strips it until a turn calls no tool.
      ...(modelUsesCatalogTools(model) ? { anthropicTools: anthropicWorkspaceTools(queryTools, chatId || undefined) } : {}),
      // The coding agent runs in this chat's vault, never the app's last active one.
      // It runs with this chat's model and thinking level for that agent (the agent pill).
      ...(agent ? { codingAgentVaultRoot: vaultPath, codingAgentRun: chatCodingAgentRun(agentRuns, agent), ...(chatId ? { codingAgentChatId: chatId } : {}) } : {}),
    }
  }


  async function modelMessagesForThread(threadMessages: readonly ThreadMessage[], query: string, scope: ChatContextScope) {
    const chatModel = scope.chatModel
    const api = platformApi()
    const recognizeText = pageTextReader(api?.recognizePage?.bind(api))
    const messages = await resolveChatAttachments(threadMessagesToChatMessages(threadMessages), {
      read: (attachment) => readChatSourceFile(vaultPath, attachment),
      readText: (sourceId) => readChatSourceText(vaultPath, sourceId),
      readPages: (sourceId) => readChatSourcePages(vaultPath, sourceId),
      imageInput: () => modelImageInput(chatModel),
      // A model that cannot see images gets the picture's text, read on the device with
      // Apple Vision (the Mac speech helper, iOS PoutineImage; D11).
      ...(recognizeText ? { recognizeText, recognized: sessionRecognizedText } : {}),
    })
    const head = [
      vaultSettings.systemPrompt.trim(),
      chatContextPrompt(scope),
      modelHasNoToolChannel(chatModel) ? 'On-device MLX has no tool channel. Do not invent tool results.' : '',
      chatModel.provider === 'ollama' ? workspaceToolCatalog() : '',
    ]
    // Ollama keeps the tool dump in the system message (the chat UI reads it there) inside one
    // character budget (AI3). Values go through the untrusted encoder so they cannot close the block (X3).
    // Other providers put selected note text in a user message, not the system message.
    const thread = messages.filter((message) => message.role !== 'system')
    if (chatModel.provider === 'ollama') {
      const budgeted = ollamaBudgetedSystemPrompt(head, await localWorkspaceToolContext(query, scope), ollamaSystemBudgetCharacters(ollamaOptionPresets.chat.num_ctx))
      const systemText = [budgeted.system, budgeted.context].filter(Boolean).join('\n\n')
      return systemText ? [chatMessage('system_prompt', 'system', systemText), ...thread] : thread
    }
    const systemText = head.filter(Boolean).join('\n\n')
    const contextText = workspaceContextMessage(focusedVaultTextSections(scope))
    const systemMessage = systemText ? [chatMessage('system_prompt', 'system', systemText)] : []
    const contextMessage = contextText ? [chatMessage('workspace_context', 'user', contextText)] : []
    return [...systemMessage, ...contextMessage, ...thread]
  }

  function focusedVaultTextSections(scope: ChatContextScope): WorkspaceContextSection[] {
    const excerpt = scope.chatContextNoteExcerpt?.trim() ?? ''
    if (!excerpt) return []
    return [{ name: 'note_selection', value: capContextText(excerpt) }]
  }

  function workspaceToolCatalog() {
    return ollamaChatToolInstructions({ includeBrowserHistory: queryTools.browserHistoryConsentGranted === true })
  }

  function chatContextPrompt(scope: ChatContextScope) {
    const {
      chatContextPerson,
      chatContextProject,
      chatContextTask,
      chatContextNote,
      chatContextTranscript,
      chatContextPage,
      chatContextSource,
      chatContextChatId,
      chatContextChatRow,
      chatContextDate,
      chatContextObjectKind,
      chatContextObjectId,
    } = scope
    if (!chatContextPerson && !chatContextProject && !chatContextTask && !chatContextNote && !chatContextTranscript && !chatContextPage && !chatContextSource && !chatContextChatId && !chatContextDate && !(chatContextObjectKind && chatContextObjectId)) return ''
    const lines = ['Current chat context:']
    if (chatContextPerson) lines.push(`- Person: ${escapeUntrusted(personDisplayName(chatContextPerson))} (${chatContextPerson.id})`)
    if (chatContextProject) lines.push(`- Project: ${escapeUntrusted(chatContextProject.name)} (${chatContextProject.id})`)
    if (chatContextTask) lines.push(`- Task: ${escapeUntrusted(chatContextTask.name)} (${chatContextTask.id})`)
    if (chatContextNote) lines.push(`- Note: ${escapeUntrusted(noteDisplayTitle(chatContextNote.body, newNoteTitle))} (${chatContextNote.id})`)
    if (chatContextTranscript) lines.push(`- Transcript: ${escapeUntrusted(transcriptDisplayName(chatContextTranscript))} (${chatContextTranscript.id})`)
    if (chatContextPage) lines.push(`- Page: ${escapeUntrusted(chatContextPage.name || chatContextPage.date || chatContextPage.id)} (${chatContextPage.id})`)
    if (chatContextSource) lines.push(`- Source: ${escapeUntrusted(sourceDisplayTitle(chatContextSource))} (${chatContextSource.id})`)
    if (chatContextChatId) lines.push(`- Chat: ${escapeUntrusted(chatContextChatRow?.title || chatContextChatId)} (${chatContextChatId})`)
    if (chatContextDate) lines.push(`- Day: ${formatLocalDate(chatContextDate, 'weekdayDate')} (${chatContextDate})`)
    if (chatContextObjectKind && chatContextObjectId) lines.push(`- ${objectKindUiLabel(chatContextObjectKind)}: ${chatContextObjectId}`)
    lines.push('Use this context when interpreting the user message. New local task, note, and project commands should preserve the relevant context unless the user says otherwise.')
    return lines.join('\n')
  }

  async function localWorkspaceToolContext(query: string, scope: ChatContextScope): Promise<WorkspaceContextSection[]> {
    const {
      chatContextPerson,
      chatContextProject,
      chatContextTask,
      chatContextNote,
      chatContextNoteExcerpt,
      chatContextTranscript,
      chatContextPage,
      chatContextSource,
      chatContextChatId,
      chatContextChatRow,
      chatContextDate,
      chatContextObjectKind,
      chatContextObjectId,
    } = scope
    if (!workspaceReady || vaultPath === noVaultSelectedLabel) return []
    // The read-model tools answer asynchronously; ask them all at once.
    const [chatContextDay, tasks, notes, people, projects, transcripts, chats] = await Promise.all([
      queryTools.queryDayTool(chatContextDate),
      queryTools.queryTaskTool(query),
      queryTools.queryNoteTool(query),
      queryTools.queryPersonTool(query),
      queryTools.queryProjectTool(query),
      queryTools.queryTranscriptTool(query),
      queryTools.queryChatTool(query),
    ])
    /** @notObjectKind the chat_context tool section's protocol fields, one per context object */
    const chatContextSection = {
      person: chatContextPerson ? { id: chatContextPerson.id, name: personDisplayName(chatContextPerson) } : null,
      project: chatContextProject ? { id: chatContextProject.id, name: chatContextProject.name } : null,
      task: chatContextTask ? { id: chatContextTask.id, title: chatContextTask.name, status: chatContextTask.status, dueDate: chatContextTask.dueDate || null } : null,
      note: chatContextNote ? { id: chatContextNote.id, title: noteDisplayTitle(chatContextNote.body, newNoteTitle), body: capContextText(chatContextNote.body), selectedText: chatContextNoteExcerpt ? capContextText(chatContextNoteExcerpt) : null } : null,
      transcript: chatContextTranscript ? { id: chatContextTranscript.id, name: transcriptDisplayName(chatContextTranscript), date: chatContextTranscript.date, transcript: capContextText(chatContextTranscript.transcript) } : null,
      page: chatContextPage ? { id: chatContextPage.id, name: chatContextPage.name, date: chatContextPage.date } : null,
      source: chatContextSource ? { id: chatContextSource.id, name: sourceDisplayTitle(chatContextSource), mediaType: chatContextSource.mediaType, uri: chatContextSource.uri, readableText: chatContextSource.readableText ? capContextText(chatContextSource.readableText) : null } : null,
      chat: chatContextChatId ? { id: chatContextChatId, title: chatContextChatRow?.title || chatContextChatId } : null,
      day: chatContextDay,
      object: chatContextObjectKind && chatContextObjectId ? { kind: chatContextObjectKind, id: chatContextObjectId } : null,
    }
    const sections: WorkspaceContextSection[] = [
      { name: 'current_date', value: currentDateTool() },
      { name: 'chat_context', value: chatContextSection },
      ...(chatContextDate ? [{ name: 'query_day', value: chatContextDay }] : []),
      { name: 'query_tasks', value: tasks },
      { name: 'query_notes', value: notes },
      { name: 'query_people', value: people },
      { name: 'query_projects', value: projects },
      { name: 'query_transcripts', value: transcripts },
      { name: 'query_chats', value: omitSlashCommandTitles(chats) },
    ]
    return sections
  }

  return assistantAdapter
}

function modelUsesCatalogTools(model: ModelConfig): boolean {
  if (model.provider === 'anthropic' || model.provider === 'openai' || model.provider === 'azure' || model.provider === 'openaiCompatible' || model.provider === 'ollama') return true
  return model.provider === 'mlx' && platformRuntimePolicy().shouldUseDesktopMlxBridge
}

function modelHasNoToolChannel(model: ModelConfig): boolean {
  return model.provider === 'mlx' && platformRuntimePolicy().shouldUseMobileMlxRuntime
}
