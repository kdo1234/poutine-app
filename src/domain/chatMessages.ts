import type { ChatMessage } from './types'
import { nowDate } from './dateKeys'

export function chatMessage(id: string, role: ChatMessage['role'], content: string, createdAt = nowDate().toISOString()): ChatMessage {
  return { id, role, content, createdAt }
}
