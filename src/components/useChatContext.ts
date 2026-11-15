import { useCallback, useMemo, useState } from 'react'
import { modelSelectKey } from '../services/ai'
import { modelFromResolve } from '../services/resolveModel'
import { chatContextModel, type VaultChatContext } from '../services/chatVault'
import type { ObjectKind, SourceRecord, ModelConfig, NoteRecord, PaperRecord, PersonRecord, ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelView } from '../services/readModel/client/types'
import { queryChatSearchRows } from '../app/chatReadModelRows'
import { chatContextRecordFor } from '../app/chatContextRecords'
import type { CodingAgentId } from '../domain/codingAgentHarness'
import { codingAgentRunsFrom, withCodingAgentRun, type CodingAgentRunChoice, type CodingAgentRuns } from '../domain/codingAgentModels'

type ChatExtractionMode = 'chat' | 'extract_tasks'

type ChatContextDraft = {
  personId: string
  projectId: string
  taskId: string
  noteId: string
  noteExcerpt: string
  transcriptId: string
  paperId: string
  sourceId: string
  chatId: string
  date: string
  /** A kind without a dedicated slot (see `chatContextDedicatedIdKeys`). */
  objectKind: ObjectKind | ''
  objectId: string
  modelKey: string
  /** Model restored from the chat file. Kept when it is not in the picker yet. */
  savedModel: ModelConfig | null
  extractionMode: ChatExtractionMode
  /** The coding agents' model and thinking level in this chat, one entry per agent. */
  agentRuns: CodingAgentRuns
}

export type ChatContextScope = {
  chatContextPersonId: string
  setChatContextPersonId: (value: string) => void
  chatContextProjectId: string
  setChatContextProjectId: (value: string) => void
  chatContextTaskId: string
  setChatContextTaskId: (value: string) => void
  chatContextNoteId: string
  setChatContextNoteId: (value: string) => void
  chatContextNoteExcerpt: string
  setChatContextNoteExcerpt: (value: string) => void
  chatContextTranscriptId: string
  setChatContextTranscriptId: (value: string) => void
  chatContextPageId: string
  setChatContextPageId: (value: string) => void
  chatContextSourceId: string
  setChatContextSourceId: (value: string) => void
  chatContextChatId: string
  setChatContextChatId: (value: string) => void
  chatContextDate: string
  setChatContextDate: (value: string) => void
  chatModelKey: string
  setChatModelKey: (value: string) => void
  chatExtractionMode: ChatExtractionMode
  setChatExtractionMode: (value: ChatExtractionMode) => void
  chatModel: ModelConfig
  /** This chat's coding-agent choices (the agent pill). */
  chatAgentRuns: CodingAgentRuns
  setChatAgentRun: (agent: CodingAgentId, choice: CodingAgentRunChoice) => void
  /** The model this chat saved. Not the picker match, and not the global model when the chat saved none. */
  chatSavedModel: ModelConfig | null
  chatModelIsOverride: boolean
  chatContextPerson: PersonRecord | undefined
  chatContextProject: ProjectRecord | undefined
  chatContextTask: TaskRecord | undefined
  chatContextNote: NoteRecord | undefined
  chatContextTranscript: TranscriptRecord | undefined
  chatContextPage: PaperRecord | undefined
  chatContextSource: SourceRecord | undefined
  chatContextChatRows: WorkspaceIndexSearchRow[]
  chatContextChatRow: WorkspaceIndexSearchRow | undefined
  /** Object of a kind without a dedicated context slot (report, team, card, …). */
  chatContextObjectKind?: ObjectKind | ''
  chatContextObjectId?: string
  clearChatContextObject?: () => void
  chatContextState: VaultChatContext
}

export interface UseChatContextDeps {
  /** Loaded objects by id; a context object that is not loaded comes from the read model. */
  byId: {
    person: Map<string, PersonRecord>
    project: Map<string, ProjectRecord>
    paper: Map<string, PaperRecord>
    source: Map<string, SourceRecord>
    task: Map<string, TaskRecord>
    note: Map<string, NoteRecord>
    transcript: Map<string, TranscriptRecord>
  }
  readModelView: ReadModelView | null
  selectedModel: ModelConfig
  availableModels: ModelConfig[]
  selectedModelKey: string
}

const defaultChatContextKey = '__default__'

const emptyChatContextDraft: ChatContextDraft = {
  personId: '',
  projectId: '',
  taskId: '',
  noteId: '',
  noteExcerpt: '',
  transcriptId: '',
  paperId: '',
  sourceId: '',
  chatId: '',
  date: '',
  objectKind: '',
  objectId: '',
  modelKey: '',
  savedModel: null,
  extractionMode: 'chat',
  agentRuns: {},
}

function savedModelFromContext(model: ModelConfig | undefined): ModelConfig | null {
  if (!model?.provider || !model.model?.trim()) return null
  return {
    provider: model.provider,
    model: model.model,
    ...(typeof model.baseUrl === 'string' && model.baseUrl.trim() ? { baseUrl: model.baseUrl } : {}),
  }
}

function draftFromContext(context: VaultChatContext | undefined): ChatContextDraft {
  return {
    personId: context?.personId ?? '',
    projectId: context?.projectId ?? '',
    taskId: context?.taskId ?? '',
    noteId: context?.noteId ?? '',
    noteExcerpt: context?.noteExcerpt ?? '',
    transcriptId: context?.transcriptId ?? '',
    paperId: context?.paperId ?? '',
    sourceId: context?.sourceId ?? '',
    chatId: context?.chatId ?? '',
    date: context?.date ?? '',
    objectKind: context?.objectKind && context.objectId ? context.objectKind : '',
    objectId: context?.objectKind && context.objectId ? context.objectId : '',
    modelKey: context?.model ? modelSelectKey(context.model) : '',
    savedModel: savedModelFromContext(context?.model),
    extractionMode: context?.mode === 'extract_tasks' ? 'extract_tasks' : 'chat',
    agentRuns: codingAgentRunsFrom(context?.agentRuns),
  }
}

export function useChatContext({
  byId,
  readModelView,
  selectedModel,
  availableModels,
  selectedModelKey,
}: UseChatContextDeps) {
  const chatContextChatRows = useMemo<WorkspaceIndexSearchRow[]>(() => queryChatSearchRows(readModelView), [readModelView])
  const [chatContextsByChatId, setChatContextsByChatId] = useState<Record<string, ChatContextDraft>>({})

  const patchChatContextForChat = useCallback((chatId: string, patch: Partial<ChatContextDraft>) => {
    const key = chatId || defaultChatContextKey
    setChatContextsByChatId((current) => ({
      ...current,
      [key]: { ...(current[key] ?? emptyChatContextDraft), ...patch },
    }))
  }, [])

  const restoreChatContextForChat = useCallback((chatId: string, context: VaultChatContext | undefined) => {
    const key = chatId || defaultChatContextKey
    setChatContextsByChatId((current) => ({
      ...current,
      [key]: draftFromContext(context),
    }))
  }, [])

  const restoreChatContextState = useCallback((context: VaultChatContext | undefined) => {
    restoreChatContextForChat(defaultChatContextKey, context)
  }, [restoreChatContextForChat])

  const clearChatContextForChat = useCallback((chatId: string) => {
    const key = chatId || defaultChatContextKey
    setChatContextsByChatId((current) => ({
      ...current,
      [key]: emptyChatContextDraft,
    }))
  }, [])

  const chatContextForChat = useCallback((chatId: string): ChatContextScope => {
    const key = chatId || defaultChatContextKey
    const draft = chatContextsByChatId[key] ?? emptyChatContextDraft
    const matchedModel = draft.modelKey
      ? availableModels.find((model) => modelSelectKey(model) === draft.modelKey)
      : undefined
    // A saved host that is not advertising yet stays the chat's model. Falling
    // back here is what the autosave used to write over the chat file.
    const pinnedModel = matchedModel ?? draft.savedModel
    const chatModel = modelFromResolve({ kind: 'chat', selected: selectedModel, pinned: pinnedModel })
    const chatContextPerson = chatContextRecordFor('person', draft.personId, byId.person, readModelView)
    const chatContextProject = chatContextRecordFor('project', draft.projectId, byId.project, readModelView)
    const chatContextTask = chatContextRecordFor('task', draft.taskId, byId.task, readModelView)
    const chatContextNote = chatContextRecordFor('note', draft.noteId, byId.note, readModelView)
    const chatContextTranscript = chatContextRecordFor('transcript', draft.transcriptId, byId.transcript, readModelView)
    const chatContextPage = chatContextRecordFor('paper', draft.paperId, byId.paper, readModelView)
    const chatContextSource = chatContextRecordFor('source', draft.sourceId, byId.source, readModelView)
    const chatContextChatRow = chatContextChatRows.find((row) => row.id === draft.chatId)
    const setField = <K extends keyof ChatContextDraft>(field: K) => (value: ChatContextDraft[K]) => {
      const patch: Partial<ChatContextDraft> = { [field]: value }
      patchChatContextForChat(key, patch)
    }
    const chatContextState: VaultChatContext = {
      ...(draft.personId ? { personId: draft.personId } : {}),
      ...(draft.projectId ? { projectId: draft.projectId } : {}),
      ...(draft.taskId ? { taskId: draft.taskId } : {}),
      ...(draft.noteId ? { noteId: draft.noteId } : {}),
      ...(draft.noteId && draft.noteExcerpt.trim() ? { noteExcerpt: draft.noteExcerpt.trim() } : {}),
      ...(draft.transcriptId ? { transcriptId: draft.transcriptId } : {}),
      ...(draft.paperId ? { paperId: draft.paperId } : {}),
      ...(draft.sourceId ? { sourceId: draft.sourceId } : {}),
      ...(draft.chatId ? { chatId: draft.chatId } : {}),
      ...(draft.date ? { date: draft.date } : {}),
      ...(draft.objectKind && draft.objectId ? { objectKind: draft.objectKind, objectId: draft.objectId } : {}),
      ...(draft.extractionMode === 'extract_tasks' ? { mode: draft.extractionMode } : {}),
      // Only a model the chat holds or the user picked is its context: the app's current model
      // is a fallback, never written into a chat just because it was opened (FR49).
      ...(pinnedModel ? { model: chatContextModel(pinnedModel) } : {}),
      ...(Object.keys(draft.agentRuns).length > 0 ? { agentRuns: draft.agentRuns } : {}),
    }

    return {
      chatContextPersonId: draft.personId,
      setChatContextPersonId: setField('personId'),
      chatContextProjectId: draft.projectId,
      setChatContextProjectId: setField('projectId'),
      chatContextTaskId: draft.taskId,
      setChatContextTaskId: setField('taskId'),
      chatContextNoteId: draft.noteId,
      setChatContextNoteId: setField('noteId'),
      chatContextNoteExcerpt: draft.noteExcerpt,
      setChatContextNoteExcerpt: setField('noteExcerpt'),
      chatContextTranscriptId: draft.transcriptId,
      setChatContextTranscriptId: setField('transcriptId'),
      chatContextPageId: draft.paperId,
      setChatContextPageId: setField('paperId'),
      chatContextSourceId: draft.sourceId,
      setChatContextSourceId: setField('sourceId'),
      chatContextChatId: draft.chatId,
      setChatContextChatId: setField('chatId'),
      chatContextDate: draft.date,
      setChatContextDate: setField('date'),
      chatModelKey: draft.modelKey,
      setChatModelKey: (value: string) => {
        const chosen = value.trim()
          ? availableModels.find((model) => modelSelectKey(model) === value) ?? null
          : null
        // A key no longer on offer changes nothing: writing it beside the old saved model
        // would show one model and run another.
        if (value.trim() && !chosen) return
        patchChatContextForChat(key, {
          modelKey: value,
          savedModel: chosen,
        })
      },
      chatExtractionMode: draft.extractionMode,
      setChatExtractionMode: setField('extractionMode'),
      chatModel,
      chatAgentRuns: draft.agentRuns,
      setChatAgentRun: (agent: CodingAgentId, choice: CodingAgentRunChoice) => {
        patchChatContextForChat(key, { agentRuns: withCodingAgentRun(draft.agentRuns, agent, choice) })
      },
      chatSavedModel: draft.savedModel,
      chatModelIsOverride: draft.modelKey !== '' && modelSelectKey(chatModel) !== selectedModelKey,
      chatContextPerson,
      chatContextProject,
      chatContextTask,
      chatContextNote,
      chatContextTranscript,
      chatContextPage,
      chatContextSource,
      chatContextChatRows,
      chatContextChatRow,
      chatContextObjectKind: draft.objectKind,
      chatContextObjectId: draft.objectId,
      clearChatContextObject: () => patchChatContextForChat(key, { objectKind: '', objectId: '' }),
      chatContextState,
    }
  }, [availableModels, chatContextChatRows, chatContextsByChatId, byId.source, byId.note, byId.paper, patchChatContextForChat, byId.person, byId.project, selectedModel, selectedModelKey, byId.task, byId.transcript, readModelView])

  const defaultScope = chatContextForChat(defaultChatContextKey)

  return {
    ...defaultScope,
    patchChatContextForChat,
    chatContextForChat,
    restoreChatContextForChat,
    clearChatContextForChat,
    restoreChatContextState,
  }
}
