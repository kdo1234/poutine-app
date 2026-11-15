import { deepEqual } from '../domain/deepEqual'
import { isMobileBuild } from '../domain/mobileBuild'
import { safeExternalUrl } from '../domain/safeExternalUrl'
import { formatBytes, formatNumber } from '../domain/appLocale'
import { modelResponseAttribution, modelSwitchDividerText, modelSwitchFromCommandResult } from '../domain/modelResponseLog'
import { isEnterKey } from '../app/keyboardMatch'
import {
  ActionBarPrimitive,
  BranchPickerPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiEvent,
  useAuiState,
  type CreateAppendMessage,
  type PendingAttachment,
  type ThreadMessage,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react'
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown'
import { ChatMarkdownImage, MarkdownCodeBlock } from './assistantChatMarkdown'
import { chatMarkdownUrlTransform, chatObjectLinkLabel } from './assistantChatMarkdownLinks'
import '@assistant-ui/react-markdown/styles/dot.css'
import { ArrowDown, ArrowUp, Brain, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsDown, ChevronsUp, Copy, FilePlus2, FileText, GitBranchPlus, ListTodo, Mic, Pause, Play, Square, Wrench, X } from 'lucide-react'
import { EditActionIcon, RefreshActionIcon } from './ActionIcons'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject, type TouchEvent } from 'react'
import remarkGfm from 'remark-gfm'
import { textFromMessageContent as messageContentParts, untitledChatTitle } from '../domain/chatSearch'
import { slashCommandDefinitions } from '../domain/commands'
import { formatLocalMessageTimestamp } from '../domain/dateDisplay'
import type { SourceRecord, TranscriptTaskSuggestion } from '../domain/types'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { platformRuntimePolicy } from '../app/platformPolicy'
import { isTextEntryElement } from '../platform/mobileKeyboardInsets'
import { isMobileDeviceClass, isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import type { ChatMessageClip } from '../app/chatMessageClip'
import { cx } from '../app/uiText'
import { attachSourceToComposer, chatAttachmentLimitMessage, chatContextWithReference, maxChatAttachments } from '../app/chatAttachControls'
import { platformApi } from '../platform/platformApi'
import { composerImagesWithoutText, confirmEmptyImageText, pageTextReader } from '../app/chatAttachmentResolver'
import { windowSourcePageStore } from '../services/sourcePageWindowPort'
import { ChatAttachButton, ComposerAttachmentChip, MessageAttachmentChip, RejectedAttachmentChips } from './ChatAttachmentControls'
import { useAddComposerFiles, useImageInputNote, useChatDropOverlay, useLongPasteOffer } from './chatAttachmentHooks'
import { withRejectedChip, withoutRejectedChip, type RejectedAttachmentChip } from '../app/chatAttachControls'
import { sourceChipPart } from '../services/chatAttachmentRef'
import { isPoutineId, randomIdText } from '../domain/ids'
import { kindFromObjectReferenceId, linkBareObjectIds, objectReferenceIdFromUrl } from '../domain/objectReferenceLinks'
import { publishAppNotice } from '../app/appNoticeStore'
import { chatSaveFailedNotice } from '../domain/appNotices'
import { chatMessageStoreFor } from '../services/chatMessageStore'
import { ChatReadOnlyBanner } from './ChatReadOnlyBanner'
import { useChatContinue } from '../app/contexts/ChatRuntimeContextHooks'
import { ChatComposer, ChatComposerQueue, ChatReferenceLink, QueuedPromptRow } from './ChatComponents'
import { ChatMessageVirtualList } from './ChatMessageVirtualList'
import { shouldVirtualizeChatMessages } from './chatMessageVirtualListModel'
import { chatScrollMetrics, recordChatScrollDiagnostic } from './chatScrollDiagnostics'
import { ObjectSuggestionList } from './ObjectSuggestionList'
import { ChatLinkedObjectsDrawer, ChatLinkedObjectsForMessage, ChatLinkedObjectsSummary } from './ChatLinkedObjects'
import { isPlaceholderChatTitle } from './assistantChatChromeModel'
import { chatScrollWouldCloseKeyboard, isChatScrolledToBottom, scrollChatElementToBottom } from './AssistantChatScrollModel'
import { useChatFollowBottom } from './useChatFollowBottom'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { scrollBehavior, useMotionPresenceValue } from './motionHooks'
import { ScopedThreadProvider } from './AssistantChatRuntime'
import { useAssistantRuntimeReady } from './assistantRuntimeReady'
import { MenuItem, ProgressIndicator } from './FormAtoms'
import { chatReplyErrorLine, useChatReplyAnnouncement } from '../app/useChatReplyAnnouncement'
import { useAssistantRuntimeContext, useComposerText, useCurrentThreadRemoteId, useCurrentThreadTitle, useThreadIsRunning, useThreadMessages } from './assistantChatRuntimeHooks'
import { useChatMessageWindow } from './useChatMessageWindow'
import type { ChatLinkedObjectsModel } from '../app/chatLinkedObjects'
import type { ChatLinkedObjectItem } from '../app/chatLinkedObjects'
import { emptyChatLinkedObjectsModel } from '../app/chatLinkedObjects'
import type { ObjectReferenceKind } from '../domain/objectReferences'
import {
  loadVaultChatContext,
  loadVaultChatMetadata,
  nextChatId,
  saveVaultChatRepository,
  titleFromRepository,
  loadVaultChatQueue,
  queuedPromptContext,
  queuedPromptContextMetadataKey,
  queuedPromptSendContext,
  saveVaultChatQueue,
  type StoredMessageRepository,
  type VaultChatContext,
  type VaultChatQueue,
  type VaultChatQueuedPrompt,
} from '../services/chatVault'
import { describeElement, recordRuntimeBreadcrumb } from '../services/runtimeDiagnostics'
import { poutineRuntimeLogger } from '../services/logger'
import { enqueueSerialWrite } from '../services/serialWriteQueue'
import { scheduleQueuedPromptAutoSend } from './chatQueueAutoSend'
import { chatTaskDraftReviewFor, chatTaskDraftReviewKey, extractedTaskSuggestions, rememberChatTaskDraftReview, type ChatTaskDraftReview, type ChatTaskDraftReviewScope } from './chatTaskDraftReview'
import { assertMobileMlxMemoryAvailable, mobileMlxAvailableMemoryBytes, mobileMlxModelIdFromContextWindowKey, MobileMlxOutOfMemoryError } from '../services/ai'
import { textFromThreadMessage } from '../app/appHelpers'
import { TextButton } from './TextButton'
import { requestAppCommand } from '../platform/appCommandRequests'
import { commandLabel } from '../app/commandDefinitions'
import { aiErrorAction } from '../services/aiCore'
import { ResultList } from './ResultList'
import { observeResize } from './useListWindow'
import { useComboboxKeys, verticalArrowStep } from './comboboxKeys'
import { requestFrame } from '../platform/animationFrame'
import { errorMessage } from '../domain/errors.ts'
import { sendChatAttachment } from '../app/chatAttachmentAdapter'
import { useChatSourceStore } from '../app/contexts/ChatRuntimeContextHooks'
import { isServerUnreachableMessage } from '../domain/errorText/http'
import { ActionMenu } from './ActionMenu'
import { isTextTruncated } from './textTruncation'
import { matchSlashCommand } from '../domain/lineScan'
import { nowDate, nowMs } from '../domain/dateKeys'

interface AssistantChatProps {
  threadId?: string
  scopeThread?: boolean
  disabled: boolean
  /** Another device's chat: no composer and no control that could write it. Null when this device owns the chat. */
  readOnly?: { deviceName: string } | null
  /** Continue on this device made a copy: the panel opens it. Without it the open thread switches to the copy. */
  onContinued?: (newId: string) => void
  recording: boolean
  transcribing: boolean
  /** The composer's dictation readout from the owner (`useTranscription().composerDictation`). */
  dictationReadout?: ReactNode
  onToggleRecording: () => void
  onSubmitDuringDictation: () => void
  transcribedText: string
  onTranscribedTextConsumed: () => void
  sendAfterTranscript: boolean
  onSendAfterTranscript: () => void
  contextControls?: ReactNode
  slashModelOptions?: Array<{ key: string; label: string }>
  /** Applies a picked model to this chat at once; no message is sent. */
  onChooseSlashModel?: (key: string) => void
  chatContextState?: VaultChatContext
  /** The app model in use now: a prompt queued while the chat pins no model keeps it (FR49). */
  queueModel?: VaultChatContext['model']
  contextWindowKey?: string
  onChatContextStateChange?: (context: VaultChatContext | undefined) => void
  /** Creates the drafts' tasks; a rejection keeps the drafts on offer. */
  onCreateTaskSuggestions?: (suggestions: TranscriptTaskSuggestion[]) => void | Promise<void>
  onCreateNoteFromMessage?: (clip: ChatMessageClip) => void
  onCreateTaskFromMessage?: (clip: ChatMessageClip) => void
  onCreateTaskWithNoteFromMessage?: (clip: ChatMessageClip) => void
  linkedObjects?: ChatLinkedObjectsModel
  linkedObjectsVisible?: boolean
  onCloseLinkedObjects?: () => void
  onOpenLinkedObject?: (reference: { kind: ObjectReferenceKind; id: string }) => void
  onOpenLinkedObjectContextMenu?: (event: MouseEvent<HTMLButtonElement>, item: ChatLinkedObjectItem) => void
  onUpdateLinkedObjectText?: (item: ChatLinkedObjectItem, text: string) => void | Promise<void>
  scrollToMessageId?: string
  onScrolledToMessage?: (messageId: string) => void
}

interface AssistantRuntimeChatProps extends AssistantChatProps {
  promptHistory: string[]
}

type MessageClipContextMenuState = {
  x: number
  y: number
  text: string
} | null

/** True on a chat another device started: the message action bar hides Edit, Regenerate and Append to composer. */
const ChatReadOnlyContext = createContext(false)
const ChatComposerAppendContext = createContext<((text: string) => void) | null>(null)
const ChatTaskSuggestionActionsContext = createContext<((suggestions: TranscriptTaskSuggestion[]) => void | Promise<void>) | null>(null)
const ChatMessageClipActionsContext = createContext<Pick<AssistantChatProps, 'onCreateNoteFromMessage' | 'onCreateTaskFromMessage' | 'onCreateTaskWithNoteFromMessage'> | null>(null)
const ChatLinkedObjectsContext = createContext<{
  model: ChatLinkedObjectsModel
  visible: boolean
  onOpenObject?: (reference: { kind: ObjectReferenceKind; id: string }) => void
  onOpenContextMenu?: (event: MouseEvent<HTMLButtonElement>, item: ChatLinkedObjectItem) => void
  onUpdateText?: (item: ChatLinkedObjectItem, text: string) => void | Promise<void>
}>({ model: emptyChatLinkedObjectsModel, visible: false })
const recordHoldThresholdMs = 350
const defaultChatQueue: VaultChatQueue = { dequeueEnabled: true, items: [] }
const mobileMlxMemoryPollMs = import.meta.env.MODE === 'test' ? 50 : 7_000
const contextWindowFullMessage = 'This chat has filled the current model’s context window. Start a new chat, delete older messages, or switch to a model with a larger context window.'
const autosavedChatSignatures = new Map<string, string>()
let nextComposerInstanceId = 0
type LowMemoryQueuePauseState = { memory: Record<string, unknown>; queueKey: string }

function useChatComposerAppend() {
  const append = useContext(ChatComposerAppendContext)
  if (!append) throw new Error('Chat composer append context is not mounted.')
  return append
}

function useChatTaskSuggestionActions() {
  return useContext(ChatTaskSuggestionActionsContext)
}

function branchThreadTitle(title: string) {
  return `Branch · ${title.trim() || untitledChatTitle}`
}

function scrollChatToBottom() {
  const schedule = requestFrame
  schedule(() => {
    const messages = document.querySelector<HTMLElement>('.messages')
    if (!messages) return
    if (typeof messages.scrollTo === 'function') {
      messages.scrollTo({ top: messages.scrollHeight, behavior: scrollBehavior() })
    } else {
      messages.scrollTop = messages.scrollHeight
    }
  })
}

function branchRepositoryAtMessage(repository: StoredMessageRepository, messageId: string): StoredMessageRepository {
  const itemsById = new Map(repository.messages.map((item) => [item.message.id, item]))
  const branch: StoredMessageRepository['messages'] = []
  let current = itemsById.get(messageId)

  while (current) {
    branch.unshift(current)
    current = current.parentId ? itemsById.get(current.parentId) : undefined
  }

  if (branch.length === 0) throw new Error('Message not found')
  const branchIds = new Set(branch.map((item) => item.message.id))
  return {
    headId: messageId,
    messages: branch.map((item) => ({
      ...item,
      parentId: item.parentId && branchIds.has(item.parentId) ? item.parentId : null,
    })),
  }
}

function autosaveChatTitle(title: string | undefined, repository: StoredMessageRepository) {
  return isPlaceholderChatTitle(title) ? titleFromRepository(repository) : title?.trim() ?? titleFromRepository(repository)
}

function ComposerSync({
  text,
  onConsumed,
  sendAfterSync,
  onSendAfterSync,
  queue,
  onQueueChange,
  chatContextState,
  queueModel,
}: {
  text: string
  onConsumed: () => void
  sendAfterSync: boolean
  onSendAfterSync: () => void
  queue: VaultChatQueue
  onQueueChange: (nextQueue: VaultChatQueue | ((current: VaultChatQueue) => VaultChatQueue)) => void
  chatContextState?: VaultChatContext
  queueModel?: VaultChatContext['model']
}) {
  const aui = useAui()
  const isRunning = useThreadIsRunning()
  const consumedTextRef = useRef('')

  useEffect(() => {
    if (!text) {
      consumedTextRef.current = ''
      return
    }
    if (consumedTextRef.current === text) return
    consumedTextRef.current = text
    if (text) {
      const currentText = aui.composer().getState().text.trimEnd()
      const nextText = [currentText, text.trim()].filter(Boolean).join(' ')
      aui.composer().setText(nextText)
      onConsumed()
      if (sendAfterSync) {
        if (isRunning || queue.items.length > 0 || !queue.dequeueEnabled) {
          const queuedText = nextText.trim()
          if (queuedText) {
            onQueueChange((current) => ({
              ...current,
              items: [...current.items, {
                id: `queued_prompt_${nowMs()}_transcript`,
                text: queuedText,
                ...queuedPromptContext(chatContextState, queueModel),
                createdAt: nowDate().toISOString(),
              }],
            }))
          }
          void aui.composer().reset()
          onSendAfterSync()
          return
        }
        const schedule = requestFrame
        schedule(() => {
          const nextText = aui.composer().getState().text.trim()
          if (!nextText) {
            onSendAfterSync()
            return
          }
          aui.composer().send()
          onSendAfterSync()
        })
      }
    }
  }, [aui, chatContextState, queueModel, isRunning, onConsumed, onQueueChange, onSendAfterSync, queue.dequeueEnabled, queue.items.length, sendAfterSync, text])

  return null
}

function messageText(content: readonly unknown[], separator = '\n') {
  return messageContentParts(content).join(separator).trim()
}

function isEmptyAssistantMessage(message: Pick<ThreadMessage, 'role' | 'content'>) {
  return message.role === 'assistant' && messageText(message.content).trim() === ''
}

function appendMessageFromQueuedPrompt(prompt: VaultChatQueuedPrompt): CreateAppendMessage {
  const sendContext = queuedPromptSendContext(prompt)
  return {
    role: 'user',
    content: prompt.text ? [{ type: 'text', text: prompt.text }] : [],
    attachments: prompt.attachments ?? [],
    metadata: {
      custom: sendContext ? { [queuedPromptContextMetadataKey]: sendContext } : {},
    },
  }
}

function ThreadMessage() {
  const aui = useAui()
  const { vaultPath } = useAssistantRuntimeContext()
  const clipActions = useContext(ChatMessageClipActionsContext)
  const linkedObjects = useContext(ChatLinkedObjectsContext)
  const appendToComposer = useChatComposerAppend()
  const readOnly = useContext(ChatReadOnlyContext)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [clipMenu, setClipMenu] = useState<MessageClipContextMenuState>(null)
  const clipMenuPresence = useMotionPresenceValue(clipMenu)
  const [showReasoningSummary, setShowReasoningSummary] = useState(false)
  const role = useAuiState((state) => state.message.role)
  const messageId = useAuiState((state) => state.message.id)
  const content = useAuiState((state) => state.message.content)
  const isEditing = useAuiState((state) => state.message.composer.isEditing)
  const createdAt = useAuiState((state) => state.message.createdAt)
  const modelResponse = useAuiState((state) => state.message.metadata.custom?.model_response)
  const commandResult = useAuiState((state) => state.message.metadata.custom?.command_result)
  const modelSwitch = modelSwitchFromCommandResult(commandResult)
  const taskExtraction = useAuiState((state) => state.message.metadata.custom?.task_extraction)
  const taskDraftReview = useAuiState((state) => state.message.metadata.custom?.[chatTaskDraftReviewKey])
  const isRunning = useThreadIsRunning()
  const messageError = useAuiState((state) => {
    const status = state.message.status
    if (status?.type !== 'incomplete' || status.reason !== 'error') return ''
    return typeof status.error === 'string' && status.error.trim() ? status.error.trim() : 'The assistant run failed.'
  })
  const errorAction = useAuiState((state) => aiErrorAction(state.message.metadata.custom?.error_action))
  const reasoningSummary = useAuiState((state) => {
    const value = state.message.metadata.custom?.reasoning_summary
    return typeof value === 'string' && value.trim() ? value.trim() : ''
  })
  const currentThreadTitle = useCurrentThreadTitle()
  const remoteId = useCurrentThreadRemoteId()
  const text = messageText(content)

  useEffect(() => {
    if (!clipMenu) return undefined
    // Outside clicks close it here; Escape (only Escape, KF8) through AnchoredPopover's onDismiss.
    const close = () => setClipMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [clipMenu])

  function selectedMessageText() {
    const root = rootRef.current
    const selection = window.getSelection()
    if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return ''
    const range = selection.getRangeAt(0)
    const common = range.commonAncestorContainer
    const selectedInsideMessage = root.contains(common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement)
      || root.contains(range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement)
      || root.contains(range.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer : range.endContainer.parentElement)
    return selectedInsideMessage ? selection.toString().trim() : ''
  }

  function clipText() {
    return selectedMessageText() || text.trim()
  }

  function createClip(kind: 'note' | 'task' | 'task-note', rawText = clipText()) {
    const trimmed = rawText.trim()
    if (!trimmed || !remoteId || !messageId) return
    const clip = { chatId: remoteId, messageId, text: trimmed }
    if (kind === 'note') clipActions?.onCreateNoteFromMessage?.(clip)
    else if (kind === 'task') clipActions?.onCreateTaskFromMessage?.(clip)
    else clipActions?.onCreateTaskWithNoteFromMessage?.(clip)
    setClipMenu(null)
  }

  function openClipContextMenu(event: MouseEvent) {
    const selected = selectedMessageText()
    if (!selected) return
    event.preventDefault()
    event.stopPropagation()
    setClipMenu({ x: event.clientX, y: event.clientY, text: selected })
  }

  async function branchChat() {
    const exported = aui.thread().export()
    // The file whole, not the loaded page: a long chat keeps every message (lens-risk 1.7).
    const full = isPoutineId(remoteId ?? '', 'chat') ? await chatMessageStoreFor(vaultPath).fullRepository(remoteId ?? '') : exported
    const branchedRepository = branchRepositoryAtMessage({ ...full, headId: exported.headId ?? full.headId }, messageId)
    const branchId = nextChatId()
    const title = branchThreadTitle(currentThreadTitle || titleFromRepository(exported))
    await saveVaultChatRepository(vaultPath, branchId, branchedRepository, title)
    await aui.threads().reload()
    aui.threads().switchToThread(branchId)
    scrollChatToBottom()
  }

  function appendMessageToComposer() {
    if (!text) return
    appendToComposer(text)
  }

  if (role === 'assistant' && content.length === 0 && !messageError) {
    if (!isRunning) return null
    return (
      <div className="chat-message-row">
        <AssistantWorkingTimer messageId={messageId} />
      </div>
    )
  }

  const messageLinkedObjects = linkedObjects.visible ? linkedObjects.model.byMessageId[messageId] ?? [] : []

  return (
    <div className={`chat-message-row${messageLinkedObjects.length > 0 ? ' has-linked-objects' : ''}`}>
      <MessagePrimitive.Root ref={rootRef} className={`message ${role}`} data-message-role={role} data-message-id={messageId} onContextMenu={openClipContextMenu}>
        <MessagePrimitive.Attachments components={{ Attachment: MessageAttachmentChip }} />
        {!isEditing && modelSwitch ? (
          <p className="chat-model-switch" role="separator">{modelSwitchDividerText(modelSwitch)}</p>
        ) : null}
        {isEditing ? (
          <MessageEditComposer />
        ) : (
          <MessagePrimitive.Content
            components={{
              Text: MarkdownText,
              tools: { Fallback: ToolCallFallback },
            }}
          />
        )}
        {!isEditing && role === 'assistant' && showReasoningSummary && reasoningSummary ? (
          <section className="message-reasoning-summary" aria-label="Reasoning summary">
            {reasoningSummary}
          </section>
        ) : null}
        {!isEditing && role === 'assistant' ? <ChatExtractedTaskDrafts key={messageId} value={taskExtraction} savedReview={taskDraftReview} scope={{ vaultPath, chatId: isPoutineId(remoteId ?? '', 'chat') ? remoteId : undefined, messageId }} /> : null}
        <MessagePrimitive.Error>
          <p className="message-error" role="alert">{chatReplyErrorLine(messageError, text)}</p>
          {errorAction ? <TextButton variant="subtle" onClick={() => requestAppCommand({ id: errorAction, chatId: remoteId ?? undefined })}>{commandLabel(errorAction)}</TextButton> : null}
        </MessagePrimitive.Error>
        {isEditing ? null : (
          <>
            <BranchPickerPrimitive.Root className="message-branches" hideWhenSingleBranch>
              <BranchPickerPrimitive.Previous className="button-base button-icon-inline" title="Previous branch">
                <ChevronLeft data-directional size={14} />
              </BranchPickerPrimitive.Previous>
              <BranchPickerPrimitive.Number />/<BranchPickerPrimitive.Count />
              <BranchPickerPrimitive.Next className="button-base button-icon-inline" title="Next branch">
                <ChevronRight data-directional size={14} />
              </BranchPickerPrimitive.Next>
            </BranchPickerPrimitive.Root>
            <ActionBarPrimitive.Root className="message-actions" autohide="never" autohideFloat="never">
              <span className="message-timestamp">{formatMessageTimestamp(createdAt)}</span>
              {role === 'assistant' ? <ResponseDurationSummary value={modelResponse} failed={Boolean(messageError)} /> : null}
              {readOnly ? null : <button type="button" className="button-base button-icon-inline" disabled={!text} aria-label="Append message to composer" data-tooltip="Append message to composer" onClick={appendMessageToComposer}>
                <ArrowDown size={14} />
              </button>}
              <button type="button" className="button-base button-icon-inline" disabled={!text || !clipActions?.onCreateNoteFromMessage} aria-label="Create note from message" data-tooltip="Create note from selected text" onClick={() => createClip('note')}>
                <FileText size={14} />
              </button>
              <button type="button" className="button-base button-icon-inline" disabled={!text || !clipActions?.onCreateTaskFromMessage} aria-label="Create task from message" data-tooltip="Create task from selected text" onClick={() => createClip('task')}>
                <ListTodo size={14} />
              </button>
              <button type="button" className="button-base button-icon-inline" disabled={!text || !clipActions?.onCreateTaskWithNoteFromMessage} aria-label="Create task with note from message" data-tooltip="Create task and note from selected text" onClick={() => createClip('task-note')}>
                <FilePlus2 size={14} />
              </button>
              {role === 'assistant' ? (
                <>
                  <button type="button" className="button-base button-icon-inline" aria-label="Branch from here" data-tooltip="Branch from here" onClick={() => void branchChat()}>
                    <GitBranchPlus size={14} />
                  </button>
                  {reasoningSummary ? (
                    <button
                      type="button"
                      className={cx('button-base button-icon-inline', showReasoningSummary && 'button-selected')}
                      aria-expanded={showReasoningSummary}
                      aria-label={showReasoningSummary ? 'Hide reasoning summary' : 'Show reasoning summary'}
                      data-tooltip={showReasoningSummary ? 'Hide reasoning summary' : 'Show reasoning summary'}
                      onClick={() => setShowReasoningSummary((current) => !current)}
                    >
                      <Brain size={14} />
                    </button>
                  ) : null}
                </>
              ) : null}
              <CopyMessageButton />
              {readOnly ? null : (
                <ActionBarPrimitive.Edit className="button-base button-icon-inline" title="Edit message">
                  <EditActionIcon size={14} />
                </ActionBarPrimitive.Edit>
              )}
              {role === 'assistant' && !readOnly ? (
                <ActionBarPrimitive.Reload className="button-base button-icon-inline" title="Regenerate response">
                  <RefreshActionIcon size={14} />
                </ActionBarPrimitive.Reload>
              ) : null}
            </ActionBarPrimitive.Root>
            {clipMenuPresence.present ? (
              <ActionMenu
                className="chat-context-menu"
                anchorRect={anchoredPointRect(clipMenuPresence.present.x, clipMenuPresence.present.y)}
                placement="bottom-start"
                offset={0}
                motionState={clipMenuPresence.state}
                onDismiss={() => setClipMenu(null)}
                dismissOnOutsidePointer={false}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
              >
                <MenuItem disabled={!clipActions?.onCreateNoteFromMessage} onClick={() => createClip('note', clipMenuPresence.present!.text)}>
                  Create note
                </MenuItem>
                <MenuItem disabled={!clipActions?.onCreateTaskFromMessage} onClick={() => createClip('task', clipMenuPresence.present!.text)}>
                  Create task
                </MenuItem>
                <MenuItem disabled={!clipActions?.onCreateTaskWithNoteFromMessage} onClick={() => createClip('task-note', clipMenuPresence.present!.text)}>
                  Create task with note
                </MenuItem>
              </ActionMenu>
            ) : null}
          </>
        )}
      </MessagePrimitive.Root>
      <ChatLinkedObjectsForMessage
        items={messageLinkedObjects}
        onOpenObject={(reference) => linkedObjects.onOpenObject?.(reference)}
        onOpenContextMenu={linkedObjects.onOpenContextMenu}
        onUpdateText={linkedObjects.onUpdateText}
      />
    </div>
  )
}

/**
 * An assistant message's extracted task drafts. What the user did with them (edits, created
 * and removed drafts, a dismissal) is the chat's state, saved in the message
 * (chatTaskDraftReview.ts), so a remount or a reopened chat never offers a created draft
 * again. A draft leaves the list only once its task was created.
 */
function ChatExtractedTaskDrafts({ value, savedReview, scope }: { value: unknown; savedReview: unknown; scope: ChatTaskDraftReviewScope }) {
  const createTasks = useChatTaskSuggestionActions()
  const initialSuggestions = useMemo(() => extractedTaskSuggestions(value), [value])
  const [review, setReview] = useState(() => chatTaskDraftReviewFor(scope, savedReview, initialSuggestions))
  const reviewRef = useRef(review)
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)

  if (review.dismissed || initialSuggestions.length === 0) return null
  const { suggestions } = review

  function updateReview(next: ChatTaskDraftReview) {
    reviewRef.current = next
    setReview(next)
    void rememberChatTaskDraftReview(scope, next)
  }

  function updateSuggestion(index: number, suggestion: TranscriptTaskSuggestion) {
    const current = reviewRef.current
    updateReview({ ...current, suggestions: current.suggestions.map((item, itemIndex) => itemIndex === index ? suggestion : item) })
  }

  function removeSuggestionItem(item: TranscriptTaskSuggestion) {
    const current = reviewRef.current
    updateReview({ ...current, suggestions: current.suggestions.filter((candidate) => candidate !== item) })
  }

  function removeSuggestion(index: number) {
    const item = reviewRef.current.suggestions[index]
    if (item) removeSuggestionItem(item)
  }

  /** Creates one draft's task; the draft stays (with the error shown) when the create fails. */
  async function createOne(item: TranscriptTaskSuggestion) {
    if (!createTasks) return false
    try {
      await createTasks([item])
    } catch (error) {
      setCreateError(error instanceof Error && error.message ? error.message : 'The task could not be created.')
      return false
    }
    removeSuggestionItem(item)
    return true
  }

  async function createSuggestion(index: number) {
    const item = reviewRef.current.suggestions[index]
    if (!item || creating) return
    setCreateError('')
    setCreating(true)
    try {
      await createOne(item)
    } finally {
      setCreating(false)
    }
  }

  async function createAll() {
    if (creating) return
    setCreateError('')
    setCreating(true)
    try {
      for (const item of [...reviewRef.current.suggestions]) {
        if (!item.title.trim()) continue
        if (!await createOne(item)) return
      }
      dismiss()
    } finally {
      setCreating(false)
    }
  }

  function dismiss() {
    updateReview({ ...reviewRef.current, dismissed: true })
  }

  return (
    <section className="chat-extracted-tasks" aria-label="Extracted task drafts">
      <div className="chat-extracted-tasks-header">
        <span>Task drafts</span>
        <TextButton disabled={!createTasks || suggestions.length === 0 || creating} onClick={() => { void createAll() }}>Create all</TextButton>
        <TextButton onClick={dismiss}>Dismiss</TextButton>
      </div>
      {createError ? <p className="chat-message-error" role="alert">{createError}</p> : null}
      <ObjectSuggestionList
        suggestions={suggestions}
        disabled={!createTasks || creating}
        onChange={updateSuggestion}
        onCreate={(index) => { void createSuggestion(index) }}
        onRemove={removeSuggestion}
      />
    </section>
  )
}

function QueuedPromptTextButton({ prompt, onEdit }: { prompt: VaultChatQueuedPrompt; onEdit: () => void }) {
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const longPressRef = useRef<number | null>(null)
  const [showFullText, setShowFullText] = useState(false)
  const [isTruncated, setIsTruncated] = useState(false)
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | undefined>()

  const updateTruncation = useCallback(() => {
    const element = buttonRef.current
    if (!element) return false
    const textElement = element.querySelector<HTMLElement>('.prompt-queue-text-value')
    const truncated = isTextTruncated(textElement)
    setIsTruncated(truncated)
    return truncated
  }, [])

  function showIfTruncated() {
    const element = buttonRef.current
    if (!updateTruncation() || !element) return
    const wrapper = element.closest<HTMLElement>('.prompt-queue-text-wrap')
    const shell = element.closest<HTMLElement>('.assistant-composer-shell')
    const composer = shell?.querySelector<HTMLElement>('.composer')
    const anchor = composer ?? shell
    if (wrapper && anchor) {
      const wrapperRect = wrapper.getBoundingClientRect()
      const anchorRect = anchor.getBoundingClientRect()
      setPopoverStyle({
        left: anchorRect.left - wrapperRect.left,
        width: anchorRect.width,
      })
    } else {
      setPopoverStyle(undefined)
    }
    setShowFullText(true)
  }

  function clearLongPress() {
    if (longPressRef.current !== null) window.clearTimeout(longPressRef.current)
    longPressRef.current = null
  }

  return (
    <span
      className="prompt-queue-text-wrap"
      onMouseEnter={showIfTruncated}
      onMouseLeave={() => setShowFullText(false)}
      onFocus={showIfTruncated}
      onBlur={() => setShowFullText(false)}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse') return
        clearLongPress()
        longPressRef.current = window.setTimeout(showIfTruncated, 450)
      }}
      onPointerUp={clearLongPress}
      onPointerCancel={clearLongPress}
    >
      <TextButton ref={buttonRef} className="prompt-queue-text" unwrappedChildren onClick={onEdit}>
        <span className="prompt-queue-text-value">{prompt.text}</span>
        {prompt.attachments?.length ? <small>{prompt.attachments.length} {prompt.attachments.length === 1 ? 'attachment' : 'attachments'}</small> : null}
      </TextButton>
      {showFullText && isTruncated ? (
        <span className="prompt-queue-full-text-popover" role="tooltip" style={popoverStyle}>
          {prompt.text}
        </span>
      ) : null}
    </span>
  )
}

function MessageEditComposer() {
  return (
    <ComposerPrimitive.Root className="message-edit-composer">
      <ComposerPrimitive.Input aria-label="Edit message text" submitOnEnter autoFocus />
      <div className="message-edit-actions">
        <ComposerPrimitive.Cancel asChild>
          <button type="button" className="button-base button-icon-inline button-x" aria-label="Cancel edit" data-tooltip="Cancel edit">
            <X />
          </button>
        </ComposerPrimitive.Cancel>
        <ComposerPrimitive.Send className="button-base button-icon-inline" aria-label="Save edit" title="Save edit">
          <ArrowUp size={14} />
        </ComposerPrimitive.Send>
      </div>
    </ComposerPrimitive.Root>
  )
}

function formatMessageTimestamp(value: Date) {
  return formatLocalMessageTimestamp(value)
}

function numericRecordField(value: unknown, key: string) {
  if (!value || typeof value !== 'object') return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'number' && Number.isFinite(field) ? field : undefined
}

function recordField(value: unknown, key: string) {
  if (!value || typeof value !== 'object') return undefined
  return (value as Record<string, unknown>)[key]
}

function contextWindowFromModelResponse(value: unknown): Record<string, unknown> | undefined {
  const metadata = recordField(value, 'context_window')
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : undefined
}

function modelResponseReportsContextFull(value: unknown) {
  const metadata = contextWindowFromModelResponse(value)
  return Boolean(metadata?.contextExhausted || metadata?.contextTooLarge || metadata?.reportedOverflow)
}

function formatDurationMs(value?: number) {
  if (value === undefined) return ''
  if (value < 1000) return `${Math.max(1, Math.round(value))}ms`
  return `${formatNumber(value / 1000, value < 10_000 ? 1 : 0)}s`
}

function responseDurationMs(value: unknown) {
  const latency = numericRecordField(value, 'latency_ms')
  if (latency !== undefined && latency > 0) return latency
  const parts = [
    numericRecordField(value, 'load_duration_ms'),
    numericRecordField(value, 'prompt_eval_duration_ms'),
    numericRecordField(value, 'eval_duration_ms'),
  ].filter((part): part is number => part !== undefined && part > 0)
  return parts.length > 0 ? parts.reduce((total, part) => total + part, 0) : undefined
}

function timingDetails(value: unknown) {
  const load = numericRecordField(value, 'load_duration_ms')
  const prompt = numericRecordField(value, 'prompt_eval_duration_ms')
  const generation = numericRecordField(value, 'eval_duration_ms')
  const parts = [
    load !== undefined ? `load ${formatDurationMs(load)}` : '',
    prompt !== undefined ? `prompt ${formatDurationMs(prompt)}` : '',
    generation !== undefined ? `gen ${formatDurationMs(generation)}` : '',
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/** The reply footer's "<harness · model> · duration", muted; a failed reply has no duration. */
function ResponseDurationSummary({ value, failed }: { value: unknown; failed: boolean }) {
  const attribution = modelResponseAttribution(value)
  const duration = failed ? undefined : responseDurationMs(value)
  if (!attribution && duration === undefined) return null
  const formatted = duration === undefined ? '' : formatDurationMs(duration)
  const details = timingDetails(value)
  return (
    <span
      className="message-timing"
      {...(formatted ? { 'aria-label': `${attribution ? `${attribution}, ` : ''}response time ${formatted}`, 'data-tooltip': `Response time ${formatted}${details ? ` · ${details}` : ''}` } : {})}
    >
      {attribution ? <span className="message-attribution">{' · '}{attribution}</span> : null}
      {formatted ? <>{' · '}{formatted}</> : null}
    </span>
  )
}

function textFromAnchorChildren(children: ComponentPropsWithoutRef<'a'>['children']) {
  if (typeof children === 'string') return children
  if (Array.isArray(children)) return children.map((child) => typeof child === 'string' ? child : '').join('')
  return ''
}

function ObjectReferenceLink({ href, children, ...props }: ComponentPropsWithoutRef<'a'>) {
  const aui = useAui()
  const { onOpenObjectReference, objectReferenceLabel } = useAssistantRuntimeContext()
  const objectId = objectReferenceIdFromUrl(href ?? '')
  const kind = objectId ? kindFromObjectReferenceId(objectId) : null
  const runtimeChatLabel = useAuiState((state) => {
    if (kind !== 'chat') return ''
    const threadListItem = state.threadListItem
    const threadItems = state.threads?.threadItems ?? []
    const thread = [
      threadListItem,
      ...threadItems,
    ].find((item) => item && (item.remoteId === objectId || item.id === objectId))
    return thread?.title?.trim() ?? ''
  })
  if (!objectId || !kind) return <a href={safeExternalUrl(href) ?? undefined} {...props}>{children}</a>
  const id = objectId
  const childText = textFromAnchorChildren(children).trim()
  const resolvedLabel = objectReferenceLabel?.(id)
  // An authored link label (not the id) stays. A bare id, or a link whose text is the id, takes the live title.
  const label = childText && childText !== id
    ? childText
    : chatObjectLinkLabel(id, childText, resolvedLabel, runtimeChatLabel)
  return (
    <ChatReferenceLink
      id={id}
      label={label}
      onOpen={(nextId, mode) => {
        if (kindFromObjectReferenceId(nextId) === 'chat') void aui.threads().switchToThread(nextId)
        onOpenObjectReference?.(nextId, mode)
      }}
    />
  )
}

function MarkdownText() {
  const { objectReferenceExists } = useAssistantRuntimeContext()
  return (
    <MarkdownTextPrimitive
      className="markdown-text aui-md"
      containerProps={{ dir: 'auto' }}
      remarkPlugins={[remarkGfm]}
      smooth={false}
      preprocess={(text) => linkBareObjectIds(text, objectReferenceExists)}
      urlTransform={chatMarkdownUrlTransform}
      components={{ a: ObjectReferenceLink, img: ChatMarkdownImage, pre: MarkdownCodeBlock }}
    />
  )
}

function formatElapsed(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return minutes > 0 ? `${minutes}m ${remainingSeconds}s` : `${remainingSeconds}s`
}

function AssistantWorkingMessage({ hidden }: { hidden?: boolean }) {
  const isRunning = useThreadIsRunning()
  if (!isRunning || hidden) return null
  return <AssistantWorkingTimer />
}

/**
 * The working line under a running reply (A11-5): its status region says only "Working on
 * response", once; the elapsed time sits outside it (aria-hidden), so a screen reader is not
 * told the time every second.
 */
export function AssistantWorkingTimer({ messageId }: { messageId?: string }) {
  const [startedAt] = useState(() => nowMs())
  const [now, setNow] = useState(startedAt)
  useEffect(() => {
    const interval = window.setInterval(() => {
      setNow(nowMs())
    }, 1000)

    return () => window.clearInterval(interval)
  }, [])

  const elapsedSeconds = Math.floor((now - startedAt) / 1000)
  return (
    <article className="message assistant working-message motion-status-enter" data-message-role="assistant" data-message-id={messageId}>
      <span role="status" aria-live="polite">Working on response</span>
      {elapsedSeconds > 3 ? <span aria-hidden="true">—</span> : null}
      {elapsedSeconds > 3 ? <span aria-hidden="true">{formatElapsed(elapsedSeconds)}</span> : null}
    </article>
  )
}

function fallbackCopy(text: string) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  document.execCommand('copy')
  document.body.removeChild(textarea)
}

function CopyMessageButton() {
  const text = useAuiState((state) => messageText(state.message.content))
  const [copied, setCopied] = useState(false)

  async function copyMessage() {
    if (!text) return
    try {
      await navigator.clipboard?.writeText(text)
    } catch {
      fallbackCopy(text)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1200)
  }

  return (
    <button type="button" className={cx('button-base button-icon-inline', copied && 'button-selected')} disabled={!text} aria-label={copied ? 'Copied' : 'Copy message'} data-copied={copied || undefined} data-tooltip={copied ? 'Copied' : 'Copy message'} onClick={() => void copyMessage()}>
      <Copy size={14} />
    </button>
  )
}

function ToolCallFallback({ toolName, args, result, status }: ToolCallMessagePartProps) {
  return (
    <section className="tool-call">
      <div>
        <Wrench size={14} />
        <strong>{toolName}</strong>
        <span>{status.type}</span>
      </div>
      <pre>{JSON.stringify(result ?? args, null, 2)}</pre>
    </section>
  )
}


function isScrolledToTop(element: HTMLElement) {
  return element.scrollTop <= 2
}

function scrollChatElementTo(element: HTMLElement, top: number, behavior: ScrollBehavior = 'smooth', reason = 'unknown') {
  if (chatScrollWouldCloseKeyboard()) {
    recordChatScrollDiagnostic('programmatic_scroll_to_skipped', {
      reason,
      skipReason: 'text_entry_focused',
      targetTop: Math.round(top),
      behavior,
      activeElementTag: document.activeElement instanceof HTMLElement ? document.activeElement.tagName.toLowerCase() : null,
      activeInputKind: document.activeElement instanceof HTMLElement ? document.activeElement.dataset.inputKind : undefined,
      metrics: chatScrollMetrics(element),
    }, { throttleMs: 250, key: `programmatic_scroll_to_skipped:${reason}` })
    return
  }
  recordChatScrollDiagnostic('programmatic_scroll_to', {
    reason,
    targetTop: Math.round(top),
    behavior,
    before: chatScrollMetrics(element),
  })
  if (typeof element.scrollTo === 'function') {
    element.scrollTo({ top, behavior })
    recordChatScrollDiagnostic('programmatic_scroll_to_after_scrollTo', {
      reason,
      targetTop: Math.round(top),
      behavior,
      after: chatScrollMetrics(element),
    })
    return
  }
  element.scrollTop = top
  recordChatScrollDiagnostic('programmatic_scroll_to_after_assign', {
    reason,
    targetTop: Math.round(top),
    behavior,
    after: chatScrollMetrics(element),
  })
}

function diagnosticForElement(element: EventTarget | Element | null | undefined) {
  return describeElement(element, 'chat')
}

function preserveFocusedComposerPointer(event: PointerEvent<HTMLElement>) {
  if (!isTextEntryElement(document.activeElement)) return
  event.preventDefault()
}

function useInitialChatScrollToLatest(scrollRef: RefObject<HTMLDivElement | null>, threadId: string | undefined, messages: readonly ThreadMessage[]) {
  const latestMessageId = messages.at(-1)?.id ?? ''
  const anchorRef = useRef({ threadSignature: '', didInitialScroll: false, userInteracted: false })

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined
    const markUserInteracted = () => {
      anchorRef.current.userInteracted = true
    }
    element.addEventListener('wheel', markUserInteracted, { passive: true })
    element.addEventListener('touchstart', markUserInteracted, { passive: true })
    element.addEventListener('pointerdown', markUserInteracted, { passive: true })
    element.addEventListener('keydown', markUserInteracted)
    return () => {
      element.removeEventListener('wheel', markUserInteracted)
      element.removeEventListener('touchstart', markUserInteracted)
      element.removeEventListener('pointerdown', markUserInteracted)
      element.removeEventListener('keydown', markUserInteracted)
    }
  }, [scrollRef])

  useEffect(() => {
    if (!latestMessageId) return undefined
    const threadSignature = threadId ?? 'current'
    if (anchorRef.current.threadSignature !== threadSignature) {
      anchorRef.current = { threadSignature, didInitialScroll: false, userInteracted: false }
    }
    if (anchorRef.current.didInitialScroll) return undefined
    if (anchorRef.current.userInteracted) return undefined

    let cancelled = false
    const scroll = () => {
      if (cancelled) return
      const element = scrollRef.current
      if (!element) return
      scrollChatElementToBottom(element, 'auto', 'initial_chat_scroll_to_latest')
      anchorRef.current.didInitialScroll = true
    }
    const scheduleFrame = requestFrame
    window.queueMicrotask(scroll)
    scheduleFrame(() => {
      scroll()
      scheduleFrame(scroll)
    })

    return () => {
      cancelled = true
    }
  }, [latestMessageId, messages.length, scrollRef, threadId])
}

function useChatScrollControls(scrollRef: RefObject<HTMLDivElement | null>) {
  const [state, setState] = useState({ showTop: false, showBottom: false, hasOverflow: false, sentCount: 0 })

  const updateVisibility = useCallback(() => {
    const element = scrollRef.current
    const hasOverflow = Boolean(element && element.scrollHeight > element.clientHeight + 1)
    const next = {
      showTop: Boolean(element && hasOverflow && !isScrolledToTop(element)),
      showBottom: Boolean(element && hasOverflow && !isChatScrolledToBottom(element)),
      hasOverflow,
      sentCount: element?.querySelectorAll('[data-message-role="user"]').length ?? 0,
    }
    setState((current) => (
      current.showTop === next.showTop
      && current.showBottom === next.showBottom
      && current.hasOverflow === next.hasOverflow
      && current.sentCount === next.sentCount
        ? current
        : next
    ))
  }, [scrollRef])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined

    element.addEventListener('scroll', updateVisibility, { passive: true })
    const stopResize = observeResize([element], updateVisibility)
    const mutationObserver = new MutationObserver(updateVisibility)
    mutationObserver.observe(element, { childList: true, subtree: true })
    requestAnimationFrame(updateVisibility)

    return () => {
      element.removeEventListener('scroll', updateVisibility)
      stopResize()
      mutationObserver.disconnect()
    }
  }, [scrollRef, updateVisibility])

  const scrollTo = useCallback((position: 'top' | 'bottom') => {
    const element = scrollRef.current
    if (!element) return
    const top = position === 'top' ? 0 : element.scrollHeight
    scrollChatElementTo(element, top, 'smooth', `scroll_button_${position}`)
    requestAnimationFrame(updateVisibility)
  }, [scrollRef, updateVisibility])

  const scrollToSentMessage = useCallback((direction: 'previous' | 'next') => {
    const element = scrollRef.current
    if (!element) return
    const sentMessages = [...element.querySelectorAll<HTMLElement>('[data-message-role="user"]')]
    if (sentMessages.length < 2) return
    const viewportTop = element.getBoundingClientRect().top
    const currentOffset = element.scrollTop
    const positions = sentMessages.map((message) => ({
      message,
      top: currentOffset + message.getBoundingClientRect().top - viewportTop,
    }))
    const target = direction === 'previous'
      ? [...positions].reverse().find((item) => item.top < currentOffset - 8) ?? positions[0]
      : positions.find((item) => item.top > currentOffset + 8) ?? positions.at(-1)
    if (target) scrollChatElementTo(element, target.top, 'smooth', `scroll_sent_${direction}`)
    requestAnimationFrame(updateVisibility)
  }, [scrollRef, updateVisibility])

  return { state, scrollTo, scrollToSentMessage }
}

function ChatScrollControls({ scrollRef }: { scrollRef: RefObject<HTMLDivElement | null> }) {
  const { state, scrollTo, scrollToSentMessage } = useChatScrollControls(scrollRef)

  return (
    <>
      {state.showTop ? (
        <button type="button" className="button-base button-icon-action button-subtle chat-nav-button scroll-to-top" aria-label="Scroll to top" onClick={() => scrollTo('top')}>
          <ChevronsUp size={18} />
        </button>
      ) : null}
      {state.hasOverflow && state.sentCount >= 2 ? (
        <div className="chat-nav-sent" aria-label="Sent message navigation">
          <button type="button" className="button-base button-icon-action button-subtle chat-nav-button" aria-label="Previous sent message" onClick={() => scrollToSentMessage('previous')}>
            <ChevronUpIcon />
          </button>
          <button type="button" className="button-base button-icon-action button-subtle chat-nav-button" aria-label="Next sent message" onClick={() => scrollToSentMessage('next')}>
            <ChevronDownIcon />
          </button>
        </div>
      ) : null}
    </>
  )
}

function ChatScrollToLatest({ scrollRef }: { scrollRef: RefObject<HTMLDivElement | null> }) {
  const { state, scrollTo } = useChatScrollControls(scrollRef)
  if (!state.showBottom) return null
  return (
    <button type="button" className="button-base button-icon-action button-subtle chat-nav-button scroll-to-bottom" aria-label="Scroll to latest" onClick={() => scrollTo('bottom')}>
      <ChevronsDown size={18} />
    </button>
  )
}

function ChevronUpIcon() {
  return <ChevronUp size={16} />
}

function ChevronDownIcon() {
  return <ChevronDown size={16} />
}

function userPromptHistoryFromMessages(messages: readonly ThreadMessage[]) {
  return [...messages]
    .reverse()
    .filter((message) => message.role === 'user')
    .map((message) => textFromThreadMessage(message).trim())
    .filter(Boolean)
}

function mergePromptHistory(...sources: string[][]) {
  const seen = new Set<string>()
  return sources.flatMap((source) => source)
    .map((prompt) => prompt.trim())
    .filter((prompt) => {
      if (!prompt || seen.has(prompt)) return false
      seen.add(prompt)
      return true
    })
    .slice(0, 40)
}

function ollamaQueuePauseErrorFromMessages(messages: readonly ThreadMessage[]) {
  const latestAssistant = [...messages].reverse().find((message) => message.role === 'assistant')
  if (!latestAssistant) return null
  const status = latestAssistant.status
  if (status?.type !== 'incomplete' || status.reason !== 'error') return null
  const error = typeof status.error === 'string' ? status.error.trim() : ''
  const pausesQueue = isServerUnreachableMessage(error, 'Ollama') || /^Ollama is unavailable for\b/i.test(error)
  if (!error || !pausesQueue) return null
  return `${latestAssistant.id}:${error}`
}

function threadSaveSignature(messages: readonly ThreadMessage[]) {
  return JSON.stringify(messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt instanceof Date ? message.createdAt.toISOString() : message.createdAt,
    status: message.status,
    attachments: message.attachments,
    metadata: message.metadata,
  })))
}

function threadMessagesTextLength(messages: readonly ThreadMessage[]) {
  return messages.reduce((total, message) => (
    total + message.content.reduce((sum, part) => (
      sum + (part.type === 'text' ? part.text.length : JSON.stringify(part).length)
    ), 0)
  ), 0)
}

/**
 * Saves what the thread changed beside the history adapter's appends (edits, feedback,
 * branches, the chat context). saveVaultChatRepository writes only the messages that
 * changed since the thread loaded, merged into the file on disk, so a thread holding the
 * latest page of a long chat never drops the older messages (STORE-4). The queue is
 * ChatQueuePersistence's alone: it is never saved before it has loaded.
 */
function ChatEventAutosave({ disabled, threadId, context }: { disabled: boolean; threadId?: string; context?: VaultChatContext }) {
  const aui = useAui()
  const { vaultPath } = useAssistantRuntimeContext()
  const messages = useThreadMessages()
  const title = useCurrentThreadTitle()
  const signature = useMemo(() => threadSaveSignature(messages), [messages])
  const contextSignature = useMemo(() => JSON.stringify(context ?? {}), [context])
  const lastSavedSignatureRef = useRef('')
  const scheduledSignatureRef = useRef('')
  const writeQueueRef = useRef(Promise.resolve())

  useEffect(() => {
    if (disabled || !vaultPath || vaultPath === noVaultSelectedLabel || messages.length === 0) return
    const saveSignature = JSON.stringify({ messages: signature, context: contextSignature })
    if (saveSignature === lastSavedSignatureRef.current) return
    if (saveSignature === scheduledSignatureRef.current) return
    scheduledSignatureRef.current = saveSignature
    // Nothing awaits the queue: a failed save is logged, never left as an unhandled rejection.
    // A failed save is not recorded as saved, so the next change saves again.
    writeQueueRef.current = enqueueSerialWrite(writeQueueRef.current, async () => {
      if (saveSignature === lastSavedSignatureRef.current) {
        if (scheduledSignatureRef.current === saveSignature) scheduledSignatureRef.current = ''
        return
      }
      const exported = aui.thread().export()
      // A response still streaming is saved by the history adapter when it ends; every
      // other message is kept, text or not (a tool-only or empty answer is still the chat's).
      const messages = exported.messages.filter((item) => item.message.status?.type !== 'running')
      const repository = {
        ...exported,
        headId: messages.some((item) => item.message.id === exported.headId) ? exported.headId : messages.at(-1)?.message.id,
        messages,
      }
      if (repository.messages.length === 0) {
        if (scheduledSignatureRef.current === saveSignature) scheduledSignatureRef.current = ''
        return
      }
      const { remoteId } = await aui.threadListItem().initialize()
      const targetId = isPoutineId(threadId ?? '', 'chat')
        ? threadId!
        : isPoutineId(remoteId ?? '', 'chat')
        ? remoteId
        : nextChatId()
      const storageSignatureKey = `${vaultPath}\n${targetId}`
      if (autosavedChatSignatures.get(storageSignatureKey) === saveSignature) {
        lastSavedSignatureRef.current = saveSignature
        if (scheduledSignatureRef.current === saveSignature) scheduledSignatureRef.current = ''
        return
      }
      autosavedChatSignatures.set(storageSignatureKey, saveSignature)
      const messageCount = repository.messages.length
      const totalTextLength = threadMessagesTextLength(repository.messages.map((item) => item.message))
      recordRuntimeBreadcrumb({
        category: 'chat',
        event: 'autosave_start',
        details: {
          chatId: targetId,
          messageCount,
          totalTextLength,
          titleLength: title.length,
          contextSet: Boolean(context?.personId || context?.projectId),
        },
      })
      try {
        await saveVaultChatRepository(vaultPath, targetId, repository, autosaveChatTitle(title, repository), context)
        lastSavedSignatureRef.current = saveSignature
        recordRuntimeBreadcrumb({
          category: 'chat',
          event: 'autosave_done',
          details: { chatId: targetId, messageCount, totalTextLength },
        })
      } catch (error) {
        if (autosavedChatSignatures.get(storageSignatureKey) === saveSignature) {
          autosavedChatSignatures.delete(storageSignatureKey)
        }
        recordRuntimeBreadcrumb({
          category: 'chat',
          event: 'autosave_error',
          details: { chatId: targetId, messageCount, totalTextLength, error: errorMessage(error) },
        })
        throw error
      } finally {
        if (scheduledSignatureRef.current === saveSignature) {
          scheduledSignatureRef.current = ''
        }
      }
    }, (error) => {
      poutineRuntimeLogger.exception('chat.autosave_failed', error, { chatId: threadId })
      publishAppNotice(chatSaveFailedNotice(threadId ?? 'new-chat', 'changes', error))
    })
  }, [aui, context, contextSignature, disabled, messages.length, signature, threadId, title, vaultPath])

  return null
}

function ChatQueuePersistence({
  disabled,
  threadId,
  queue,
  onChange,
}: {
  disabled: boolean
  threadId?: string
  queue: VaultChatQueue
  onChange: (queue: VaultChatQueue) => void
}) {
  const { vaultPath } = useAssistantRuntimeContext()
  const currentRemoteId = useCurrentThreadRemoteId()
  const remoteId = isPoutineId(threadId ?? '', 'chat') ? threadId : currentRemoteId
  const loadedRemoteIdRef = useRef('')
  const loadedSignatureRef = useRef('')
  const writeQueueRef = useRef(Promise.resolve())
  const queueSignature = useMemo(() => JSON.stringify(queue), [queue])

  useEffect(() => {
    if (disabled || !vaultPath || vaultPath === noVaultSelectedLabel || !remoteId) return
    let disposed = false
    loadedRemoteIdRef.current = ''
    loadedSignatureRef.current = ''
    onChange(defaultChatQueue)
    // Until the saved queue has loaded, nothing saves the queue (the empty default shown
    // meanwhile must never replace it); an unreadable chat file leaves it unsaved (READ-2).
    void (async () => {
      const pending = loadVaultChatQueue(vaultPath, remoteId)
      let savedQueue: Awaited<typeof pending>
      try {
        savedQueue = await pending
      } catch (error: unknown) {
        poutineRuntimeLogger.exception('chat_queue.load_failed', error, { chatId: remoteId })
        return
      }
      if (disposed) return
      const nextQueue = savedQueue ?? defaultChatQueue
      loadedRemoteIdRef.current = remoteId
      loadedSignatureRef.current = JSON.stringify(nextQueue)
      onChange(nextQueue)
    })()
    return () => {
      disposed = true
    }
  }, [disabled, onChange, remoteId, vaultPath])

  useEffect(() => {
    if (disabled || !vaultPath || vaultPath === noVaultSelectedLabel || !remoteId) return
    if (loadedRemoteIdRef.current !== remoteId) return
    if (queueSignature === loadedSignatureRef.current) return
    writeQueueRef.current = enqueueSerialWrite(writeQueueRef.current, async () => {
      await saveVaultChatQueue(vaultPath, remoteId, queue)
      loadedSignatureRef.current = queueSignature
    }, (error) => {
      poutineRuntimeLogger.exception('chat_queue.save_failed', error, { chatId: remoteId })
      publishAppNotice(chatSaveFailedNotice(remoteId, 'queue', error))
    })
  }, [disabled, queue, queueSignature, remoteId, vaultPath])

  return null
}

function ChatContextLoader({ disabled, threadId, onChange }: { disabled: boolean; threadId?: string; onChange?: (context: VaultChatContext | undefined) => void }) {
  const { vaultPath } = useAssistantRuntimeContext()
  const remoteId = useCurrentThreadRemoteId()
  // The saved context is loaded when the chat (or vault) changes — not on every parent render:
  // a re-render while an autosave is in flight would read the file before that save landed
  // and restore the older context over the newer one.
  const onChangeRef = useRef(onChange)
  useLayoutEffect(() => {
    onChangeRef.current = onChange
  })
  const hasOnChange = Boolean(onChange)

  useEffect(() => {
    const chatId = threadId ?? remoteId
    if (!hasOnChange || disabled || !vaultPath || vaultPath === noVaultSelectedLabel || !chatId) return
    const handleChange = (context: VaultChatContext) => onChangeRef.current?.(context)
    let disposed = false
    async function loadContext() {
      const context = await loadVaultChatContext(vaultPath, chatId)
      if (disposed) return
      if (context) {
        handleChange(context)
        return
      }
      await loadVaultChatMetadata(vaultPath, chatId)
    }
    // An unreadable chat file leaves the context as it is (and every write refuses the file, READ-2).
    void loadContext().catch((error: unknown) => {
      poutineRuntimeLogger.exception('chat_context.load_failed', error, { chatId })
    })
    return () => {
      disposed = true
    }
  }, [disabled, hasOnChange, remoteId, threadId, vaultPath])

  return null
}

function AssistantComposer({
  disabled,
  recording,
  transcribing,
  dictationReadout,
  onToggleRecording,
  onSubmitDuringDictation,
  promptHistory,
  contextControls,
  slashModelOptions = [],
  onChooseSlashModel,
  chatContextState,
  queueModel,
  onChatContextStateChange,
  contextWindowKey,
  contextWindowFull,
  queue,
  onQueueChange,
}: Pick<AssistantRuntimeChatProps, 'disabled' | 'recording' | 'transcribing' | 'dictationReadout' | 'onToggleRecording' | 'onSubmitDuringDictation' | 'promptHistory' | 'contextControls' | 'slashModelOptions' | 'onChooseSlashModel' | 'chatContextState' | 'queueModel' | 'onChatContextStateChange'> & {
  contextWindowKey?: string
  contextWindowFull: boolean
  queue: VaultChatQueue
  onQueueChange: (nextQueue: VaultChatQueue | ((current: VaultChatQueue) => VaultChatQueue)) => void
}) {
  const aui = useAui()
  const attachmentStore = useChatSourceStore()
  const composerDeviceClass = useDeviceClass()
  const isMobileChatComposer = isMobileDeviceClass(composerDeviceClass)
  const isRunning = useThreadIsRunning()
  const threadMessages = useThreadMessages()
  const composerText = useComposerText()
  const [historyIndex, setHistoryIndex] = useState<number | null>(null)
  const [dismissedMenuText, setDismissedMenuText] = useState<string | null>(null)
  const [draftBeforeHistory, setDraftBeforeHistory] = useState('')
  const [draggingQueuedPromptId, setDraggingQueuedPromptId] = useState<string | null>(null)
  const [queuedPromptDropTarget, setQueuedPromptDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null)
  const [composerErrorOverlay, setComposerErrorOverlay] = useState('')
  // A file this composer refused is a notice (SJ7, UI-4): ChatAttachmentAdapter throws the reason;
  // the event can arrive once per composer client of the thread, and the notice's key keeps one.
  // The reason stays as a red chip until dismissed or the next send.
  const [rejectedChips, setRejectedChips] = useState<RejectedAttachmentChip[]>([])
  useAuiEvent('composer.attachmentAddError', (event) => {
    setRejectedChips((chips) => withRejectedChip(chips, event.message))
  })
  useAuiEvent('composer.send', () => setRejectedChips([]))
  const addComposerFiles = useAddComposerFiles()
  const { vaultPath } = useAssistantRuntimeContext()
  const attachImageSource = (source: SourceRecord) => {
    const reason = attachSourceToComposer({
      attachedIds: aui.composer().getState().attachments.map((attachment) => attachment.id),
      add: (attachment) => { void aui.composer().addAttachment(attachment) },
    }, source)
    if (reason) setRejectedChips((chips) => withRejectedChip(chips, reason))
  }
  const longPaste = useLongPasteOffer(addComposerFiles)
  const composerAttachmentCount = useAuiState((state) => state.composer.attachments.length)
  const composerHasImage = useAuiState((state) => state.composer.attachments.some((attachment) => attachment.type === 'image'))
  const imageNote = useImageInputNote(composerHasImage ? chatContextState?.model ?? queueModel : undefined)
  const [lowMemoryQueuePauseState, setLowMemoryQueuePauseState] = useState<LowMemoryQueuePauseState | null>(null)
  const queuedPromptTouchDragRef = useRef<null | { identifier: number; startX: number; startY: number; dragging: boolean }>(null)
  const wasRunningRef = useRef(false)
  const runningDraftRef = useRef('')
  const submittedTextRef = useRef('')
  const queueIdRef = useRef(0)
  const autoSendQueuedPromptRef = useRef(false)
  const suppressNextAutoDequeueRef = useRef(false)
  const pausedForOllamaErrorRef = useRef('')
  const composerErrorOverlayTimerRef = useRef<number | null>(null)
  const recordPressRef = useRef<null | { pointerId: number; startedRecording: boolean; longPressed: boolean; timer: number }>(null)
  const suppressRecordClickRef = useRef(false)
  const lastComposerFocusAtRef = useRef(0)
  const [composerInstanceId] = useState(() => ++nextComposerInstanceId)
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null)
  const lastPointerRef = useRef<null | { at: number; type: string; pointerType?: string; target: ReturnType<typeof diagnosticForElement> }>(null)
  const ollamaQueuePauseError = useMemo(() => ollamaQueuePauseErrorFromMessages(threadMessages), [threadMessages])
  const mobileMlxChat = Boolean(contextWindowKey?.startsWith('mlx:') && platformRuntimePolicy().shouldUseMobileMlxRuntime)
  const mobileMlxModelId = mobileMlxChat ? mobileMlxModelIdFromContextWindowKey(contextWindowKey) : undefined
  const lowMemoryQueuePauseKey = queue.items.map((item) => item.id).join('|')
  const lowMemoryQueuePause = lowMemoryQueuePauseState
    && lowMemoryQueuePauseState.queueKey === lowMemoryQueuePauseKey
    && mobileMlxChat
    && !queue.dequeueEnabled
    && queue.items.length > 0
    ? lowMemoryQueuePauseState.memory
    : null
  const initialComposerRuntimeStateRef = useRef({
    composerInstanceId,
    disabled,
    isRunning,
    contextWindowFull,
    queueItems: queue.items.length,
    dequeueEnabled: queue.dequeueEnabled,
    mobileMlxChat,
  })

  useEffect(() => {
    recordChatScrollDiagnostic('composer_instance_mounted', initialComposerRuntimeStateRef.current)
    return () => {
      recordChatScrollDiagnostic('composer_instance_unmounted', {
        composerInstanceId,
        activeElement: diagnosticForElement(document.activeElement),
      })
    }
  }, [composerInstanceId])

  useEffect(() => {
    recordChatScrollDiagnostic('composer_runtime_state', {
      composerInstanceId,
      disabled,
      isRunning,
      contextWindowFull,
      queueItems: queue.items.length,
      dequeueEnabled: queue.dequeueEnabled,
      recording,
      transcribing,
      mobileMlxChat,
      activeElement: diagnosticForElement(document.activeElement),
    }, { throttleMs: 100, key: `composer_runtime_state:${composerInstanceId}` })
  }, [composerInstanceId, contextWindowFull, disabled, isRunning, mobileMlxChat, queue.dequeueEnabled, queue.items.length, recording, transcribing])

  useEffect(() => {
    if (!isMobileBuild()) return
    const rememberPointer = (event: globalThis.PointerEvent | globalThis.TouchEvent) => {
      const target = event.target instanceof Element
        ? event.target.closest('[data-input-kind="chatComposer"], [data-composer-action], button, input, textarea, select, [role="button"], [role="textbox"]') ?? event.target
        : event.target
      lastPointerRef.current = {
        at: nowMs(),
        type: event.type,
        pointerType: event instanceof globalThis.PointerEvent ? event.pointerType : 'touch',
        target: diagnosticForElement(target),
      }
      const inputRecentlyFocused = nowMs() - lastComposerFocusAtRef.current <= 2_000
      if (!inputRecentlyFocused && !diagnosticForElement(target)?.inputKind && !diagnosticForElement(target)?.action) return
      recordChatScrollDiagnostic('composer_pointer_before_focus_change', {
        composerInstanceId,
        pointer: lastPointerRef.current,
        activeElement: diagnosticForElement(document.activeElement),
      }, { throttleMs: 100, key: `composer_pointer_before_focus_change:${composerInstanceId}` })
    }
    document.addEventListener('pointerdown', rememberPointer, { capture: true, passive: true })
    document.addEventListener('touchstart', rememberPointer, { capture: true, passive: true })
    return () => {
      document.removeEventListener('pointerdown', rememberPointer, { capture: true })
      document.removeEventListener('touchstart', rememberPointer, { capture: true })
    }
  }, [composerInstanceId])

  const showComposerErrorOverlay = useCallback((message: string) => {
    if (composerErrorOverlayTimerRef.current !== null) {
      window.clearTimeout(composerErrorOverlayTimerRef.current)
      composerErrorOverlayTimerRef.current = null
    }
    setComposerErrorOverlay(message)
    composerErrorOverlayTimerRef.current = window.setTimeout(() => {
      composerErrorOverlayTimerRef.current = null
      setComposerErrorOverlay((current) => current === message ? '' : current)
    }, 2500)
  }, [])

  function outOfMemoryMessage(memory: Record<string, unknown> | null) {
    const availableMemoryBytes = memory ? mobileMlxAvailableMemoryBytes(memory) : null
    if (availableMemoryBytes === null) return 'Out of memory.'
    return `Out of memory. ${formatBytes(availableMemoryBytes)} free.`
  }

  const ensureCanStartMobileMlxGeneration = useCallback(async (options: { persistQueuePause?: boolean } = {}) => {
    if (!mobileMlxChat) return true
    try {
      const { PoutineDiagnostics } = await import('../platform/capacitorPlatformApi')
      await assertMobileMlxMemoryAvailable(PoutineDiagnostics, 'chat_mobile_mlx_preflight', mobileMlxModelId)
      setLowMemoryQueuePauseState(null)
      return true
    } catch (error) {
      if (error instanceof MobileMlxOutOfMemoryError || (error instanceof Error && error.message === 'Out of memory.')) {
        const memory = error instanceof MobileMlxOutOfMemoryError ? error.memory : null
        if (options.persistQueuePause) {
          setLowMemoryQueuePauseState({ memory: memory ?? {}, queueKey: lowMemoryQueuePauseKey })
        } else {
          showComposerErrorOverlay(outOfMemoryMessage(memory))
        }
        return false
      }
      throw error
    }
  }, [lowMemoryQueuePauseKey, mobileMlxChat, mobileMlxModelId, showComposerErrorOverlay])

  useEffect(() => {
    if (!lowMemoryQueuePause || !mobileMlxChat || isRunning || queue.items.length === 0) return
    let disposed = false

    async function pollMemory() {
      try {
        const { PoutineDiagnostics } = await import('../platform/capacitorPlatformApi')
        await assertMobileMlxMemoryAvailable(PoutineDiagnostics, 'chat_mobile_mlx_memory_poll', mobileMlxModelId)
        if (disposed) return
        setLowMemoryQueuePauseState(null)
        onQueueChange((current) => (
          !current.dequeueEnabled && current.items.length > 0 ? { ...current, dequeueEnabled: true } : current
        ))
      } catch (error) {
        if (disposed) return
        if (error instanceof MobileMlxOutOfMemoryError) {
          setLowMemoryQueuePauseState({ memory: error.memory, queueKey: lowMemoryQueuePauseKey })
        }
      }
    }

    const interval = window.setInterval(() => {
      void pollMemory()
    }, mobileMlxMemoryPollMs)
    return () => {
      disposed = true
      window.clearInterval(interval)
    }
  }, [isRunning, lowMemoryQueuePause, lowMemoryQueuePauseKey, mobileMlxChat, mobileMlxModelId, onQueueChange, queue.items.length])

  useEffect(() => {
    if (isRunning) {
      if (!wasRunningRef.current) runningDraftRef.current = ''
      if (composerText.trim() && composerText.trim() !== submittedTextRef.current) {
        runningDraftRef.current = composerText
      }
    } else if (wasRunningRef.current) {
      const textToRestore = runningDraftRef.current
      runningDraftRef.current = ''
      submittedTextRef.current = ''
      const currentText = aui.composer().getState().text
      if (textToRestore && !currentText) aui.composer().setText(textToRestore)
    }
    wasRunningRef.current = isRunning
  }, [aui, composerText, isRunning])

  useEffect(() => {
    if (!ollamaQueuePauseError || isRunning || queue.items.length === 0 || !queue.dequeueEnabled) return
    if (pausedForOllamaErrorRef.current === ollamaQueuePauseError) return
    pausedForOllamaErrorRef.current = ollamaQueuePauseError
    autoSendQueuedPromptRef.current = false
    onQueueChange((current) => (
      current.items.length > 0 && current.dequeueEnabled
        ? { ...current, dequeueEnabled: false }
        : current
    ))
  }, [isRunning, ollamaQueuePauseError, onQueueChange, queue.dequeueEnabled, queue.items.length])

  useEffect(() => {
    if (isRunning) {
      autoSendQueuedPromptRef.current = false
      return
    }
    if (suppressNextAutoDequeueRef.current) {
      suppressNextAutoDequeueRef.current = false
      autoSendQueuedPromptRef.current = false
      return
    }
    if (disabled || contextWindowFull || ollamaQueuePauseError || !queue.dequeueEnabled || queue.items.length === 0 || autoSendQueuedPromptRef.current) return
    const nextPrompt = queue.items[0]
    if (!nextPrompt) return
    let cancelled = false
    const cancelSchedule = scheduleQueuedPromptAutoSend(autoSendQueuedPromptRef, () => {
      void (async () => {
        const canStart = await ensureCanStartMobileMlxGeneration({ persistQueuePause: true })
        autoSendQueuedPromptRef.current = false
        if (cancelled) return
        if (!canStart) {
          onQueueChange((current) => (
            current.dequeueEnabled && current.items.some((item) => item.id === nextPrompt.id)
              ? { ...current, dequeueEnabled: false }
              : current
          ))
          return
        }
        onQueueChange((current) => ({ ...current, items: current.items.filter((item) => item.id !== nextPrompt.id) }))
        onChatContextStateChange?.(nextPrompt.context)
        submittedTextRef.current = nextPrompt.text.trim()
        runningDraftRef.current = ''
        setHistoryIndex(null)
        setDraftBeforeHistory('')
        aui.thread().append(appendMessageFromQueuedPrompt(nextPrompt))
      })()
    })
    return () => {
      cancelled = true
      cancelSchedule()
    }
  }, [aui, contextWindowFull, disabled, ensureCanStartMobileMlxGeneration, isRunning, ollamaQueuePauseError, onChatContextStateChange, onQueueChange, queue])

  function setComposerText(text: string) {
    aui.composer().setText(text)
  }

  const handleComposerInputRef = useCallback((element: HTMLTextAreaElement | null) => {
    if (composerInputRef.current === element) return
    if (composerInputRef.current) {
      recordChatScrollDiagnostic('composer_input_unmounted', {
        composerInstanceId,
        activeElement: diagnosticForElement(document.activeElement),
      })
    }
    composerInputRef.current = element
    if (element) {
      recordChatScrollDiagnostic('composer_input_mounted', {
        composerInstanceId,
        input: diagnosticForElement(element),
        disabled: element.disabled,
        readOnly: element.readOnly,
      })
    }
  }, [composerInstanceId])

  /** A queued prompt keeps every attachment: one not sent yet is stored now as a source linked to this chat. */
  function composerAttachmentsForQueue(): Promise<NonNullable<VaultChatQueuedPrompt['attachments']>> {
    const sink = {
      chatId: async () => (await aui.threadListItem().initialize()).remoteId,
      store: (file: File, name: string, chatId: string) => {
        if (!attachmentStore) throw new Error(`“${name}” can't be queued: no vault is open.`)
        return attachmentStore.store(file, name, chatId)
      },
    }
    return Promise.all(aui.composer().getState().attachments.map(async (attachment) => {
      const complete = attachment.status.type === 'complete' ? attachment : await sendChatAttachment(sink, attachment as PendingAttachment)
      return {
        id: complete.id,
        type: complete.type,
        name: complete.name,
        ...(complete.contentType ? { contentType: complete.contentType } : {}),
        status: { type: 'complete' as const },
        content: complete.content ?? [],
      }
    }))
  }

  async function enqueuePrompt(text = aui.composer().getState().text) {
    const trimmed = text.trim()
    if (!trimmed && aui.composer().getState().attachments.length === 0) return
    queueIdRef.current += 1
    const queuedId = `queued_prompt_${nowMs()}_${queueIdRef.current}`
    const pendingAttachments = composerAttachmentsForQueue()
    runningDraftRef.current = ''
    submittedTextRef.current = ''
    setHistoryIndex(null)
    setDraftBeforeHistory('')
    void aui.composer().reset()
    let attachments: NonNullable<VaultChatQueuedPrompt['attachments']>
    try {
      attachments = await pendingAttachments
    } catch (error) {
      setRejectedChips((chips) => withRejectedChip(chips, errorMessage(error)))
      return
    }
    const item: VaultChatQueuedPrompt = {
      id: queuedId,
      text: trimmed,
      ...(attachments.length ? { attachments } : {}),
      ...queuedPromptContext(chatContextState, queueModel),
      createdAt: nowDate().toISOString(),
    }
    onQueueChange((current) => ({ ...current, items: [...current.items, item] }))
  }

  async function restorePromptToComposer(prompt: VaultChatQueuedPrompt, options: { restoreContext: boolean }) {
    await aui.composer().reset()
    aui.composer().setText(prompt.text)
    for (const attachment of prompt.attachments ?? []) {
      await aui.composer().addAttachment({
        id: attachment.id,
        type: attachment.type,
        name: attachment.name,
        ...(attachment.contentType ? { contentType: attachment.contentType } : {}),
        content: attachment.content,
      })
    }
    if (options.restoreContext) onChatContextStateChange?.(prompt.context)
  }

  function editQueuedPrompt(id: string) {
    const prompt = queue.items.find((item) => item.id === id)
    if (!prompt) return
    onQueueChange((current) => ({ ...current, items: current.items.filter((item) => item.id !== id) }))
    void restorePromptToComposer(prompt, { restoreContext: true })
  }

  function deleteQueuedPrompt(id: string) {
    onQueueChange((current) => ({ ...current, items: current.items.filter((item) => item.id !== id) }))
  }

  function promoteQueuedPrompt(id: string) {
    onQueueChange((current) => {
      const index = current.items.findIndex((item) => item.id === id)
      if (index <= 0) return current
      const next = [...current.items]
      const [item] = next.splice(index, 1)
      return item ? { ...current, items: [item, ...next] } : current
    })
  }

  function moveQueuedPromptNear(draggedId: string, targetId: string, position: 'before' | 'after') {
    if (draggedId === targetId) return
    onQueueChange((current) => {
      const draggedIndex = current.items.findIndex((item) => item.id === draggedId)
      const targetIndex = current.items.findIndex((item) => item.id === targetId)
      if (draggedIndex < 0 || targetIndex < 0) return current
      const next = [...current.items]
      const [dragged] = next.splice(draggedIndex, 1)
      if (!dragged) return current
      const nextTargetIndex = next.findIndex((item) => item.id === targetId)
      if (nextTargetIndex < 0) return current
      next.splice(position === 'after' ? nextTargetIndex + 1 : nextTargetIndex, 0, dragged)
      return { ...current, items: next }
    })
  }

  function queuedPromptDropPosition(element: HTMLElement, clientY: number | undefined): 'before' | 'after' {
    if (clientY === undefined) return 'before'
    const rect = element.getBoundingClientRect()
    if (rect.height <= 0) return 'before'
    return clientY >= rect.top + rect.height / 2 ? 'after' : 'before'
  }

  function handleQueuedPromptDragStart(event: DragEvent<HTMLButtonElement>, id: string) {
    setDraggingQueuedPromptId(id)
    setQueuedPromptDropTarget(null)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', id)
  }

  function finishQueuedPromptDrag() {
    setDraggingQueuedPromptId(null)
    setQueuedPromptDropTarget(null)
    queuedPromptTouchDragRef.current = null
  }

  function queuedPromptTargetFromPoint(clientX: number, clientY: number) {
    const element = document.elementFromPoint(clientX, clientY)
    const row = element?.closest<HTMLElement>('.prompt-queue-item[data-queue-prompt-id]')
    const id = row?.dataset.queuePromptId
    return row && id ? { id, position: queuedPromptDropPosition(row, clientY) } : null
  }

  function handleQueuedPromptDragOver(event: DragEvent<HTMLDivElement>, targetId: string) {
    if (!draggingQueuedPromptId || draggingQueuedPromptId === targetId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setQueuedPromptDropTarget({
      id: targetId,
      position: queuedPromptDropPosition(event.currentTarget, event.clientY),
    })
  }

  function handleQueuedPromptDragLeave(event: DragEvent<HTMLDivElement>, targetId: string) {
    const relatedTarget = event.relatedTarget
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) return
    setQueuedPromptDropTarget((current) => current?.id === targetId ? null : current)
  }

  function handleQueuedPromptDrop(event: DragEvent<HTMLDivElement>, targetId: string) {
    event.preventDefault()
    const draggedId = event.dataTransfer.getData('text/plain') || draggingQueuedPromptId
    const position = queuedPromptDropPosition(event.currentTarget, event.clientY)
    finishQueuedPromptDrag()
    if (draggedId) moveQueuedPromptNear(draggedId, targetId, position)
  }

  function handleQueuedPromptTouchStart(event: TouchEvent<HTMLButtonElement>, id: string) {
    if (event.touches.length !== 1) return
    const touch = event.touches[0]
    if (!touch) return
    queuedPromptTouchDragRef.current = {
      identifier: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      dragging: false,
    }
    setQueuedPromptDropTarget(null)

    const touchForEvent = (touches: TouchList) => Array.from(touches).find((item) => item.identifier === touch.identifier)

    const handleTouchMove = (moveEvent: globalThis.TouchEvent) => {
      const activeTouch = touchForEvent(moveEvent.touches)
      const drag = queuedPromptTouchDragRef.current
      if (!activeTouch || !drag) return
      const distance = Math.hypot(activeTouch.clientX - drag.startX, activeTouch.clientY - drag.startY)
      if (!drag.dragging && distance < 6) return
      moveEvent.preventDefault()
      if (!drag.dragging) {
        queuedPromptTouchDragRef.current = { ...drag, dragging: true }
        setDraggingQueuedPromptId(id)
      }
      const target = queuedPromptTargetFromPoint(activeTouch.clientX, activeTouch.clientY)
      setQueuedPromptDropTarget(target && target.id !== id ? target : null)
    }

    const handleTouchEnd = (endEvent: globalThis.TouchEvent) => {
      const endingTouch = touchForEvent(endEvent.changedTouches)
      if (!endingTouch) return
      window.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('touchend', handleTouchEnd)
      window.removeEventListener('touchcancel', handleTouchCancel)
      const drag = queuedPromptTouchDragRef.current
      const target = queuedPromptTargetFromPoint(endingTouch.clientX, endingTouch.clientY)
      finishQueuedPromptDrag()
      if (!drag?.dragging || !target || target.id === id) return
      endEvent.preventDefault()
      moveQueuedPromptNear(id, target.id, target.position)
    }

    const handleTouchCancel = () => {
      window.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('touchend', handleTouchEnd)
      window.removeEventListener('touchcancel', handleTouchCancel)
      finishQueuedPromptDrag()
    }

    window.addEventListener('touchmove', handleTouchMove, { passive: false })
    window.addEventListener('touchend', handleTouchEnd, { passive: false })
    window.addEventListener('touchcancel', handleTouchCancel)
  }

  function moveQueuedPromptToComposer(id: string) {
    const prompt = queue.items.find((item) => item.id === id)
    if (!prompt) return
    onQueueChange((current) => ({ ...current, items: current.items.filter((item) => item.id !== id) }))
    void restorePromptToComposer(prompt, { restoreContext: true })
  }

  function toggleDequeueEnabled() {
    onQueueChange((current) => ({ ...current, dequeueEnabled: !current.dequeueEnabled }))
  }

  /** A model picked from the menu or typed whole is applied to the chat at once; no turn is written. */
  function chooseModel(key: string) {
    onChooseSlashModel?.(key)
    setComposerText('')
  }

  async function submitOrQueueComposerText(text = aui.composer().getState().text) {
    if (disabled || contextWindowFull) return
    const typedModel = onChooseSlashModel ? text.trim().match(/^\/model\s+(\S[^\n]*)$/i)?.[1]?.trim().toLowerCase() : undefined
    if (typedModel) {
      const exact = slashModelOptions.filter((model) => model.key.toLowerCase() === typedModel)
      const found = exact.length === 1 ? exact : slashModelOptions.filter((model) => `${model.key} ${model.label}`.toLowerCase().includes(typedModel))
      const [onlyModel] = found
      if (found.length === 1 && onlyModel) {
        chooseModel(onlyModel.key)
        return
      }
    }
    // D11: an image no text can be read from, for a model that cannot see images, asks before anything is appended.
    const api = platformApi()
    const unreadable = await composerImagesWithoutText(aui.composer().getState().attachments, chatContextState?.model ?? queueModel, pageTextReader(api?.recognizePage?.bind(api)))
    if (unreadable.length > 0 && !(await confirmEmptyImageText(unreadable))) return
    if (isRunning || queue.items.length > 0) {
      void enqueuePrompt(text)
      return
    }
    const canStart = await ensureCanStartMobileMlxGeneration()
    if (!canStart) return
    submittedTextRef.current = text.trim()
    runningDraftRef.current = ''
    setHistoryIndex(null)
    setDraftBeforeHistory('')
    aui.composer().send()
  }

  function stopResponse() {
    suppressNextAutoDequeueRef.current = true
    aui.thread().cancelRun()
  }

  function navigateHistory(direction: 'up' | 'down') {
    if (promptHistory.length === 0) return
    const currentText = composerText
    if (direction === 'down' && historyIndex === null) return
    if (direction === 'down' && historyIndex === 0) {
      setHistoryIndex(null)
      setComposerText(draftBeforeHistory)
      return
    }

    const next = direction === 'up'
      ? Math.min((historyIndex ?? -1) + 1, promptHistory.length - 1)
      : Math.max((historyIndex ?? 1) - 1, 0)

    if (direction === 'up' && historyIndex === null) {
      setDraftBeforeHistory(currentText)
    }
    setHistoryIndex(next)
    setComposerText(promptHistory[next] ?? '')
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const currentText = event.currentTarget.value
    // An open slash or /model menu owns the arrows, Home/End, Enter, Tab and Escape (the combobox
    // owner); the prompt history runs only while both are closed.
    if (composerMenuKeys?.onKeyDown(event)) return
    if (isEnterKey(event) && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (isMobileChatComposer) return
      event.preventDefault()
      event.stopPropagation()
      void submitOrQueueComposerText(currentText)
      return
    }
    const step = verticalArrowStep(event)
    if (step !== 0 && !currentText.includes('\n')) {
      event.preventDefault()
      navigateHistory(step === -1 ? 'up' : 'down')
    }
  }

  const modelCommandDraft = matchSlashCommand(composerText.trimStart(), 'model')
  const modelQuery = modelCommandDraft?.args?.trim().toLowerCase() ?? ''
  // Escape closes a menu for the text it was open on; typing on opens it again.
  const menuDismissed = dismissedMenuText !== null && dismissedMenuText === composerText
  const showModelCommandMenu = Boolean(modelCommandDraft) && !menuDismissed
  const modelMatches = showModelCommandMenu
    ? slashModelOptions.filter((model) => `${model.key} ${model.label}`.toLowerCase().includes(modelQuery))
    : []
  const slashCommandDraft = composerText.trimStart().match(/^\/([a-z-]*)$/i)
  const slashQuery = slashCommandDraft?.[1]?.toLowerCase() ?? ''
  const showSlashCommandMenu = Boolean(slashCommandDraft) && !modelCommandDraft && !menuDismissed
  const slashMatches = showSlashCommandMenu
    ? slashCommandDefinitions.filter((definition) => definition.name.startsWith(slashQuery))
    : []
  const closeComposerMenu = () => setDismissedMenuText(composerText)
  const modelMenuKeys = useComboboxKeys({
    items: modelMatches,
    open: showModelCommandMenu,
    resetKey: modelQuery,
    onChoose: (model) => chooseModel(model.key),
    onClose: closeComposerMenu,
  })
  const slashMenuKeys = useComboboxKeys({
    items: slashMatches,
    open: showSlashCommandMenu,
    resetKey: slashQuery,
    onChoose: (definition) => setComposerText(`/${definition.name} `),
    onClose: closeComposerMenu,
  })
  const composerMenuKeys = showModelCommandMenu ? modelMenuKeys : showSlashCommandMenu ? slashMenuKeys : null

  function handleRecordPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (recording) {
      suppressRecordClickRef.current = false
      return
    }
    if (event.button !== 0 || disabled || transcribing) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const timer = window.setTimeout(() => {
      if (recordPressRef.current) recordPressRef.current.longPressed = true
    }, recordHoldThresholdMs)
    recordPressRef.current = { pointerId: event.pointerId, startedRecording: true, longPressed: false, timer }
    suppressRecordClickRef.current = true
    onToggleRecording()
  }

  function handleRecordPointerUp(event: PointerEvent<HTMLButtonElement>) {
    const press = recordPressRef.current
    if (!press || (event.pointerId !== undefined && press.pointerId !== event.pointerId)) return
    recordPressRef.current = null
    window.clearTimeout(press.timer)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    if (press.startedRecording && press.longPressed) {
      onToggleRecording()
    }
  }

  function handleRecordPointerCancel(event: PointerEvent<HTMLButtonElement>) {
    const press = recordPressRef.current
    if (!press || (event.pointerId !== undefined && press.pointerId !== event.pointerId)) return
    recordPressRef.current = null
    window.clearTimeout(press.timer)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    if (press.startedRecording) onToggleRecording()
  }

  function handleRecordClick(event: MouseEvent<HTMLButtonElement>) {
    if (suppressRecordClickRef.current) {
      suppressRecordClickRef.current = false
      event.preventDefault()
      return
    }
    onToggleRecording()
  }

  return (
    <ChatComposer>
      {dictationReadout}
      {showModelCommandMenu ? (
        <ResultList
          className="slash-command-menu"
          emptyClassName="slash-command-empty"
          label="Model choices"
          items={modelMatches}
          itemKey={(model) => model.key}
          renderItem={(model) => <><strong>{model.key}</strong><small>{model.label}</small></>}
          empty={<><strong>No matching models</strong><small>Type part of a provider or model name.</small></>}
          combobox={modelMenuKeys.listbox}
          onSelect={(model) => chooseModel(model.key)}
        />
      ) : null}
      {showSlashCommandMenu ? (
        <ResultList
          className="slash-command-menu"
          emptyClassName="slash-command-empty"
          label="Slash commands"
          items={slashMatches}
          itemKey={(definition) => definition.name}
          renderItem={(definition) => <><strong>{definition.signature}</strong><small>{definition.description}</small></>}
          empty={<><strong>No matching commands</strong><small>Try {slashCommandDefinitions.map((definition) => `/${definition.name}`).join(', ')}.</small></>}
          combobox={slashMenuKeys.listbox}
          onSelect={(definition) => setComposerText(`/${definition.name} `)}
        />
      ) : null}
      {queue.items.length > 0 ? (
        <ChatComposerQueue>
          {queue.items.map((prompt, index) => (
            <QueuedPromptRow
              id={prompt.id}
              key={prompt.id}
              index={index}
              dragging={draggingQueuedPromptId === prompt.id}
              dropTarget={queuedPromptDropTarget?.id === prompt.id ? queuedPromptDropTarget.position : null}
              canPromote={index > 0}
              onDragStart={(event) => handleQueuedPromptDragStart(event, prompt.id)}
              onDragEnd={finishQueuedPromptDrag}
              onDragOver={(event) => handleQueuedPromptDragOver(event, prompt.id)}
              onDragLeave={(event) => handleQueuedPromptDragLeave(event, prompt.id)}
              onDrop={(event) => handleQueuedPromptDrop(event, prompt.id)}
              onTouchDragStart={(event) => handleQueuedPromptTouchStart(event, prompt.id)}
              onPromote={() => promoteQueuedPrompt(prompt.id)}
              onMoveToComposer={() => moveQueuedPromptToComposer(prompt.id)}
              onEdit={() => editQueuedPrompt(prompt.id)}
              onDelete={() => deleteQueuedPrompt(prompt.id)}
            >
              <QueuedPromptTextButton prompt={prompt} onEdit={() => editQueuedPrompt(prompt.id)} />
            </QueuedPromptRow>
          ))}
        </ChatComposerQueue>
      ) : null}
      {contextWindowFull ? (
        <div className="composer-context-window-warning" role="alert">
          {contextWindowFullMessage}
        </div>
      ) : null}
      {lowMemoryQueuePause || composerErrorOverlay ? (
        <div className="composer-error-popover" role="alert">
          {lowMemoryQueuePause ? outOfMemoryMessage(lowMemoryQueuePause) : composerErrorOverlay}
        </div>
      ) : null}
      <ComposerPrimitive.AttachmentDropzone className="composer-dropzone">
        <ComposerPrimitive.Root className="composer" data-input-kind="chatComposer">
          <RejectedAttachmentChips chips={rejectedChips} onDismiss={(id) => setRejectedChips((chips) => withoutRejectedChip(chips, id))} />
          {longPaste.offer}
          <ComposerPrimitive.Attachments components={{ Attachment: ComposerAttachmentChip }} />
          {imageNote ? <p className="composer-capability-note" role="note">{imageNote}</p> : null}
          <ChatAttachButton
            disabled={disabled || transcribing}
            attachmentCount={composerAttachmentCount}
            onFiles={addComposerFiles}
            onCapturedPages={async (pages) => {
              // One source linked to this chat with every page; one chip on the composer (D1, D9).
              const { remoteId } = await aui.threadListItem().initialize()
              attachImageSource(await windowSourcePageStore(vaultPath).createImageSource({ pages, links: { chatId: remoteId } }))
            }}
            onReference={(reference) => onChatContextStateChange?.(chatContextWithReference(chatContextState, reference))}
            onSourceChip={(chip) => {
              if (aui.composer().getState().attachments.length >= maxChatAttachments) {
                setRejectedChips((chips) => withRejectedChip(chips, chatAttachmentLimitMessage))
                return
              }
              void aui.composer().addAttachment({
                id: `source_chip_${chip.sourceId}_${nowMs().toString(36)}_${randomIdText(4)}`,
                type: 'document',
                name: chip.title,
                contentType: 'text/plain',
                content: [sourceChipPart(chip)],
              })
            }}
            onImageSource={attachImageSource}
            onRemoveAll={() => { void aui.composer().clearAttachments() }}
          />
          <div className={contextControls ? 'composer-input-wrap has-context' : 'composer-input-wrap'}>
            <ComposerPrimitive.Input
              ref={handleComposerInputRef}
              aria-label="Message"
              disabled={disabled}
              placeholder="Type a message or slash command"
              minRows={1}
              maxRows={8}
              submitOnEnter={!isMobileChatComposer}
              {...composerMenuKeys?.fieldProps}
              onKeyDownCapture={handleComposerKeyDown}
              onPaste={longPaste.onPaste}
              onFocus={(event) => {
                lastComposerFocusAtRef.current = nowMs()
                recordChatScrollDiagnostic('composer_focus', {
                  composerInstanceId,
                  composerTextLength: composerText.length,
                  activeElementTag: document.activeElement instanceof HTMLElement ? document.activeElement.tagName.toLowerCase() : null,
                  activeElement: diagnosticForElement(document.activeElement),
                  targetTag: event.currentTarget.tagName.toLowerCase(),
                  target: diagnosticForElement(event.currentTarget),
                  isRunning,
                  disabled,
                  inputDisabled: event.currentTarget.disabled,
                  inputReadOnly: event.currentTarget.readOnly,
                  lastPointer: lastPointerRef.current,
                  metrics: chatScrollMetrics(document.querySelector<HTMLElement>('.active-chat-panel .messages')),
                })
              }}
              onBlur={(event) => {
                recordChatScrollDiagnostic('composer_blur', {
                  composerInstanceId,
                  composerTextLength: composerText.length,
                  relatedTargetTag: event.relatedTarget instanceof HTMLElement ? event.relatedTarget.tagName.toLowerCase() : null,
                  relatedTargetClass: diagnosticForElement(event.relatedTarget)?.className,
                  relatedTargetAction: diagnosticForElement(event.relatedTarget)?.action,
                  relatedTarget: diagnosticForElement(event.relatedTarget),
                  activeElementTag: document.activeElement instanceof HTMLElement ? document.activeElement.tagName.toLowerCase() : null,
                  activeElement: diagnosticForElement(document.activeElement),
                  target: diagnosticForElement(event.currentTarget),
                  inputConnected: event.currentTarget.isConnected,
                  inputDisabled: event.currentTarget.disabled,
                  inputReadOnly: event.currentTarget.readOnly,
                  isRunning,
                  disabled,
                  millisecondsSinceFocus: nowMs() - lastComposerFocusAtRef.current,
                  lastPointer: lastPointerRef.current,
                  metrics: chatScrollMetrics(document.querySelector<HTMLElement>('.active-chat-panel .messages')),
                })
              }}
            />
            {contextControls}
          </div>
          {platformRuntimePolicy().capabilities.speechCapture ? (
            <button
              disabled={disabled || transcribing}
              className={cx('button-base button-icon-action button-borderless', recording && 'recording button-recording')}
              type="button"
              data-composer-action="record"
              aria-label={recording ? 'Stop recording' : 'Record audio'}
              onPointerDown={handleRecordPointerDown}
              onPointerUp={handleRecordPointerUp}
              onPointerCancel={handleRecordPointerCancel}
              onClick={handleRecordClick}
            >
              {recording ? <Square size={20} /> : <Mic size={20} />}
            </button>
          ) : null}
          <button
            type="button"
            className={cx('button-base button-icon-action button-borderless button-no-sticky-focus', !queue.dequeueEnabled && 'dequeue-paused button-selected')}
            data-composer-action="dequeue"
            aria-pressed={!queue.dequeueEnabled}
            aria-label={queue.dequeueEnabled ? 'Pause queued messages' : 'Resume queued messages'}
            data-tooltip={queue.dequeueEnabled ? 'Pause queued messages' : 'Resume queued messages'}
            disabled={disabled || contextWindowFull}
            onPointerDown={preserveFocusedComposerPointer}
            onClick={toggleDequeueEnabled}
          >
            {queue.dequeueEnabled ? <Pause size={18} /> : <Play size={18} />}
          </button>
          {isRunning ? (
            <button
              type="button"
              className="button-base button-icon-action button-borderless button-no-sticky-focus"
              disabled={disabled || contextWindowFull}
              aria-label="Stop response"
              data-composer-action="stop"
              onPointerDown={preserveFocusedComposerPointer}
              onClick={stopResponse}
            >
              <Square size={18} />
            </button>
          ) : null}
          {recording || transcribing ? (
            <button
              type="button"
              className="button-base button-icon-action button-borderless button-no-sticky-focus"
              disabled={disabled || contextWindowFull}
              aria-label="Send"
              data-composer-action="send"
              onPointerDown={preserveFocusedComposerPointer}
              onClick={() => {
                void (async () => {
                  if (await ensureCanStartMobileMlxGeneration()) onSubmitDuringDictation()
                })()
              }}
            >
              <ArrowUp size={18} />
            </button>
          ) : (
            <button
              type="button"
              className="button-base button-icon-action button-borderless button-no-sticky-focus"
              disabled={disabled || contextWindowFull}
              aria-label="Send"
              data-composer-action="send"
              onPointerDown={preserveFocusedComposerPointer}
              onClick={() => {
                void (async () => {
                  await submitOrQueueComposerText()
                })()
              }}
            >
              <ArrowUp size={18} />
            </button>
          )}
        </ComposerPrimitive.Root>
      </ComposerPrimitive.AttachmentDropzone>
    </ChatComposer>
  )
}

function useChatComposerFooterMetrics(
  viewportRef: RefObject<HTMLDivElement | null>,
  footerRef: RefObject<HTMLDivElement | null>,
) {
  const [height, setHeight] = useState(0)
  const lastHeightRef = useRef<number | null>(null)

  useEffect(() => {
    const viewport = viewportRef.current
    const footer = footerRef.current
    if (!viewport || !footer) return undefined

    let frame = 0
    const update = () => {
      frame = 0
      const shell = footer.querySelector<HTMLElement>('.assistant-composer-shell')
      const measuredElement = shell ?? footer
      const height = Math.ceil(measuredElement.getBoundingClientRect().height)
      if (lastHeightRef.current === height) return
      lastHeightRef.current = height
      viewport.style.setProperty('--chat-composer-footer-height', `${height}px`)
      setHeight(height)
    }
    const scheduleUpdate = () => {
      if (frame) return
      frame = window.requestAnimationFrame(update)
    }

    const shell = footer.querySelector<HTMLElement>('.assistant-composer-shell')
    const stopResize = observeResize(shell ? [footer, shell] : [footer], scheduleUpdate)
    scheduleUpdate()

    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      stopResize()
      viewport.style.removeProperty('--chat-composer-footer-height')
      lastHeightRef.current = null
      setHeight(0)
    }
  }, [footerRef, viewportRef])

  return height
}

function AssistantThread({
  threadId,
  disabled,
  readOnly = null,
  onContinued,
  recording,
  transcribing,
  dictationReadout,
  onToggleRecording,
  onSubmitDuringDictation,
  transcribedText,
  onTranscribedTextConsumed,
  sendAfterTranscript,
  onSendAfterTranscript,
  contextControls,
  promptHistory,
  slashModelOptions,
  onChooseSlashModel,
  chatContextState,
  queueModel,
  contextWindowKey,
  onChatContextStateChange,
  onCreateTaskSuggestions,
  onCreateNoteFromMessage,
  onCreateTaskFromMessage,
  onCreateTaskWithNoteFromMessage,
  linkedObjects = emptyChatLinkedObjectsModel,
  linkedObjectsVisible = false,
  onCloseLinkedObjects,
  onOpenLinkedObject,
  onOpenLinkedObjectContextMenu,
  onUpdateLinkedObjectText,
  scrollToMessageId,
  onScrolledToMessage,
}: AssistantRuntimeChatProps) {
  const aui = useAui()
  const chatDrop = useChatDropOverlay(disabled || readOnly !== null, useAddComposerFiles())
  const deviceClass = useDeviceClass()
  const { vaultPath } = useAssistantRuntimeContext()
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const messagesRef = useRef<HTMLDivElement | null>(null)
  const threadMessages = useThreadMessages()
  const currentRemoteId = useCurrentThreadRemoteId()
  const continueChat = useChatContinue()
  const [continuing, setContinuing] = useState(false)
  async function continueHere() {
    if (!continueChat || !currentRemoteId || continuing) return
    setContinuing(true)
    try {
      const newId = await continueChat(currentRemoteId)
      if (!newId) return
      if (onContinued) {
        onContinued(newId)
        return
      }
      await aui.threads().reload()
      aui.threads().switchToThread(newId)
    } finally {
      setContinuing(false)
    }
  }
  const messageWindow = useChatMessageWindow(currentRemoteId, { root: vaultPath, pageSize: 100 })
  const [chatQueue, setChatQueue] = useState<VaultChatQueue>(defaultChatQueue)
  const contextWindowStatus = chatQueue.contextWindow
  const contextWindowFull = Boolean(contextWindowStatus?.contextFull && contextWindowStatus.key === contextWindowKey)
  const persistedPromptHistory = useMemo(() => userPromptHistoryFromMessages(threadMessages), [threadMessages])
  const combinedPromptHistory = useMemo(() => mergePromptHistory(promptHistory, persistedPromptHistory), [persistedPromptHistory, promptHistory])
  const isRunning = useThreadIsRunning()
  const composerFooterHeight = useChatComposerFooterMetrics(viewportRef, footerRef)
  useInitialChatScrollToLatest(messagesRef, threadId, threadMessages)
  useChatFollowBottom(messagesRef, threadMessages, isRunning)
  useChatReplyAnnouncement(threadMessages, isRunning)
  useEffect(() => {
    if (!scrollToMessageId) return
    const root = messagesRef.current
    const escaped = CSS.escape(scrollToMessageId)
    const message = root?.querySelector(`[data-message-id="${escaped}"]`) as HTMLElement | null
    if (!message) return
    recordChatScrollDiagnostic('scroll_to_message_requested', {
      messageId: scrollToMessageId,
      before: chatScrollMetrics(root),
    })
    message.scrollIntoView({ block: 'start' })
    recordChatScrollDiagnostic('scroll_to_message_after', {
      messageId: scrollToMessageId,
      after: chatScrollMetrics(root),
    })
    onScrolledToMessage?.(scrollToMessageId)
  }, [onScrolledToMessage, scrollToMessageId, threadMessages])
  const updateChatQueue = useCallback((nextQueue: VaultChatQueue | ((current: VaultChatQueue) => VaultChatQueue)) => {
    setChatQueue((current) => typeof nextQueue === 'function' ? nextQueue(current) : nextQueue)
  }, [])
  useEffect(() => {
    if (!contextWindowKey) return
    const latestAssistant = [...threadMessages].reverse().find((message) => message.role === 'assistant')
    const modelResponse = latestAssistant?.metadata?.custom?.model_response
    const contextWindow = contextWindowFromModelResponse(modelResponse)
    if (!contextWindow) return
    const isFull = modelResponseReportsContextFull(modelResponse)
    let disposed = false
    queueMicrotask(() => {
      if (disposed) return
      updateChatQueue((current) => {
        if (isFull) {
          if (
            current.contextWindow?.key === contextWindowKey
            && current.contextWindow.contextFull
            && deepEqual(current.contextWindow.metadata ?? {}, contextWindow)
          ) return current
          const nextContextWindow = {
            key: contextWindowKey,
            contextFull: true,
            message: contextWindowFullMessage,
            metadata: contextWindow,
            updatedAt: nowDate().toISOString(),
          }
          return { ...current, contextWindow: nextContextWindow }
        }
        if (current.contextWindow?.key === contextWindowKey && current.contextWindow.contextFull) {
          return { ...current, contextWindow: { key: contextWindowKey, contextFull: false, metadata: contextWindow, updatedAt: nowDate().toISOString() } }
        }
        return current
      })
    })
    return () => { disposed = true }
  }, [contextWindowKey, threadMessages, updateChatQueue])
  useEffect(() => {
    if (!contextWindowKey) return
    let disposed = false
    queueMicrotask(() => {
      if (disposed) return
      updateChatQueue((current) => {
        if (!current.contextWindow?.contextFull) return current
        if (current.contextWindow.key === contextWindowKey) return current
        return { ...current, contextWindow: { key: contextWindowKey, contextFull: false, updatedAt: nowDate().toISOString() } }
      })
    })
    return () => { disposed = true }
  }, [contextWindowKey, updateChatQueue])
  const appendToComposer = useCallback((text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const currentText = aui.composer().getState().text.trimEnd()
    const nextText = [currentText, trimmed].filter(Boolean).join('\n')
    aui.composer().setText(nextText)
  }, [aui])
  const showLinkedObjectsDrawer = linkedObjectsVisible && isPhoneDeviceClass(deviceClass)
  const linkedObjectsContext = useMemo(() => ({
    model: linkedObjects,
    visible: linkedObjectsVisible && !showLinkedObjectsDrawer,
    onOpenObject: onOpenLinkedObject,
    onOpenContextMenu: onOpenLinkedObjectContextMenu,
    onUpdateText: onUpdateLinkedObjectText,
  }), [linkedObjects, linkedObjectsVisible, onOpenLinkedObject, onOpenLinkedObjectContextMenu, onUpdateLinkedObjectText, showLinkedObjectsDrawer])
  const loadOlderMessages = useCallback(async () => {
    const element = messagesRef.current
    const previousHeight = element?.scrollHeight ?? 0
    const previousTop = element?.scrollTop ?? 0
    recordChatScrollDiagnostic('load_older_start', {
      previousHeight: Math.round(previousHeight),
      previousTop: Math.round(previousTop),
      metrics: chatScrollMetrics(element),
    })
    const page = await messageWindow.loadOlder()
    if (!page || page.messages.length === 0) return
    const exported = aui.thread().export()
    const olderIds = new Set(page.messages.map((item) => item.message.id))
    aui.thread().import({
      ...exported,
      messages: [
        ...page.messages,
        ...exported.messages.filter((item) => !olderIds.has(item.message.id)),
      ],
      headId: exported.headId ?? exported.messages.at(-1)?.message.id,
    })
    const scheduleFrame = requestFrame
    scheduleFrame(() => {
      if (!element) return
      const nextTop = previousTop + Math.max(0, element.scrollHeight - previousHeight)
      recordChatScrollDiagnostic('load_older_scroll_anchor_before', {
        previousHeight: Math.round(previousHeight),
        nextHeight: Math.round(element.scrollHeight),
        previousTop: Math.round(previousTop),
        nextTop: Math.round(nextTop),
        loadedMessages: page.messages.length,
        metrics: chatScrollMetrics(element),
      })
      element.scrollTop = previousTop + Math.max(0, element.scrollHeight - previousHeight)
      recordChatScrollDiagnostic('load_older_scroll_anchor_after', {
        loadedMessages: page.messages.length,
        metrics: chatScrollMetrics(element),
      })
    })
  }, [aui, messageWindow])
  // Messages that arrive by sync (the window reads the file again) join the open thread. A run in progress, or an edit
  // in progress on a chat this device owns, is never overwritten (finding 8).
  const windowMessages = messageWindow.arrived
  useEffect(() => {
    if (isRunning || windowMessages.length === 0) return
    if (readOnly === null && aui.composer().getState().text.trim()) return
    const exported = aui.thread().export()
    const known = new Set(exported.messages.map((item) => item.message.id))
    // Only messages that hang from the thread (or from one that arrived before them) are added.
    const arrived = windowMessages.filter((item) => {
      if (known.has(item.message.id)) return false
      if (item.parentId !== null && !known.has(item.parentId)) return false
      known.add(item.message.id)
      return true
    })
    if (arrived.length === 0 || exported.messages.length === 0) return
    aui.thread().import({
      ...exported,
      messages: [...exported.messages, ...arrived],
      headId: arrived.at(-1)?.message.id,
    })
  }, [aui, isRunning, readOnly, windowMessages])
  const threadMessageIds = useMemo(() => threadMessages.map((message) => message.id), [threadMessages])
  const virtualizeMessages = shouldVirtualizeChatMessages({ isMobile: isMobileDeviceClass(deviceClass), count: threadMessages.length })
  const hasRunningAssistantPlaceholder = useMemo(() => (
    isRunning && threadMessages.some((message) => isEmptyAssistantMessage(message))
  ), [isRunning, threadMessages])

  return (
    <ChatReadOnlyContext.Provider value={readOnly !== null}>
    <ChatComposerAppendContext.Provider value={appendToComposer}>
      <ChatTaskSuggestionActionsContext.Provider value={readOnly ? null : onCreateTaskSuggestions ?? null}>
        <ChatMessageClipActionsContext.Provider value={{ onCreateNoteFromMessage, onCreateTaskFromMessage, onCreateTaskWithNoteFromMessage }}>
          <ChatLinkedObjectsContext.Provider value={linkedObjectsContext}>
            <ChatContextLoader disabled={disabled} threadId={threadId} onChange={onChatContextStateChange} />
            <ChatQueuePersistence disabled={disabled || readOnly !== null} threadId={threadId} queue={chatQueue} onChange={updateChatQueue} />
            <ChatEventAutosave disabled={disabled || readOnly !== null} threadId={threadId} context={chatContextState} />
            <ComposerSync
              text={transcribedText}
              onConsumed={onTranscribedTextConsumed}
              sendAfterSync={sendAfterTranscript}
              onSendAfterSync={onSendAfterTranscript}
              queue={chatQueue}
              onQueueChange={updateChatQueue}
              chatContextState={chatContextState}
              queueModel={queueModel}
            />
            <ThreadPrimitive.Root className="assistant-thread" {...chatDrop.dropProps}>
              {chatDrop.overlay}
              <ThreadPrimitive.Viewport className="assistant-thread-viewport" ref={viewportRef}>
                {/* A11-5: the thread is a log that announces added messages, never streaming text (busy while a reply runs); the finished reply is announced once by useChatReplyAnnouncement. */}
                <div className="messages" ref={messagesRef} role="log" aria-live="polite" aria-relevant="additions" aria-busy={isRunning || undefined}>
                  {linkedObjectsVisible && !showLinkedObjectsDrawer ? <ChatLinkedObjectsSummary items={linkedObjects.contextItems} onOpenObject={(reference) => onOpenLinkedObject?.(reference)} /> : null}
                  {messageWindow.loadingInitial && threadMessages.length === 0 ? <ProgressIndicator label="Loading messages…" className="chat-message-loading" /> : null}
                  {messageWindow.error ? <p className="chat-message-error" role="alert">{messageWindow.error.message}</p> : null}
                  {messageWindow.unreadableCount > 0 ? <p className="chat-message-error" role="status">{messageWindow.unreadableCount} {messageWindow.unreadableCount === 1 ? 'message' : 'messages'} couldn't be read. The chat file still holds them.</p> : null}
                  <ChatMessageVirtualList
                    count={threadMessages.length}
                    messageIds={threadMessageIds}
                    scrollRef={messagesRef}
                    hasOlder={messageWindow.hasOlder}
                    loadingOlder={messageWindow.loadingOlder}
                    onLoadOlder={loadOlderMessages}
                    components={{ Message: ThreadMessage }}
                    bottomInset={composerFooterHeight}
                    virtualize={virtualizeMessages}
                  />
                  <AssistantWorkingMessage hidden={hasRunningAssistantPlaceholder} />
                </div>
                {showLinkedObjectsDrawer ? (
                  <ChatLinkedObjectsDrawer
                    model={linkedObjects}
                    onClose={() => onCloseLinkedObjects?.()}
                    onOpenObject={(reference) => onOpenLinkedObject?.(reference)}
                    onOpenContextMenu={onOpenLinkedObjectContextMenu}
                  />
                ) : null}
                <ChatScrollControls scrollRef={messagesRef} />
                <ThreadPrimitive.ViewportFooter className="assistant-viewport-footer" ref={footerRef} data-has-queue={chatQueue.items.length > 0 || undefined}>
                  <ChatScrollToLatest scrollRef={messagesRef} />
                  {readOnly ? (
                    <>
                      {contextControls}
                      {readOnly.deviceName ? <ChatReadOnlyBanner deviceName={readOnly.deviceName} busy={continuing} onContinue={() => void continueHere()} /> : null}
                    </>
                  ) : <AssistantComposer
                    disabled={disabled}
                    recording={recording}
                    transcribing={transcribing}
                    dictationReadout={dictationReadout}
                    onToggleRecording={onToggleRecording}
                    onSubmitDuringDictation={onSubmitDuringDictation}
                    promptHistory={combinedPromptHistory}
                    contextControls={contextControls}
                    slashModelOptions={slashModelOptions}
                    onChooseSlashModel={onChooseSlashModel}
                    chatContextState={chatContextState}
                    queueModel={queueModel}
                    onChatContextStateChange={onChatContextStateChange}
                    contextWindowKey={contextWindowKey}
                    contextWindowFull={contextWindowFull}
                    queue={chatQueue}
                    onQueueChange={updateChatQueue}
                  />}
                </ThreadPrimitive.ViewportFooter>
              </ThreadPrimitive.Viewport>
            </ThreadPrimitive.Root>
          </ChatLinkedObjectsContext.Provider>
        </ChatMessageClipActionsContext.Provider>
      </ChatTaskSuggestionActionsContext.Provider>
    </ChatComposerAppendContext.Provider>
    </ChatReadOnlyContext.Provider>
  )
}

/**
 * The assistant-ui runtime loads as its own chunk (AssistantRuntimeBoundary); the chat renders
 * once the runtime client is available and shows the shared loader until then.
 */
export function AssistantChat(props: AssistantChatProps) {
  if (!useAssistantRuntimeReady()) return <ProgressIndicator label="Loading chat…" className="lazy-panel-placeholder" />
  return <LoadedAssistantChat {...props} />
}

function LoadedAssistantChat({
  threadId,
  scopeThread = false,
  disabled,
  readOnly,
  onContinued,
  recording,
  transcribing,
  dictationReadout,
  onToggleRecording,
  onSubmitDuringDictation,
  transcribedText,
  onTranscribedTextConsumed,
  sendAfterTranscript,
  onSendAfterTranscript,
  contextControls,
  slashModelOptions,
  onChooseSlashModel,
  chatContextState,
  queueModel,
  contextWindowKey,
  onChatContextStateChange,
  onCreateTaskSuggestions,
  onCreateNoteFromMessage,
  onCreateTaskFromMessage,
  onCreateTaskWithNoteFromMessage,
  linkedObjects,
  linkedObjectsVisible,
  onCloseLinkedObjects,
  onOpenLinkedObject,
  onOpenLinkedObjectContextMenu,
  onUpdateLinkedObjectText,
  scrollToMessageId,
  onScrolledToMessage,
}: AssistantChatProps) {
  const { promptHistory } = useAssistantRuntimeContext()
  const thread = (
    <AssistantThread
      threadId={threadId}
      disabled={disabled}
      readOnly={readOnly}
      onContinued={onContinued}
      recording={recording}
      transcribing={transcribing}
      dictationReadout={dictationReadout}
      onToggleRecording={onToggleRecording}
      onSubmitDuringDictation={onSubmitDuringDictation}
      transcribedText={transcribedText}
      onTranscribedTextConsumed={onTranscribedTextConsumed}
      sendAfterTranscript={sendAfterTranscript}
      onSendAfterTranscript={onSendAfterTranscript}
      promptHistory={promptHistory}
      contextControls={contextControls}
      slashModelOptions={slashModelOptions}
                    onChooseSlashModel={onChooseSlashModel}
      chatContextState={chatContextState}
      queueModel={queueModel}
      contextWindowKey={contextWindowKey}
      onChatContextStateChange={onChatContextStateChange}
      onCreateTaskSuggestions={onCreateTaskSuggestions}
      onCreateNoteFromMessage={onCreateNoteFromMessage}
      onCreateTaskFromMessage={onCreateTaskFromMessage}
      onCreateTaskWithNoteFromMessage={onCreateTaskWithNoteFromMessage}
      linkedObjects={linkedObjects}
      linkedObjectsVisible={linkedObjectsVisible}
      onCloseLinkedObjects={onCloseLinkedObjects}
      onOpenLinkedObject={onOpenLinkedObject}
      onOpenLinkedObjectContextMenu={onOpenLinkedObjectContextMenu}
      onUpdateLinkedObjectText={onUpdateLinkedObjectText}
      scrollToMessageId={scrollToMessageId}
      onScrolledToMessage={onScrolledToMessage}
    />
  )
  return threadId && scopeThread ? <ScopedThreadProvider threadId={threadId}>{thread}</ScopedThreadProvider> : thread
}
