export type ChatSearchResult = {
  remoteId: string
  title: string
  preview: string
}

export function textFromMessageContent(content: unknown): string[] {
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []
  return content.flatMap((part) => {
    if (!part || typeof part !== 'object') return []
    const record = part as Record<string, unknown>
    return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
  })
}

export function chatSearchBodyFromVaultMessages(messages: Array<{ content?: unknown } & Record<string, unknown>>) {
  return messages.flatMap((message) => textFromMessageContent(message.content)).join(' ')
}

/** The chat list's project filter value for chats with no project (a read-model filter, READ-1). */
export const chatNoProjectFilterValue = '__none'

/** A chat with no title of its own. Stored and shown as this one word pair, so nothing matches it by string. */
export const untitledChatTitle = 'New Chat'
