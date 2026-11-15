import { useEffect, useState } from 'react'
import { logRuntimeError } from '../services/logger'
import { chatLockReason, loadVaultChatMetadata } from '../services/chatVault'

/** The device name when `chatId` is a chat this device doesn't own; null when it does, or when the chat isn't here (READ-3: its file decides). */
export async function chatOwnerLock(root: string, chatId: string | undefined): Promise<string | null> {
  if (!chatId) return null
  const chat = await loadVaultChatMetadata(root, chatId)
  return chat ? chatLockReason(chat) : null
}

export const sourceLockedMessage = (deviceName: string) => `This source belongs to a chat started on ${deviceName}, so it's read-only here.`

/** The device name locking a source's chat for this device, read from the chat's file (READ-3); null while unknown or when it's writable. */
export function useChatOwnerLock(root: string, chatId: string | undefined): string | null {
  const [lock, setLock] = useState<{ key: string; deviceName: string | null } | null>(null)
  const key = `${root}\n${chatId ?? ''}`
  useEffect(() => {
    let live = true
    void (async () => {
      let deviceName: string | null = null
      try {
        deviceName = await chatOwnerLock(root, chatId)
      } catch (error) {
        // An unreadable chat file shows no lock here; the save and delete paths read it again and refuse (READ-2).
        logRuntimeError('chat.source_lock_failed', error)
      }
      if (live) setLock({ key, deviceName })
    })()
    return () => { live = false }
  }, [root, chatId, key])
  return lock?.key === key ? lock.deviceName : null
}
