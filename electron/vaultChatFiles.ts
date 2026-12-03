import { chatStorageConfig } from '../src/domain/objectStorage'
import { joinVaultPath } from '../src/domain/vaultPathIdentity'

/**
 * The folder the main process lists for chat files: the same storage config the renderer
 * writes chats with (`chatFilePath`) and iOS lists (RULE-1).
 */
export function vaultChatFilesDirectory(root: string) {
  return joinVaultPath(root, chatStorageConfig.directory)
}
