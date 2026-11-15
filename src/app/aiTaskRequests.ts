import { isNaturalTaskCreationRequest, naturalTaskCreationSummary } from '../domain/chatTaskRequests'
import { chatMessage } from '../domain/chatMessages'
import { errorMessageOr, isAbortError } from '../domain/errors'
import { createTask } from '../domain/markdown'
import { modelResponseLog } from '../domain/modelResponseLog'
import { programmaticOpen } from './openModeForClick'
import type { OpenFocusOptions } from './types'
import type { ChatMessage, ModelConfig, TaskRecord, TranscriptTaskSuggestion, UsageRecord } from '../domain/types'
import { isPoutineId } from '../domain/ids'
import { ollamaOptionPresets, runModel, type AiRequestOptions, type AiResponse } from '../services/ai'
import { modelFromResolve } from '../services/resolveModel'
import { normalizeEvalExtractionResult } from '../eval/taskEvalExtraction'
import { parseEvalExtractionOutput } from '../eval/taskSuggestionParsing'
import { officialTaskExtractorRuntimePrompt as buildOfficialTaskExtractorRuntimePrompt } from '../eval/taskEvalPrompts'
import type { OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import type { ActiveModelInvocation, ModelInvocationSource } from '../services/modelInvocationTracking'
import { nowDate } from '../domain/dateKeys'

export interface CallOfficialTaskExtractorDeps {
  officialTaskExtractorConfig: OfficialTaskExtractorConfig
  selectedModel: ModelConfig
  queryPersonToolForEval: (query: string) => unknown
  /** The vault's id for a model-returned assignee: the id itself, its merge
   *  survivor, or '' for an id no person has (the model invented it). */
  resolveAssigneeId?: (id: string) => string
  taskEvalMessagesForModel: (model: ModelConfig, messages: ChatMessage[], requestOptions: AiRequestOptions) => ChatMessage[]
  beginModelInvocation: (source: ModelInvocationSource, model: ModelConfig, messages: ChatMessage[], requestOptions?: AiRequestOptions, relatedTaskId?: string) => ActiveModelInvocation
  finishModelInvocation: (invocation: ActiveModelInvocation, response: AiResponse) => UsageRecord
  failModelInvocation: (invocation: ActiveModelInvocation, error: unknown) => UsageRecord
}

export async function callOfficialTaskExtractor(
  deps: CallOfficialTaskExtractorDeps,
  source: ModelInvocationSource,
  messageId: string,
  input: string,
  currentDate: string,
  abortSignal?: AbortSignal,
) {
  const prompt = buildOfficialTaskExtractorRuntimePrompt(deps.officialTaskExtractorConfig, input, currentDate, deps.queryPersonToolForEval)
  const messages: ChatMessage[] = [chatMessage(messageId, 'user', prompt)]
  const requestOptions: AiRequestOptions = { ollamaOptions: ollamaOptionPresets.deterministic, ollamaThink: false }
  const modelMessages = deps.taskEvalMessagesForModel(deps.selectedModel, messages, requestOptions)
  const invocation = deps.beginModelInvocation(source, deps.selectedModel, modelMessages, requestOptions)
  try {
    const model = modelFromResolve({ kind: 'background', selected: deps.selectedModel })
    const response = await runModel(model, modelMessages, undefined, abortSignal, requestOptions)
    const record = deps.finishModelInvocation(invocation, response)
    const result = normalizeEvalExtractionResult(parseEvalExtractionOutput(response.content), currentDate)
    return {
      record,
      response,
      result: deps.resolveAssigneeId ? { ...result, actual: validateSuggestionAssignees(result.actual, deps.resolveAssigneeId) } : result,
    }
  } catch (error) {
    deps.failModelInvocation(invocation, error)
    throw error
  }
}

export interface RunNaturalTaskCreationRequestDeps {
  workspaceReady: boolean
  selectedModel: ModelConfig
  modelAvailabilityError: (model: ModelConfig) => string
  runOfficialTaskExtractor: (text: string, currentDate: string, abortSignal?: AbortSignal) => Promise<{ record: unknown; result: { validationStatus: string; validationIssues?: string[]; parseError?: string; parseStatus: string; actual: TranscriptTaskSuggestion[] } }>
  showServerConnectionError: (error: unknown) => void
  openTaskDraft: (task: TaskRecord, options?: OpenFocusOptions) => void
  chatContextProjectId: string
  localDateKey: (date: Date) => string
}

export async function runNaturalTaskCreationRequest(
  text: string,
  abortSignal: AbortSignal | undefined,
  deps: RunNaturalTaskCreationRequestDeps,
): Promise<{ content: string; modelResponse?: ReturnType<typeof modelResponseLog> } | null> {
  const {
    workspaceReady, modelAvailabilityError, runOfficialTaskExtractor,
    showServerConnectionError, openTaskDraft, chatContextProjectId, localDateKey,
  } = deps
  if (!isNaturalTaskCreationRequest(text)) return null
  if (!workspaceReady) return { content: 'Choose a vault before creating task drafts from chat.' }
  const unavailable = modelAvailabilityError(deps.selectedModel)
  if (unavailable) return { content: unavailable }
  try {
    const currentDate = localDateKey(nowDate())
    const extraction = await runOfficialTaskExtractor(text, currentDate, abortSignal)
    const modelResponse = modelResponseLog(extraction.record as Parameters<typeof modelResponseLog>[0])
    if (extraction.result.validationStatus === 'invalid') {
      const issue = extraction.result.validationIssues?.[0] || extraction.result.parseError || 'The official extractor returned invalid YAML.'
      return { content: `Task extraction failed: ${issue}`, modelResponse }
    }
    const suggestions = extraction.result.actual
    suggestions.forEach((suggestion) => {
      const task = createTask(suggestion.title, {
        assignees: suggestion.assignees.filter((assignee) => isPoutineId(assignee, 'person')),
        dueDate: suggestion.dueDate,
        urgent: suggestion.urgent,
        projectId: chatContextProjectId || undefined,
      })
      openTaskDraft(task, programmaticOpen)
    })
    return {
      content: naturalTaskCreationSummary(suggestions.map((suggestion) => suggestion.title)),
      modelResponse,
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    const content = errorMessageOr(error, 'The official task extractor failed.')
    showServerConnectionError(error)
    return { content }
  }
}

export interface RunChatTaskExtractionRequestDeps {
  workspaceReady: boolean
  selectedModel: ModelConfig
  modelAvailabilityError: (model: ModelConfig) => string
  runOfficialTaskExtractor: (text: string, currentDate: string, abortSignal?: AbortSignal) => Promise<{ record: unknown; result: { validationStatus: string; validationIssues?: string[]; parseError?: string; parseStatus: string; actual: TranscriptTaskSuggestion[] } }>
  showServerConnectionError: (error: unknown) => void
  chatExtractionDiscussionInput: (text: string) => string
  localDateKey: (date: Date) => string
}

export async function runChatTaskExtractionRequest(
  text: string,
  abortSignal: AbortSignal | undefined,
  deps: RunChatTaskExtractionRequestDeps,
): Promise<{ content: string; modelResponse?: ReturnType<typeof modelResponseLog>; suggestions: TranscriptTaskSuggestion[]; parseStatus: string }> {
  const {
    workspaceReady, modelAvailabilityError, runOfficialTaskExtractor,
    showServerConnectionError, chatExtractionDiscussionInput, localDateKey,
  } = deps
  if (!workspaceReady) return { content: 'Choose a vault before extracting task drafts from chat.', suggestions: [], parseStatus: 'not ready' }
  const unavailable = modelAvailabilityError(deps.selectedModel)
  if (unavailable) return { content: unavailable, suggestions: [], parseStatus: 'model unavailable' }
  try {
    const currentDate = localDateKey(nowDate())
    const extractionInput = chatExtractionDiscussionInput(text)
    const extraction = await runOfficialTaskExtractor(extractionInput, currentDate, abortSignal)
    const modelResponse = modelResponseLog(extraction.record as Parameters<typeof modelResponseLog>[0])
    if (extraction.result.validationStatus === 'invalid') {
      const issue = extraction.result.validationIssues?.[0] || extraction.result.parseError || 'The official extractor returned invalid YAML.'
      return { content: `Task extraction failed: ${issue}`, modelResponse, suggestions: [], parseStatus: extraction.result.parseStatus }
    }
    const suggestions = extraction.result.actual
    return {
      content: suggestions.length === 0
        ? 'No task drafts found.'
        : `Extracted ${suggestions.length} task ${suggestions.length === 1 ? 'draft' : 'drafts'}. Review, edit, or create them below.`,
      modelResponse,
      suggestions,
      parseStatus: extraction.result.parseStatus,
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    const content = errorMessageOr(error, 'The official task extractor failed.')
    showServerConnectionError(error)
    return { content, suggestions: [], parseStatus: 'error' }
  }
}

/** Model-returned assignees mapped to real people: merged-away ids follow
 *  their survivor, ids no person has are dropped, duplicates collapse. (The
 *  eval harness scores raw model output and does not use this.) */
export function validateSuggestionAssignees(suggestions: readonly TranscriptTaskSuggestion[], resolveAssigneeId: (id: string) => string): TranscriptTaskSuggestion[] {
  return suggestions.map((suggestion) => ({
    ...suggestion,
    assignees: [...new Set(suggestion.assignees.map(resolveAssigneeId).filter(Boolean))],
  }))
}
