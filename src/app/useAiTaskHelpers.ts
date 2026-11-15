import { lazyModule } from '../domain/lazyModule'
import { createWorkspaceQueryTools, workspacePeopleCandidates, workspacePeopleContext, type WorkspaceQueryTools } from './workspaceQueryTools'
import type { PeopleContextPerson } from '../domain/peopleContext'
import { platformMethod } from '../platform/platformApi'
import { sourceDisplayTitle } from '../domain/sources'
import { personDisplayName } from './appHelpers'
import { personSummaryForIdFromReadModel } from './personReferenceReadModel'
import { useLookup } from './readModel/hooks'
import { useState } from 'react'
import type { PersonCandidateRow } from '../services/readModel/personIndex'
import { newNoteTitle, noteDisplayTitle, transcriptDisplayName } from '../domain/references'
import { formatLocalDate } from '../domain/dateDisplay'
import { localDateKey } from './uiText'
import type {
  callOfficialTaskExtractor as callOfficialTaskExtractorHelper,
  runChatTaskExtractionRequest as runChatTaskExtractionRequestHelper,
  runNaturalTaskCreationRequest as runNaturalTaskCreationRequestHelper,
} from './aiTaskRequests'
import {
  taskEvalAssigneeContext as buildTaskEvalAssigneeContext,
  taskEvalPeopleToolContext as renderTaskEvalPeopleToolContext,
} from '../eval/taskEvalPrompts'
import type { ModelInvocationSource } from '../services/modelInvocationTracking'
import type { AssistantCommandResult } from './useAssistantChat'
import { assistantCommandMetadata as commandMetadata, type AssistantCommandMetadata } from '../domain/modelResponseLog'
import type { ObjectKind, SourceRecord, ModelConfig, NoteRecord, PersonRecord, ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import { objectKindUiLabel } from '../domain/objectKindConfig'
import { escapeUntrusted, untrustedBlock } from '../domain/untrustedBlock'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader } from '../services/readModel/client/types'
import type { OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import type { OpenFocusOptions, WorkspaceOpenMode } from './types'
import { logRuntimeError } from '../services/logger'

export interface UseAiTaskHelpersDeps {
  officialTaskExtractorConfig: OfficialTaskExtractorConfig
  selectedModel: ModelConfig
  beginModelInvocation: unknown
  finishModelInvocation: unknown
  failModelInvocation: unknown
  taskEvalMessagesForModel: unknown
  workspaceReady: boolean
  modelAvailabilityError: (model: ModelConfig) => string
  showServerConnectionError: (error: unknown) => void
  openTaskDraft: (task: TaskRecord, options?: { focus?: boolean; projectLabel?: string; assigneeLabel?: string; mode?: WorkspaceOpenMode } & OpenFocusOptions) => void
  chatContextProjectId: string
  chatContextPersonId: string
  chatContextPerson: PersonRecord | null | undefined
  chatContextProject: ProjectRecord | null | undefined
  chatContextTask: TaskRecord | null | undefined
  chatContextNote: NoteRecord | null | undefined
  chatContextNoteExcerpt: string
  chatContextTranscript: TranscriptRecord | null | undefined
  chatContextPage: { id: string; name?: string; date?: string } | null | undefined
  chatContextSource: SourceRecord | null | undefined
  chatContextChatId: string
  chatContextChatRow: { title?: string } | null | undefined
  chatContextDate: string
  chatContextObjectKind?: ObjectKind | ''
  chatContextObjectId?: string
  // queryTools dependencies
  /** The vault's read model (the primary vault's reader, `useReadModel().primary`). */
  readModel: ReadModelReader
  personById: Map<string, PersonRecord>
  taskListToday: string
  projectNameFor: (value: string | undefined) => string
  personReferenceLabel: (value: string) => string
  currentUserId?: string
  /** query_browser_history consent (B7) — off by default; see workspaceQueryTools.ts. */
  browserHistoryConsentGranted?: boolean
  /** An eval panel is open: only then is the whole people roster kept subscribed at render. */
  personRosterWanted?: boolean
}

// The model-request/extraction pipeline loads on the first AI task request, not at startup.
// A rejected load is dropped so the next request tries again.
const loadAiTaskRequests = lazyModule(() => import('./aiTaskRequests'))

export type CallOfficialTaskExtractorReturn = Awaited<ReturnType<typeof callOfficialTaskExtractorHelper>>

type ChatExtractionContext = Pick<UseAiTaskHelpersDeps,
  'chatContextProjectId'
  | 'chatContextPerson'
  | 'chatContextProject'
  | 'chatContextTask'
  | 'chatContextNote'
  | 'chatContextNoteExcerpt'
  | 'chatContextTranscript'
  | 'chatContextPage'
  | 'chatContextSource'
  | 'chatContextChatId'
  | 'chatContextChatRow'
  | 'chatContextDate'
  | 'chatContextObjectKind'
  | 'chatContextObjectId'
> & {
  /** The chat's own model (its override, else the app's); extraction from a chat runs on it. */
  chatModel?: ModelConfig
}

export interface AiTaskHelpers {
  assistantCommandMetadata: (command: string, result: AssistantCommandResult) => AssistantCommandMetadata
  callOfficialTaskExtractor: (source: ModelInvocationSource, messageId: string, input: string, currentDate: string, abortSignal?: AbortSignal, model?: ModelConfig) => Promise<CallOfficialTaskExtractorReturn>
  runOfficialTaskExtractor: (input: string, currentDate: string, abortSignal?: AbortSignal, model?: ModelConfig) => Promise<CallOfficialTaskExtractorReturn>
  runNaturalTaskCreationRequest: (text: string, abortSignal?: AbortSignal, contextOverride?: ChatExtractionContext) => ReturnType<typeof runNaturalTaskCreationRequestHelper>
  runChatTaskExtractionRequest: (text: string, abortSignal?: AbortSignal, contextOverride?: ChatExtractionContext) => ReturnType<typeof runChatTaskExtractionRequestHelper>
  queryPersonToolForEval: (query: string) => unknown
  taskEvalPeopleToolContext: (template: string, query?: string, currentDate?: string) => string
  taskEvalAssigneeContext: () => string
  queryTools: WorkspaceQueryTools
  chatExtractionDiscussionInput: (text: string, contextOverride?: ChatExtractionContext) => string
}

const noArgs: Record<string, never> = {}

export function useAiTaskHelpers(deps: UseAiTaskHelpersDeps): AiTaskHelpers {
  const queryTools = createWorkspaceQueryTools({
    readModel: deps.readModel,
    taskListToday: deps.taskListToday,
    projectNameFor: deps.projectNameFor,
    personReferenceLabel: deps.personReferenceLabel,
    currentUserId: deps.currentUserId,
    searchBrowserHistory: platformMethod('browserHistorySearch') ?? undefined,
    browserHistoryConsentGranted: deps.browserHistoryConsentGranted,
  })

  // The vault's people roster (`personRoster`, an allowed whole-table read: READ-1), kept
  // subscribed only while an eval panel is open: the eval prompt path (useTaskEval) renders its
  // people context and assignee list synchronously for any text. A scheduled run reads its own
  // vault's roster once when it builds its prompt (`routinePeopleContext`); the extraction request below
  // reads only the people its input mentions. Revalidates when the person table changes.
  const rosterAnswer = useLookup('personRoster', deps.personRosterWanted ? noArgs : null).data
  // The last roster answered stays for an eval run that outlives its panel.
  const [heldRoster, setHeldRoster] = useState<readonly PersonCandidateRow[] | undefined>(undefined)
  if (rosterAnswer && heldRoster !== rosterAnswer) setHeldRoster(rosterAnswer)
  const personCandidates = deps.personRosterWanted ? rosterAnswer ?? heldRoster : heldRoster

  function queryPersonToolForEval(query: string) {
    return workspacePeopleContext(personCandidates ?? [], query, deps.currentUserId)
  }

  /**
   * Extraction output may only assign real people (H1): an id the vault has,
   * or a merged-away id's survivor; '' for an id no person has. Resolved for
   * every id the extraction returned before it is validated.
   */
  async function assigneeResolver(ids: readonly string[]): Promise<(id: string) => string> {
    const resolved = new Map<string, string>()
    const unknown = [...new Set(ids)].filter((id) => {
      if (!deps.personById.has(id)) return true
      resolved.set(id, id)
      return false
    })
    if (unknown.length > 0) {
      const found = await resolveReadModelView(deps.readModel, (view) => unknown.filter((id) => personSummaryForIdFromReadModel(view, id, deps.taskListToday)))
      for (const id of found) resolved.set(id, id)
      const redirectIds = unknown.filter((id) => !resolved.has(id))
      // An unavailable read model redirects nothing: unverifiable ids are dropped (fail closed).
      const redirects = redirectIds.length > 0 ? await deps.readModel.query('personRedirects', { ids: redirectIds }).catch((error: unknown) => { logRuntimeError('index.person_redirects_failed', error); return ({} as Record<string, string>) }) : {}
      for (const id of redirectIds) resolved.set(id, redirects[id] ?? '')
    }
    return (id) => resolved.get(id) ?? ''
  }

  function taskEvalPeopleToolContext(template: string, query = '', currentDate = localDateKey()) {
    return renderTaskEvalPeopleToolContext(template, queryPersonToolForEval, query, currentDate)
  }

  function taskEvalAssigneeContext() {
    // The whole vault's people (read model), not the capped loaded page (READ-1).
    return buildTaskEvalAssigneeContext((personCandidates ?? [])
      .filter((candidate) => !candidate.archived)
      .map((candidate) => ({ id: candidate.id, firstName: candidate.firstName })))
  }

  function assistantCommandMetadata(command: string, result: AssistantCommandResult): AssistantCommandMetadata {
    return commandMetadata(command, result)
  }

  async function callOfficialTaskExtractor(source: ModelInvocationSource, messageId: string, input: string, currentDate: string, abortSignal?: AbortSignal, model: ModelConfig = deps.selectedModel): Promise<CallOfficialTaskExtractorReturn> {
    const { callOfficialTaskExtractor: callOfficialTaskExtractorHelper, validateSuggestionAssignees } = await loadAiTaskRequests()
    // The prompt's people context from the read model as it is now.
    const people: PeopleContextPerson[] = await resolveReadModelView(deps.readModel, (view) => workspacePeopleCandidates(view, input, deps.currentUserId ?? '', deps.taskListToday))
    const extracted = await callOfficialTaskExtractorHelper({
      officialTaskExtractorConfig: deps.officialTaskExtractorConfig,
      selectedModel: model,
      queryPersonToolForEval: (query: string) => workspacePeopleContext(people, query, deps.currentUserId),
      taskEvalMessagesForModel: deps.taskEvalMessagesForModel,
      beginModelInvocation: deps.beginModelInvocation,
      finishModelInvocation: deps.finishModelInvocation,
      failModelInvocation: deps.failModelInvocation,
    } as Parameters<typeof callOfficialTaskExtractorHelper>[0], source, messageId, input, currentDate, abortSignal)
    const resolveAssigneeId = await assigneeResolver(extracted.result.actual.flatMap((suggestion) => suggestion.assignees))
    return { ...extracted, result: { ...extracted.result, actual: validateSuggestionAssignees(extracted.result.actual, resolveAssigneeId) } }
  }

  async function runOfficialTaskExtractor(input: string, currentDate: string, abortSignal?: AbortSignal, model?: ModelConfig): Promise<CallOfficialTaskExtractorReturn> {
    return callOfficialTaskExtractor('chat-natural-task', 'user_chat_task_extraction', input, currentDate, abortSignal, model)
  }

  function chatExtractionDiscussionInput(text: string, contextOverride?: ChatExtractionContext) {
    const contextSource = contextOverride ?? deps
    const context: string[] = []
    if (contextSource.chatContextPerson) context.push(`Person context: ${escapeUntrusted(personDisplayName(contextSource.chatContextPerson))} (${contextSource.chatContextPerson.id})`)
    if (contextSource.chatContextProject) context.push(`Project context: ${escapeUntrusted(contextSource.chatContextProject.name)} (${contextSource.chatContextProject.id})`)
    if (contextSource.chatContextTask) context.push(`Task context: ${escapeUntrusted(contextSource.chatContextTask.name)} (${contextSource.chatContextTask.id})`)
    if (contextSource.chatContextNote) {
      const note = contextSource.chatContextNote
      const body = `${contextSource.chatContextNoteExcerpt ? `Selected note text:\n${contextSource.chatContextNoteExcerpt}\n\nFull note:\n` : ''}${note.body}`
      context.push(`Note context: ${escapeUntrusted(noteDisplayTitle(note.body, newNoteTitle))} (${note.id})\n${untrustedBlock('note', body)}`)
    }
    if (contextSource.chatContextTranscript) {
      const transcript = contextSource.chatContextTranscript
      context.push(`Transcript context: ${escapeUntrusted(transcriptDisplayName(transcript))} (${transcript.id})\n${untrustedBlock('transcript', transcript.transcript)}`)
    }
    if (contextSource.chatContextPage) context.push(`Page context: ${escapeUntrusted(contextSource.chatContextPage.name || contextSource.chatContextPage.date || contextSource.chatContextPage.id)} (${contextSource.chatContextPage.id})`)
    if (contextSource.chatContextSource) {
      const source = contextSource.chatContextSource
      context.push(`Source context: ${escapeUntrusted(sourceDisplayTitle(source))} (${source.id})\n${untrustedBlock('source', source.readableText || source.uri)}`)
    }
    if (contextSource.chatContextChatId) context.push(`Chat context: ${escapeUntrusted(contextSource.chatContextChatRow?.title || contextSource.chatContextChatId)} (${contextSource.chatContextChatId})`)
    if (contextSource.chatContextDate) context.push(`Day context: ${formatLocalDate(contextSource.chatContextDate, 'weekdayDate')} (${contextSource.chatContextDate})`)
    if (contextSource.chatContextObjectKind && contextSource.chatContextObjectId) context.push(`${objectKindUiLabel(contextSource.chatContextObjectKind)} context: ${contextSource.chatContextObjectId}`)
    return [text.trim(), context.length ? `\nWindow context:\n${context.join('\n\n')}` : ''].filter(Boolean).join('\n')
  }

  async function runNaturalTaskCreationRequest(text: string, abortSignal?: AbortSignal, contextOverride?: ChatExtractionContext) {
    const { runNaturalTaskCreationRequest: runNaturalTaskCreationRequestHelper } = await loadAiTaskRequests()
    // A chat's extraction runs on that chat's model, never the app-wide one it may override.
    const model = contextOverride?.chatModel ?? deps.selectedModel
    return runNaturalTaskCreationRequestHelper(text, abortSignal, {
      workspaceReady: deps.workspaceReady,
      selectedModel: model,
      modelAvailabilityError: deps.modelAvailabilityError,
      runOfficialTaskExtractor: (input, currentDate, signal) => runOfficialTaskExtractor(input, currentDate, signal, model),
      showServerConnectionError: deps.showServerConnectionError,
      openTaskDraft: deps.openTaskDraft,
      chatContextProjectId: contextOverride?.chatContextProjectId ?? deps.chatContextProjectId,
      localDateKey,
    })
  }

  async function runChatTaskExtractionRequest(text: string, abortSignal?: AbortSignal, contextOverride?: ChatExtractionContext) {
    const { runChatTaskExtractionRequest: runChatTaskExtractionRequestHelper } = await loadAiTaskRequests()
    const model = contextOverride?.chatModel ?? deps.selectedModel
    return runChatTaskExtractionRequestHelper(text, abortSignal, {
      workspaceReady: deps.workspaceReady,
      selectedModel: model,
      modelAvailabilityError: deps.modelAvailabilityError,
      runOfficialTaskExtractor: (input, currentDate, signal) => runOfficialTaskExtractor(input, currentDate, signal, model),
      showServerConnectionError: deps.showServerConnectionError,
      chatExtractionDiscussionInput: (input) => chatExtractionDiscussionInput(input, contextOverride),
      localDateKey,
    })
  }

  return {
    assistantCommandMetadata,
    callOfficialTaskExtractor,
    runOfficialTaskExtractor,
    runNaturalTaskCreationRequest,
    runChatTaskExtractionRequest,
    queryPersonToolForEval,
    taskEvalPeopleToolContext,
    taskEvalAssigneeContext,
    queryTools,
    chatExtractionDiscussionInput,
  }
}
