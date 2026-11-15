import { useAui } from '@assistant-ui/react'
import { MessageSquare, MessageSquareText, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { formatLocalMessageTimestamp } from '../domain/dateDisplay'
import { singleChatDeleteLabel } from '../app/objectRemove'
import { useChatDelete } from '../app/contexts/ChatRuntimeContextHooks'
import { renameVaultChat, saveVaultChatRepository } from '../services/chatVault'
import { renameTargetProps } from '../app/renameFlow'
import { TextInput } from './TextInput'
import { PanelIconButton } from './PanelIconButton'
import { ScopedThreadProvider } from './AssistantChatRuntime'
import { useCurrentThreadRemoteId, useCurrentThreadTitle, useThreadMessages } from './assistantChatRuntimeHooks'
import { chatTabTitleText, useChatDisplayTitle } from './assistantChatChromeModel'
import { logUiPromiseFailure, publishAppNotice } from '../app/appNoticeStore'
import { chatSaveFailedNotice } from '../domain/appNotices'
import { untitledChatTitle } from '../domain/chatSearch'

export function AssistantChatTabTitle({ chatId }: { chatId?: string } = {}) {
  const threadTitle = useChatDisplayTitle(chatId)
  const messages = useThreadMessages()
  const title = useCurrentThreadTitle()
  if (chatId) {
    const text = chatTabTitleText(threadTitle)
    return <>{text}</>
  }
  if (messages.length === 0) return <>New Chat</>
  const text = title?.trim() || untitledChatTitle
  return <>{text}</>
}

/** iPhone: pushes the active chat panel's live title (the SAME source as the desktop tab above) to
 *  the native nav bar. Renders nothing; must be mounted under AssistantRuntimeBoundary so it can read
 *  the thread store — which is why the pure workspacePanelTitle path (above that boundary) can't do it. */
export function PhoneChatNavTitle({ chatId, systemImage = 'message' }: { chatId: string; systemImage?: string }) {
  const title = chatTabTitleText(useChatDisplayTitle(chatId))
  useEffect(() => {
    let disposed = false
    void import('../platform/capacitorPlatformApi').then(({ PoutineNavBar }) => {
      if (disposed) return
      void PoutineNavBar.setTitle({ title, systemImage })
    }).catch((error: unknown) => logUiPromiseFailure(error))
    return () => { disposed = true }
  }, [title, systemImage])
  return null
}

export function AssistantChatTabIcon({ size = 14 }: { size?: number }) {
  const messages = useThreadMessages()
  return messages.length > 0 ? <MessageSquareText size={size} /> : <MessageSquare size={size} />
}

function AssistantChatHeaderSummaryContent() {
  const messages = useThreadMessages()
  const firstMessage = messages[0]
  const latestMessage = messages.at(-1)
  const parts = [
    formatChatMessageCount(messages.length),
    firstMessage ? formatLocalMessageTimestamp(firstMessage.createdAt) : '',
    latestMessage ? formatLocalMessageTimestamp(latestMessage.createdAt) : '',
  ].filter(Boolean)

  return <span className="panel-title-meta" aria-label="Chat message summary">{parts.join(' · ')}</span>
}

export function AssistantChatHeaderSummary({ chatId }: { chatId?: string } = {}) {
  const summary = <AssistantChatHeaderSummaryContent />
  return chatId ? <ScopedThreadProvider threadId={chatId}>{summary}</ScopedThreadProvider> : summary
}

export function AssistantChatDeleteAction({ disabled }: { disabled: boolean }) {
  const aui = useAui()
  const title = useCurrentThreadTitle(untitledChatTitle)
  const remoteId = useCurrentThreadRemoteId()
  const chatDelete = useChatDelete()

  async function deleteChat() {
    if (!remoteId || !chatDelete) return
    if ((await chatDelete.confirmAndDelete([remoteId], singleChatDeleteLabel(title))).length === 0) return
    aui.threads().switchToNewThread()
    await aui.threads().reload()
  }

  return (
    <PanelIconButton className="panel-delete-button" disabled={disabled || !remoteId} label="Delete" title="Delete" onClick={() => void deleteChat()}>
      <Trash2 size={15} />
    </PanelIconButton>
  )
}

/** The chat's title field (the Rename command's target): Enter or blur saves it; a chat with no file yet gets one. */
export function AssistantChatTitleField({ vaultPath, chatId, title, disabled, onRenamed }: {
  vaultPath: string
  chatId: string
  title: string
  disabled: boolean
  onRenamed: () => void
}) {
  const [draft, setDraft] = useState<{ base: string; value: string }>({ base: title, value: title })
  const value = draft.base === title ? draft.value : title
  function commit() {
    const next = value.trim()
    if (!next || next === title) {
      setDraft({ base: title, value: title })
      return
    }
    void (async () => {
      if (!(await renameVaultChat(vaultPath, chatId, next))) {
        await saveVaultChatRepository(vaultPath, chatId, { messages: [] }, next)
      }
      onRenamed()
    })().catch((error: unknown) => {
      logUiPromiseFailure(error)
      publishAppNotice(chatSaveFailedNotice(chatId, 'name', error))
      setDraft({ base: title, value: title })
    })
  }
  return (
    <TextInput
      {...renameTargetProps()}
      className="chat-title-field"
      label="Chat name"
      placeholder="Chat name"
      disabled={disabled}
      value={value}
      onChange={(next) => setDraft({ base: title, value: next })}
      onBlur={commit}
    />
  )
}

function formatChatMessageCount(count?: number) {
  if (count === undefined) return ''
  return count === 1 ? '1 message' : `${count} messages`
}
