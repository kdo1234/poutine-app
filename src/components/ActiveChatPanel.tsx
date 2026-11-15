import { useCallback, useEffect, useMemo, useState, type ComponentProps, type Dispatch, type MouseEvent, type ReactNode, type SetStateAction } from 'react'
import { shellCallbacks } from '../app/actions/shellActions'
import { openObjectAction } from '../app/actions/objectActions'
import { Archive, ArchiveRestore, Hash, MessageSquare, Pin, PinOff, Text, Trash2 } from 'lucide-react'
import type { ObjectReferenceKind } from '../domain/objectReferences'
import type { ChatLinkedObjectItem, ChatLinkedObjectsModel } from '../app/chatLinkedObjects'
import { emptyChatLinkedObjectsModel } from '../app/chatLinkedObjects'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { closePanelActionOverflows } from '../app/panelActionOverflowEvents'
import { cx } from '../app/uiText'
import { PhoneActionBar } from './ObjectDetailPanel'
import { AssistantChatTitleField } from './AssistantChatChrome'
import { SharedPanelHeader } from './SharedPanelHeader'
import { sharedPanelHeaderOccupiesRow } from './sharedPanelHeaderLayout'
import { formattedMetadataDate, phoneActionBarItem, phoneCloseActionItem, type PhoneOverflowMetadata, type PhoneOverflowMetadataItem } from './phoneActionBarModel'
import { ChatContextControls } from './ChatContextControls'
import { AssistantChat } from './AssistantChat'
import { createFromChatMessageAction, createTasksFromChatSuggestionsAction } from '../app/actions/chatActions'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { chatLinkedObjectEditInlineEvent, ChatLinkedObjectsToggle } from './ChatLinkedObjects'
import { KeyboardAvoidingPanel } from './MobilePrimitives'
import { renderProjectLocationLine } from './projectLocationLine'
import { chatListChangedDetail, chatListChangedEvent, chatLockReason, loadVaultChatMetadata, setVaultChatArchived, setVaultChatPinned, setVaultChatProject, type VaultChatContext, type VaultChatMetadata } from '../services/chatVault'
import { objectSchemas } from '../domain/objectSchemas'
import type { ObjectReferenceResolution } from '../domain/referenceResolution'
import { projectBreadcrumbReference, type ProjectBreadcrumbRecordSource } from '../app/projectBreadcrumbRecords'
import { modelSelectKey, ollamaOptionPresets } from '../services/ai'
import { listRowItem } from './dockItem'
import { plainClickOpenMode } from '../app/openModeForClick'
import type { DockListItemKind, WorkspaceOpenMode, WorkspacePanel } from '../app/types'
import type { TranscriptionApi } from './panelComposition'
import { chatTabTitleText } from './assistantChatChromeModel'
import { singleChatDeleteLabel } from '../app/objectRemove'
import { useChatDelete } from '../app/contexts/ChatRuntimeContextHooks'
import { focusPanelOnPointerDown } from '../app/panelFocusEvents'
import type { ChatContextScope } from './useChatContext'
import { referenceDraftValueId } from '../domain/referenceDraft'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { logRuntimeError } from '../services/logger'
import { untitledChatTitle } from '../domain/chatSearch'
import type { ActionRegistry } from '../app/actions/actionRegistry'
import { runPanelAction } from '../app/panelLifecycle'

/** This chat's metadata file alone (never every chat's, READ-1); unknown while it can't be read. */
async function loadChatMetadata(vaultPath: string, chatId: string) {
  try {
    return await loadVaultChatMetadata(vaultPath, chatId) ?? undefined
  } catch (error) {
    logRuntimeError('vault.chat_metadata_read_failed', error)
    return undefined
  }
}

export interface ActiveChatPanelDeps {
  workspaceReady: boolean
  vaultPath: string
  /** The chat's project field resolves over the whole vault (read model). */
  references: ObjectReferenceResolution
  /** The shell's render-time read-model view (READ-7). */
  readModel: ProjectBreadcrumbRecordSource['readModel']
  workspacePanels: WorkspacePanel[]
  restoredChatPanelIds: Set<string>
  transcription: TranscriptionApi
  chatModelOptions: Array<{ key: string; label: string }>
  chatContextForChat: (chatId: string) => ChatContextScope
  chatMessageScrollTargets: Record<string, string>
  setChatMessageScrollTargets: Dispatch<SetStateAction<Record<string, string>>>
  setFocusedWorkspacePanelId: (id: string) => void
  navActions: ActionRegistry
  renderPanelFindBar: (panelId: string) => ReactNode
  renderPanelExpandAction: (panel: { id: string }) => ReactNode
  chatContextControlsPropsForChat: (chatId: string) => ComponentProps<typeof ChatContextControls>
  objectReferenceLabel: (id: string) => string
  copyText: (text: string) => void | Promise<void>
  restoreChatContextForChat: (chatId: string, context: VaultChatContext | undefined) => void
  updateLinkedObjectText?: (item: ChatLinkedObjectItem, text: string) => void | Promise<void>
  linkedObjectsVisibleByChatId: Record<string, boolean>
  setLinkedObjectsVisibleByChatId: Dispatch<SetStateAction<Record<string, boolean>>>
  linkedObjectsForChat?: (chatId: string) => ChatLinkedObjectsModel
  withoutRecordKey: (record: Record<string, string>, key: string) => Record<string, string>
}

export function ActiveChatPanel({ chatId, deps }: { chatId: string; deps: ActiveChatPanelDeps }): ReactNode {
  const {
    workspaceReady, vaultPath, transcription, chatModelOptions,
    chatContextForChat, chatMessageScrollTargets, setChatMessageScrollTargets, setFocusedWorkspacePanelId,
    navActions,
    renderPanelFindBar, chatContextControlsPropsForChat,
    objectReferenceLabel, copyText,
    restoreChatContextForChat, updateLinkedObjectText,
    linkedObjectsVisibleByChatId, setLinkedObjectsVisibleByChatId, linkedObjectsForChat, withoutRecordKey,
  } = deps
  const { openObjectContextMenuForTargets, openObjectChatMenu, openRawChatPanel } = useMemo(() => shellCallbacks(navActions), [navActions])
  const chatDelete = useChatDelete()
    const platform = usePlatformUiPolicy()
    const supportsInlineLinkedObjectEdit = !platform.isPhone
    const panelId = `chat:${chatId}`
    const dictation = transcription.composerDictation(chatId, {
      onlyOpenChat: deps.workspacePanels.filter((item) => item.type === 'chat').length === 1,
    })
    const findBar = renderPanelFindBar(panelId)
    const chatScope = chatContextForChat(chatId)
    const chatContextControlsProps = chatContextControlsPropsForChat(chatId)
    const chatModel = chatScope.chatModel
    const chatContextState = chatScope.chatContextState
    const [metadata, setMetadata] = useState<VaultChatMetadata | undefined>()
    // Which chat's file has been read: until then a chat is read-only, so a foreign chat never shows a composer for a moment.
    const [metadataLoadedFor, setMetadataLoadedFor] = useState<string | null>(null)
    const [chatProjectDraftState, setChatProjectDraftState] = useState({ base: '', value: '' })
    const linkedObjects = linkedObjectsForChat?.(chatId) ?? emptyChatLinkedObjectsModel
    const linkedObjectsVisible = linkedObjectsVisibleByChatId[chatId] === true
    const openLinkedObjectContextMenu = useCallback((event: MouseEvent<HTMLButtonElement>, item: ChatLinkedObjectItem) => {
      const kind = dockListKindForReference(item.kind)
      if (!kind) return
      // The menu's open rows place the object like any other object link (plain Open = new group).
      const openLinked = (mode: WorkspaceOpenMode = plainClickOpenMode) => openObjectAction(navActions, { kind: item.kind, id: item.id }, mode)
      const target = {
        kind,
        id: item.id,
        title: item.title,
        onGo: () => openLinked(),
        onOpenWithMode: openLinked,
        onEditInline: supportsInlineLinkedObjectEdit && item.source === 'message' && typeof item.editableText === 'string'
          ? () => dispatchTypedEvent(chatLinkedObjectEditInlineEvent, window, { detail: { kind: item.kind, id: item.id, sourceMessageId: item.sourceMessageId } })
          : undefined,
      }
      openObjectContextMenuForTargets(event, listRowItem({
        id: item.id,
        title: item.title,
        kind,
        open: (_id, mode) => openLinked(mode),
      }), [target], { source: 'chat-linked-object' })
    }, [openObjectContextMenuForTargets, navActions, supportsInlineLinkedObjectEdit])
    const linkedObjectsToggle = linkedObjects.totalCount > 0 ? (
      <ChatLinkedObjectsToggle
        count={linkedObjects.totalCount}
        pressed={linkedObjectsVisible}
        onToggle={() => setLinkedObjectsVisibleByChatId((current) => ({
          ...current,
          [chatId]: current[chatId] !== true,
        }))}
      />
    ) : null
    const refreshMetadata = useCallback(async () => {
      setMetadata(await loadChatMetadata(vaultPath, chatId))
      setMetadataLoadedFor(chatId)
    }, [chatId, vaultPath])

    useEffect(() => {
      let disposed = false
      const loadInitialMetadata = async () => {
        const nextMetadata = await loadChatMetadata(vaultPath, chatId)
        if (disposed) return
        setMetadata(nextMetadata)
        setMetadataLoadedFor(chatId)
      }
      void loadInitialMetadata()
      const handleChatListChanged = (event: Event) => {
        const detail = chatListChangedDetail(event)
        if (detail.remoteId && detail.remoteId !== chatId) return
        void refreshMetadata()
      }
      window.addEventListener(chatListChangedEvent, handleChatListChanged)
      return () => {
        disposed = true
        window.removeEventListener(chatListChangedEvent, handleChatListChanged)
      }
    }, [chatId, refreshMetadata, vaultPath])

    // A chat with no file is a new chat this device owns; a file started elsewhere is read-only here.
    const lockedTo = metadata ? chatLockReason(metadata) : null
    const readOnly = metadataLoadedFor !== chatId ? { deviceName: '' } : lockedTo !== null ? { deviceName: lockedTo } : null
    const lockTooltip = lockedTo !== null ? `Started on ${lockedTo}.` : undefined
    const isPinned = metadata?.pinned === true
    const isArchived = metadata?.archived === true
    const chatProjectId = metadata?.projectId ?? chatContextControlsProps.chatContextProjectId ?? ''
    const { records: chatProjectBreadcrumbRecords, resolver: chatProjectReferences } = projectBreadcrumbReference(chatProjectId, { references: deps.references, readModel: deps.readModel })
    const chatProjectField = objectSchemas.task.fields.find((field) => field.key === 'projectId')
    // The field holds the chat's project id (KIND-3); typed text that was never picked stays here, unresolved.
    const chatProjectValue = chatProjectDraftState.base === chatProjectId ? chatProjectDraftState.value : chatProjectId
    async function updateChatProject(projectId: string) {
      chatContextControlsProps.setChatContextProjectId(projectId)
      await setVaultChatProject(vaultPath, chatId, projectId || undefined)
      void refreshMetadata()
    }
    function changeChatProject(value: string) {
      setChatProjectDraftState({ base: chatProjectId, value })
      // A pick (an id) or a cleared field applies at once; unpicked text applies nothing.
      const projectId = referenceDraftValueId(value, 'project')
      if (projectId || !value.trim()) void updateChatProject(projectId)
    }
    const overflowActions = (
      <PhoneActionBar
        metadata={phoneChatMetadata(metadata)}
        actions={[
          phoneCloseActionItem(() => runPanelAction(navActions, 'panel.close', panelId)),
          phoneActionBarItem('pin', isPinned ? <PinOff size={18} /> : <Pin size={18} />, 'pin', isPinned ? 'Unpin' : 'Pin', { disabled: !workspaceReady || readOnly !== null, tooltip: lockTooltip, onClick: () => { void setVaultChatPinned(vaultPath, chatId, !isPinned) } }),
          phoneActionBarItem('archive', isArchived ? <ArchiveRestore size={18} /> : <Archive size={18} />, 'archivebox', isArchived ? 'Unarchive' : 'Archive', { disabled: !workspaceReady || readOnly !== null, tooltip: lockTooltip, onClick: () => { void setVaultChatArchived(vaultPath, chatId, !isArchived) } }),
          phoneActionBarItem('id', <Hash size={18} />, 'number', 'Copy ID', { disabled: !workspaceReady || !chatId, onClick: () => {
            closePanelActionOverflows()
            void copyText(chatId)
          } }),
          phoneActionBarItem('chat', <MessageSquare size={18} />, 'message', 'Messages', { disabled: !workspaceReady, onClick: (event) => void openObjectChatMenu(event, 'chat', chatId, objectReferenceLabel(chatId)) }),
          phoneActionBarItem('raw', <Text size={18} />, 'doc.text', 'Raw file', { disabled: !workspaceReady || !chatId, onClick: () => {
            closePanelActionOverflows()
            void openRawChatPanel(chatId, objectReferenceLabel(chatId))
          } }),
          phoneActionBarItem('delete', <Trash2 size={18} />, 'trash', 'Delete', { disabled: !workspaceReady, className: 'phone-overflow-item-danger', onClick: () => {
            // The one chat delete (D5): it also removes the attachments only this chat used.
            const pending = chatDelete?.confirmAndDelete([chatId], singleChatDeleteLabel(chatTabTitleText(metadata?.title ?? '')))
            if (pending !== undefined) void (async () => {
              try {
                const deleted = await pending
                if (deleted.length > 0) runPanelAction(navActions, 'panel.close', panelId)
              } catch (error: unknown) {
                return reportUiPromiseFailure(error)
              }
            })()
          } }),
        ]}
      />
    )
    // Link count, then actions. The phone cluster used to put actions first.
    const headerSlots = { title: 'Chat', findBar, linkCount: linkedObjectsToggle, actions: overflowActions }
    const hasHeader = sharedPanelHeaderOccupiesRow(platform.objectHeaderMode, headerSlots)

    return (
      <section className={cx('workspace-panel-card active-chat-panel', !hasHeader && 'workspace-panel-card-no-header')} aria-label="Current chat" data-chat-panel-id={chatId} onFocusCapture={() => setFocusedWorkspacePanelId(panelId)} onPointerDown={(event) => focusPanelOnPointerDown(event, () => setFocusedWorkspacePanelId(panelId))}>
        <SharedPanelHeader {...headerSlots} />
        <div className="panel-body screen-scroll screen-scroll-chat panel-body-chat">
          <div className="chat-panel-metadata-row">
            <AssistantChatTitleField
              vaultPath={vaultPath}
              chatId={chatId}
              title={metadata?.title || untitledChatTitle}
              disabled={!workspaceReady || readOnly !== null}
              onRenamed={() => void refreshMetadata()}
            />
            {chatProjectField ? renderProjectLocationLine({
              objectKey: `chat:${chatId}`,
              recordId: chatId,
              field: chatProjectField,
              refKind: 'project',
              draftFieldName: 'projectId',
              value: chatProjectValue,
              disabled: !workspaceReady || readOnly !== null,
              error: '',
              dictationId: `chat:${chatId}:project`,
              dictationLabel: 'chat project',
              labelForId: chatProjectReferences.labelFor,
              onValueChange: changeChatProject,
              projectRecords: chatProjectBreadcrumbRecords,
              label: 'Project',
              onOpenProject: (projectId, mode) => openObjectAction(navActions, { kind: 'project', id: projectId }, mode),
            }) : null}
          </div>
          <KeyboardAvoidingPanel mode="chat" className="active-chat-keyboard-panel">
            <AssistantChat
              threadId={chatId}
              scopeThread
              disabled={!workspaceReady}
              readOnly={readOnly}
              onContinued={(newId) => { openObjectAction(navActions, { kind: 'chat', id: newId }); runPanelAction(navActions, 'panel.close', panelId) }}
              recording={dictation.recording}
              transcribing={dictation.transcribing}
              dictationReadout={dictation.readout}
              onToggleRecording={dictation.toggle}
              onSubmitDuringDictation={dictation.submitDuringDictation}
              transcribedText={dictation.transcribedText}
              onTranscribedTextConsumed={dictation.consumeTranscribedText}
              sendAfterTranscript={dictation.sendAfterTranscript}
              onSendAfterTranscript={dictation.clearSendAfterTranscript}
              contextControls={<ChatContextControls {...chatContextControlsProps} workspaceReady={chatContextControlsProps.workspaceReady && readOnly === null} />}
              slashModelOptions={chatModelOptions}
              onChooseSlashModel={chatScope.setChatModelKey}
              chatContextState={chatContextState}
              queueModel={chatModel}
              contextWindowKey={`${modelSelectKey(chatModel)}:${ollamaOptionPresets.chat.num_ctx ?? 'default'}`}
              onChatContextStateChange={(context) => restoreChatContextForChat(chatId, context)}
              onCreateTaskSuggestions={(suggestions) => createTasksFromChatSuggestionsAction(navActions, suggestions)}
              onCreateNoteFromMessage={(clip) => createFromChatMessageAction(navActions, 'note', clip)}
              onCreateTaskFromMessage={(clip) => createFromChatMessageAction(navActions, 'task', clip)}
              onCreateTaskWithNoteFromMessage={(clip) => createFromChatMessageAction(navActions, 'task-with-note', clip)}
              linkedObjects={linkedObjects}
              linkedObjectsVisible={linkedObjectsVisible}
              onCloseLinkedObjects={() => setLinkedObjectsVisibleByChatId((current) => ({ ...current, [chatId]: false }))}
              onOpenLinkedObject={(reference) => openObjectAction(navActions, reference)}
              onOpenLinkedObjectContextMenu={openLinkedObjectContextMenu}
              onUpdateLinkedObjectText={supportsInlineLinkedObjectEdit ? updateLinkedObjectText : undefined}
              scrollToMessageId={chatMessageScrollTargets[chatId]}
              onScrolledToMessage={(messageId) => setChatMessageScrollTargets((current) => {
                if (current[chatId] !== messageId) return current
                return withoutRecordKey(current, chatId)
              })}
            />
          </KeyboardAvoidingPanel>
        </div>
      </section>
    )
}

function phoneChatMetadata(metadata?: VaultChatMetadata): PhoneOverflowMetadata {
  const items = [
    formattedMetadataDate('Updated', metadata?.updatedAt),
    formattedMetadataDate('Created', metadata?.createdAt),
    typeof metadata?.messageCount === 'number' ? { label: 'Messages', value: String(metadata.messageCount) } : null,
  ].filter((item): item is PhoneOverflowMetadataItem => Boolean(item))
  return { title: 'Chat', items }
}

function dockListKindForReference(kind: ObjectReferenceKind): DockListItemKind | null {
  if (kind === 'day') return null
  return kind
}
