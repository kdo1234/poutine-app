import { useSyncExternalStore } from 'react'
import { ListTodo, MessageSquare, X } from 'lucide-react'
import { ObjectReferenceKindIcon } from './ObjectKindIcon'
import { TaskStatusIcon } from './TaskStatusIcon'
import { sourceDisplayTitle } from '../domain/sources'
import { noteDisplayTitle, transcriptDisplayName } from '../domain/references'
import { deviceModelStatesSnapshot, macHarnessDeviceOffer, subscribeDeviceModelStates } from '../domain/deviceEditorModel'
import { mlxCatalogStatus, subscribeMlxCatalogStatus } from '../domain/modelAvailability'
import { personDisplayName } from '../app/appHelpers'
import { platformRuntimePolicy } from '../app/platformPolicy'
import { modelSelectKey } from '../services/ai'
import { TextButton } from './TextButton'
import { formatLocalDate } from '../domain/dateDisplay'
import type { SourceRecord, ModelConfig, NoteRecord, PaperRecord, PersonRecord, ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import type { ObjectKind } from '../domain/types'
import { objectKindUiLabel } from '../domain/objectKindConfig'
import { ObjectReferenceChip } from './ObjectReferenceDisplay'
import { SelectInput } from './FormAtoms'
import { ModelPicker } from './ModelPicker'
import { CodingAgentRunPicker } from './CodingAgentRunPicker'
import { isCodingAgentId, type CodingAgentId } from '../domain/codingAgentHarness'
import { chatCodingAgentRun, type CodingAgentRunChoice, type CodingAgentRuns } from '../domain/codingAgentModels'
import { modelPickerLabel } from '../domain/modelPickerRows'
import type { ModelSetupAction } from '../domain/modelPickerRows'
import type { ChatContextOptions } from '../app/chatContextOptions'

export type ChatContextControlsProps = {
  /** The chat these controls belong to; its model pill answers "Choose Model…" for this chat only. */
  chatId: string
  workspaceReady: boolean
  chatExtractionMode: 'chat' | 'extract_tasks'
  setChatExtractionMode: (value: 'chat' | 'extract_tasks') => void
  chatContextPerson: PersonRecord | undefined
  chatContextPersonId: string
  setChatContextPersonId: (value: string) => void
  chatContextProject: ProjectRecord | undefined
  chatContextProjectId: string
  setChatContextProjectId: (value: string) => void
  chatContextTask: TaskRecord | undefined
  chatContextTaskId: string
  setChatContextTaskId: (value: string) => void
  chatContextNote: NoteRecord | undefined
  chatContextNoteId: string
  setChatContextNoteId: (value: string) => void
  chatContextNoteExcerpt: string
  setChatContextNoteExcerpt: (value: string) => void
  chatContextTranscript: TranscriptRecord | undefined
  chatContextTranscriptId: string
  setChatContextTranscriptId: (value: string) => void
  chatContextPage: PaperRecord | undefined
  chatContextPageId: string
  setChatContextPageId: (value: string) => void
  chatContextSource: SourceRecord | undefined
  chatContextSourceId: string
  setChatContextSourceId: (value: string) => void
  chatContextChatId: string
  setChatContextChatId: (value: string) => void
  chatContextChatRow: WorkspaceIndexSearchRow | undefined
  chatContextChatRows: WorkspaceIndexSearchRow[]
  chatContextDate: string
  setChatContextDate: (value: string) => void
  /** An object of a kind without a dedicated slot (team, report, card, …), resolved from the read model. */
  chatContextObject?: ResolvedObjectReference
  clearChatContextObject?: () => void
  openChatContextObject?: (reference: ResolvedObjectReference) => void
  chatModelIsOverride: boolean
  chatModel: ModelConfig
  /** This chat's coding-agent choices, for the agent pill beside the model pill. */
  chatAgentRuns: CodingAgentRuns
  setChatAgentRun: (agent: CodingAgentId, choice: CodingAgentRunChoice) => void
  selectedModel: ModelConfig
  setChatModelKey: (value: string) => void
  availableModels: ModelConfig[]
  modelOptionLabel: (model: ModelConfig) => string
  /** Why a model cannot run right now, '' when it can (useModelReadinessReason). */
  modelReadinessReason: (model: ModelConfig) => string
  openModelSetup: (action: ModelSetupAction) => void
  /** Switcher options per kind from the read model (src/app/chatContextOptions.ts), never loaded records. */
  contextOptions: ChatContextOptions
}

export function ChatContextControls(props: ChatContextControlsProps) {
  const {
    chatId,
    workspaceReady,
    chatExtractionMode, setChatExtractionMode,
    chatContextPerson, chatContextPersonId, setChatContextPersonId,
    chatContextProject, chatContextProjectId, setChatContextProjectId,
    chatContextTask, chatContextTaskId, setChatContextTaskId,
    chatContextNote, chatContextNoteId, setChatContextNoteId,
    chatContextNoteExcerpt, setChatContextNoteExcerpt,
    chatContextTranscript, chatContextTranscriptId, setChatContextTranscriptId,
    chatContextPage, chatContextPageId, setChatContextPageId,
    chatContextSource, chatContextSourceId, setChatContextSourceId,
    chatContextChatId, setChatContextChatId, chatContextChatRow, chatContextChatRows,
    chatContextDate, setChatContextDate,
    chatContextObject, clearChatContextObject, openChatContextObject,
    chatModelIsOverride, chatModel, chatAgentRuns, setChatAgentRun, selectedModel, setChatModelKey, availableModels, modelOptionLabel, modelReadinessReason, openModelSetup,
    contextOptions,
  } = props
  const renderOptions = (kind: ObjectKind, currentId: string) => contextOptions(kind, currentId).map((option) => (
    <option value={option.id} key={option.id}>{option.label}</option>
  ))
  // Re-render when the MLX hook publishes a new device-model list (the offer reads that store).
  useSyncExternalStore(subscribeDeviceModelStates, deviceModelStatesSnapshot)
  const catalogStatus = useSyncExternalStore(subscribeMlxCatalogStatus, mlxCatalogStatus)
  const deviceOffer = macHarnessDeviceOffer(chatModel, selectedModel, platformRuntimePolicy().shouldUseMobileMlxRuntime, catalogStatus)
  const chatContextHasStatus = chatExtractionMode === 'extract_tasks' || Boolean(chatContextPerson || chatContextProject || chatContextTask || chatContextNote || chatContextNoteExcerpt || chatContextTranscript || chatContextPage || chatContextSource || chatContextChatId || chatContextDate || chatContextObject || chatModelIsOverride || deviceOffer)
  const activeModelLabel = modelOptionLabel(chatModelIsOverride ? chatModel : selectedModel)
  const deviceOfferText = deviceOffer?.kind === 'switch' ? deviceOffer.label : deviceOffer?.hint
  const contextStatus = [
    chatExtractionMode === 'extract_tasks' ? 'mode Tasks' : 'mode Chat',
    chatContextPerson ? `person ${personDisplayName(chatContextPerson)}` : 'person none',
    chatContextProject ? `project ${chatContextProject.name}` : 'project none',
    chatContextTask ? `task ${chatContextTask.name}` : 'task none',
    chatContextNote ? `note ${noteDisplayTitle(chatContextNote.body)}` : 'note none',
    chatContextTranscript ? `transcript ${transcriptDisplayName(chatContextTranscript)}` : 'transcript none',
    chatContextPage ? `page ${chatContextPage.name || chatContextPage.id}` : 'page none',
    chatContextSource ? `source ${sourceDisplayTitle(chatContextSource)}` : 'source none',
    chatContextChatId ? `chat ${chatContextChatRow?.title || chatContextChatId}` : 'chat none',
    chatContextDate ? `day ${formatLocalDate(chatContextDate, 'compactWeekdayDate')}` : 'day none',
    ...(chatContextObject ? [`${objectKindUiLabel(chatContextObject.kind as ObjectKind).toLowerCase()} ${chatContextObject.title}`] : []),
    `model ${activeModelLabel}`,
    ...(deviceOfferText ? [deviceOfferText] : []),
  ].join('; ')
  return (
    <section
      className="chat-context-bar"
      aria-label="Chat context"
      {...(chatContextHasStatus ? { role: 'status', 'aria-live': 'polite', 'aria-atomic': true } : {})}
    >
      <span className="sr-only">Chat context: {contextStatus}</span>
      <div>
        {chatExtractionMode === 'extract_tasks' ? <ListTodo size={14} /> : <MessageSquare size={14} />}
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat mode"
          value={chatExtractionMode}
          onChange={(value) => setChatExtractionMode(value === 'extract_tasks' ? 'extract_tasks' : 'chat')}
        >
          <option value="chat">Chat</option>
          <option value="extract_tasks">Tasks</option>
        </SelectInput>
      </div>
      {chatContextPerson ? (
        <div>
        <ObjectReferenceKindIcon kind="person" size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat person context"
          value={chatContextPersonId}
          onChange={setChatContextPersonId}
        >
          {renderOptions('person', chatContextPersonId)}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove person context ${personDisplayName(chatContextPerson)}`} onClick={() => setChatContextPersonId('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextProject ? (
        <div>
        <ObjectReferenceKindIcon kind="project" size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat project context"
          value={chatContextProjectId}
          onChange={setChatContextProjectId}
        >
          {renderOptions('project', chatContextProjectId)}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove project context ${chatContextProject.name}`} onClick={() => setChatContextProjectId('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextTask ? (
        <div>
        <TaskStatusIcon status={chatContextTask.status} size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat task context"
          value={chatContextTaskId}
          onChange={setChatContextTaskId}
        >
          {renderOptions('task', chatContextTaskId)}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove task context ${chatContextTask.name || chatContextTask.id}`} onClick={() => setChatContextTaskId('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextNote ? (
        <div>
        <ObjectReferenceKindIcon kind="note" size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat note context"
          value={chatContextNoteId}
          onChange={(value) => {
            setChatContextNoteId(value)
            setChatContextNoteExcerpt('')
          }}
        >
          {renderOptions('note', chatContextNoteId)}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove note context ${noteDisplayTitle(chatContextNote.body)}`} onClick={() => {
          setChatContextNoteId('')
          setChatContextNoteExcerpt('')
        }}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextNote && chatContextNoteExcerpt ? (
        <div>
          <ObjectReferenceKindIcon kind="note" size={14} />
          <span title={chatContextNoteExcerpt}>Selected text</span>
          <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label="Remove selected note text context" onClick={() => setChatContextNoteExcerpt('')}>
            <X size={12} />
          </button>
        </div>
      ) : null}
      {chatContextTranscript ? (
        <div>
        <ObjectReferenceKindIcon kind="transcript" size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat transcript context"
          value={chatContextTranscriptId}
          onChange={setChatContextTranscriptId}
        >
          {renderOptions('transcript', chatContextTranscriptId)}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove transcript context ${transcriptDisplayName(chatContextTranscript)}`} onClick={() => setChatContextTranscriptId('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextPage ? (
        <div>
        <ObjectReferenceKindIcon kind="paper" size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat page context"
          value={chatContextPageId}
          onChange={setChatContextPageId}
        >
          {renderOptions('paper', chatContextPageId)}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove page context ${chatContextPage.name || chatContextPage.id}`} onClick={() => setChatContextPageId('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextSource ? (
        <div>
        <ObjectReferenceKindIcon kind="source" size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat source context"
          value={chatContextSourceId}
          onChange={setChatContextSourceId}
        >
          {renderOptions('source', chatContextSourceId)}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove source context ${sourceDisplayTitle(chatContextSource)}`} onClick={() => setChatContextSourceId('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextChatId ? (
        <div>
        <ObjectReferenceKindIcon kind="chat" size={14} />
        <SelectInput
          controlClassName="field-bare"
          disabled={!workspaceReady}
          label="Chat chat context"
          value={chatContextChatId}
          onChange={setChatContextChatId}
        >
          {chatContextChatRows.some((row) => row.id === chatContextChatId) ? null : (
            <option value={chatContextChatId}>{chatContextChatId}</option>
          )}
          {chatContextChatRows.map((row) => (
            <option value={row.id} key={row.id}>{row.title || row.id}</option>
          ))}
        </SelectInput>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove chat context ${chatContextChatRow?.title || chatContextChatId}`} onClick={() => setChatContextChatId('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextDate ? (
        <div>
        <ObjectReferenceKindIcon kind="day" size={14} />
        <span>{formatLocalDate(chatContextDate, 'compactWeekdayDate')}</span>
        <button type="button" className="button-base button-icon-inline button-chip button-x" aria-label={`Remove day context ${formatLocalDate(chatContextDate, 'compactWeekdayDate')}`} onClick={() => setChatContextDate('')}>
          <X size={12} />
        </button>
        </div>
      ) : null}
      {chatContextObject ? (
        <div>
          <ObjectReferenceChip
            reference={chatContextObject}
            removable={Boolean(clearChatContextObject)}
            onRemove={() => clearChatContextObject?.()}
            onOpen={openChatContextObject}
          />
        </div>
      ) : null}
      <div>
        <ModelPicker
          variant="pill"
          chatId={chatId}
          label="Chat model context"
          disabled={!workspaceReady}
          value={chatModelIsOverride ? chatModel : null}
          defaultModel={selectedModel}
          options={availableModels}
          defaultLabel={modelPickerLabel(selectedModel, modelOptionLabel(selectedModel))}
          optionLabel={modelOptionLabel}
          readinessReason={modelReadinessReason}
          onSetup={openModelSetup}
          onChange={(model) => setChatModelKey(model ? modelSelectKey(model) : '')}
        />
      </div>
      {isCodingAgentId(chatModel.provider) ? (
        <div>
          <CodingAgentRunPicker
            agent={chatModel.provider}
            chatId={chatId}
            value={chatCodingAgentRun(chatAgentRuns, chatModel.provider)}
            onChange={(choice) => setChatAgentRun(chatModel.provider as CodingAgentId, choice)}
            disabled={!workspaceReady}
          />
        </div>
      ) : null}
      {deviceOffer?.kind === 'switch' ? (
        <div className="chat-context-device-model">
          <TextButton
            disabled={!workspaceReady}
            onClick={() => setChatModelKey(modelSelectKey({ provider: 'mlx', model: deviceOffer.modelId }))}
          >
            {deviceOffer.label}
          </TextButton>
        </div>
      ) : null}
      {deviceOffer?.kind === 'missing' ? (
        <div className="chat-context-device-model">
          <span>{deviceOffer.hint}</span>
        </div>
      ) : null}
    </section>
  )
}
