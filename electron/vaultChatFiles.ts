import { join } from 'node:path'
import { chatStorageConfig } from '../src/domain/objectStorage'

/**
 * The folder the main process lists for chat files: the same storage config the renderer
 * writes chats with (`chatFilePath`) and iOS lists (RULE-1).
 */
export function vaultChatFilesDirectory(root: string) {
  return join(root, chatStorageConfig.directory)
}
