import { useEffect, useState, type ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import { loadVaultChatMetadata } from '../services/chatVault'

type SourceChatReferenceDisplayProps = {
  chatId?: string
  messageId?: string
  title?: string
  vaultPath?: string
  onOpenChat: (chatId: string) => void
  onOpenChatMessage: (chatId: string, messageId: string) => void
}

export function SourceChatReferenceDisplay({
  chatId,
  messageId,
  title,
  vaultPath,
  onOpenChat,
  onOpenChatMessage,
}: SourceChatReferenceDisplayProps): ReactNode {
  const metadataKey = `${vaultPath ?? ''}:${chatId ?? ''}:${title ?? ''}`
  const [metadataTitle, setMetadataTitle] = useState<{ key: string; title: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    if (!chatId || !vaultPath) return undefined
    if (sourceChatTitle(title, chatId) !== chatId) return undefined
    void (async () => {
      try {
        const metadata = await loadVaultChatMetadata(vaultPath, chatId)
        if (!cancelled) setMetadataTitle({ key: metadataKey, title: metadata?.title?.trim() ?? '' })
      } catch {
        if (!cancelled) setMetadataTitle({ key: metadataKey, title: '' })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [chatId, metadataKey, title, vaultPath])
  if (!chatId) return null
  const resolvedMetadataTitle = metadataTitle?.key === metadataKey ? metadataTitle.title : ''
  const displayTitle = sourceChatTitle(resolvedMetadataTitle || title, chatId)
  return (
    <div className="schema-field source-chat-reference-field">
      <span className="sr-only">From chat</span>
      <button
        type="button"
        className="field-control schema-icon-control source-chat-reference-control"
        aria-label={`Open chat ${displayTitle}`}
        onClick={() => messageId ? onOpenChatMessage(chatId, messageId) : onOpenChat(chatId)}
      >
        <span className="schema-control-icon"><MessageSquare aria-hidden="true" /></span>
        <span className="source-chat-reference-title">{displayTitle}</span>
      </button>
    </div>
  )
}

function sourceChatTitle(title: string | undefined, chatId: string) {
  const trimmed = title?.trim()
  if (trimmed && trimmed !== chatId) return trimmed
  return chatId
}
